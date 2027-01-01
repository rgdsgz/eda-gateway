import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  GatewayUnavailableError,
  PROCESS_COMMAND_ATTEMPTS,
  PROCESS_COMMAND_TIMEOUT_MS,
  discoverGateway,
  ensureGateway,
  fetchStatus,
  inspectBridgeProcess,
  probePort,
  readProcessCommandLine,
  readPanelToken,
  spawnBridge,
  stopGateway,
  waitForGateway,
} from '../src/gateway.js'

function startServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler)
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

function closeServer(server) {
  return new Promise((resolve) => server.close(resolve))
}

const json = (res, status, body) => {
  res.writeHead(status, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

const health = (data = {}) => ({
  ok: true,
  data: { service: 'easyeda-gateway', version: '1.0.0', protocol: 1, uptime: 3, authRequired: true, paired: true, autoPair: true, ...data },
})

test('probePort accepts a real easyeda-gateway health response', async () => {
  const server = await startServer((req, res) => json(res, 200, health()))
  try {
    const port = server.address().port
    const found = await probePort(port, 500)
    assert.equal(found.port, port)
    assert.equal(found.service, 'easyeda-gateway')
    assert.equal(found.version, '1.0.0')
    assert.equal(found.paired, true)
  } finally {
    await closeServer(server)
  }
})

test('readPanelToken picks the first valid panel token and ignores the agent token', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-eda-gateway-panel-'))
  try {
    fs.writeFileSync(
      path.join(home, 'tokens.json'),
      JSON.stringify({ panel: ['short', 'c'.repeat(64), 'd'.repeat(64)], agent: 'a'.repeat(64) }),
    )
    assert.equal(readPanelToken(home), 'c'.repeat(64))
    fs.writeFileSync(path.join(home, 'tokens.json'), JSON.stringify({ panel: [], agent: 'a'.repeat(64) }))
    assert.equal(readPanelToken(home), null)
    fs.writeFileSync(path.join(home, 'tokens.json'), JSON.stringify({ panel: ['not-hex-token-value'], agent: 'a'.repeat(64) }))
    assert.equal(readPanelToken(home), null)
    fs.writeFileSync(path.join(home, 'tokens.json'), JSON.stringify({ agent: 'a'.repeat(64) }))
    assert.equal(readPanelToken(home), null)
    fs.rmSync(path.join(home, 'tokens.json'))
    assert.equal(readPanelToken(home), null)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('probePort rejects other HTTP services and closed ports', async () => {
  const server = await startServer((req, res) => json(res, 200, { ok: true, data: { service: 'something-else' } }))
  try {
    assert.equal(await probePort(server.address().port, 500), null)
  } finally {
    await closeServer(server)
  }
  assert.equal(await probePort(1, 200), null)
})

test('discoverGateway prefers endpoint.json, then scans the port range', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eda-gateway-test-'))
  const server = await startServer((req, res) => json(res, 200, health()))
  try {
    const port = server.address().port
    fs.writeFileSync(path.join(tmp, 'endpoint.json'), JSON.stringify({ port, host: '127.0.0.1' }))
    const preferred = await discoverGateway({ gatewayHome: tmp, portRange: [1, 5], timeoutMs: 300 })
    assert.equal(preferred.port, port)
    assert.equal(preferred.source, 'endpoint')
  } finally {
    await closeServer(server)
    fs.rmSync(tmp, { recursive: true, force: true })
  }

  const server2 = await startServer((req, res) => json(res, 200, health()))
  try {
    const port2 = server2.address().port
    const scanned = await discoverGateway({ gatewayHome: path.join(os.tmpdir(), 'no-such-eda-home'), portRange: [port2, port2], timeoutMs: 500 })
    assert.equal(scanned.port, port2)
    assert.equal(scanned.source, 'range')
  } finally {
    await closeServer(server2)
  }
})

test('fetchStatus validates the Bearer token and reports 401 as unauthorized', async () => {
  let receivedAuth = null
  const server = await startServer((req, res) => {
    receivedAuth = req.headers.authorization
    if (req.headers.authorization === 'Bearer goodtoken') {
      json(res, 200, { ok: true, data: { consumer: { online: true, project: 'demo' }, tasks: {} } })
    } else {
      json(res, 401, { ok: false, error: '令牌缺失或失效，请重新配对' })
    }
  })
  try {
    const port = server.address().port
    const good = await fetchStatus({ port, token: 'goodtoken', timeoutMs: 500 })
    assert.equal(good.ok, true)
    assert.equal(good.data.consumer.online, true)
    assert.equal(receivedAuth, 'Bearer goodtoken')
    const bad = await fetchStatus({ port, token: 'wrong', timeoutMs: 500 })
    assert.equal(bad.ok, false)
    assert.equal(bad.code, 'EDA_GATEWAY_UNAUTHORIZED')
    assert.equal(bad.status, 401)
    const missing = await fetchStatus({ port, token: '', timeoutMs: 500 })
    assert.equal(missing.code, 'EDA_GATEWAY_NO_TOKEN')
  } finally {
    await closeServer(server)
  }
})

test('ensureGateway in on-demand mode fails with a descriptive, identifiable error', async () => {
  await assert.rejects(
    () => ensureGateway({ gatewayHome: path.join(os.tmpdir(), 'no-such-eda-home-2'), portRange: [1, 2], autoStart: false, timeoutMs: 200 }),
    (error) =>
      error instanceof GatewayUnavailableError &&
      /autoStart is disabled/.test(error.message) &&
      error.autoStartDisabled === true,
  )
})

test('ensureGateway is on-demand by default when autoStart is omitted', async () => {
  await assert.rejects(
    () => ensureGateway({ gatewayHome: path.join(os.tmpdir(), 'no-such-eda-home-3'), portRange: [1, 2], timeoutMs: 200 }),
    (error) => error instanceof GatewayUnavailableError && error.autoStartDisabled === true,
  )
})

test('waitForGateway returns a late-arriving gateway', async () => {
  const probe = await startServer((req, res) => json(res, 200, health()))
  const port = probe.address().port
  await closeServer(probe)

  let lateServer = null
  const timer = setTimeout(() => {
    lateServer = http.createServer((req, res) => json(res, 200, health()))
    lateServer.listen(port, '127.0.0.1')
  }, 250)
  try {
    const found = await waitForGateway({
      gatewayHome: path.join(os.tmpdir(), 'no-such-eda-home-3'),
      portRange: [port, port],
      timeoutMs: 3000,
      pollMs: 50,
    })
    assert.ok(found)
    assert.equal(found.port, port)
  } finally {
    clearTimeout(timer)
    if (lateServer) await closeServer(lateServer)
  }
})

test('inspectBridgeProcess verifies only the managed bridge script', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-eda-gateway-inspect-'))
  try {
    const scriptPath = path.join(home, 'bridge.mjs')
    const options = { gatewayHome: home, platform: 'win32', killImpl: () => true }

    const verified = inspectBridgeProcess(43210, {
      ...options,
      readCommandLineImpl: () => `"C:\\Program Files\\nodejs\\node.exe" "${scriptPath}" --gateway-home "${home}"`,
    })
    assert.equal(verified.alive, true)
    assert.equal(verified.verified, true)

    const foreign = inspectBridgeProcess(43210, {
      ...options,
      readCommandLineImpl: () => `node "${path.join(home, 'other.mjs')}"`,
    })
    assert.equal(foreign.alive, true)
    assert.equal(foreign.verified, false)
    assert.match(foreign.reason, /does not reference the managed bridge script/)

    const unknown = inspectBridgeProcess(43210, { ...options, readCommandLineImpl: () => null })
    assert.equal(unknown.alive, true)
    assert.equal(unknown.verified, false)
    assert.match(unknown.reason, /unavailable/)

    const dead = inspectBridgeProcess(43210, {
      ...options,
      killImpl: () => {
        const error = new Error('gone')
        error.code = 'ESRCH'
        throw error
      },
    })
    assert.equal(dead.alive, false)
    assert.equal(dead.verified, false)
    assert.equal(inspectBridgeProcess(0, options).verified, false)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('readProcessCommandLine on Windows retries a timed-out CIM query with a longer budget', () => {
  const calls = []
  const timeoutError = Object.assign(new Error('spawnSync powershell.exe ETIMEDOUT'), { code: 'ETIMEDOUT' })
  const spawnSyncImpl = (command, args, options) => {
    calls.push({ command, args, options })
    if (calls.length === 1) return { error: timeoutError, status: null, stdout: '', stderr: '' }
    return {
      status: 0,
      stdout: '\uFEFF"C:\\Program Files\\nodejs\\node.exe" "C:\\state\\bridge.mjs" --gateway-home C:\\state\r\n',
      stderr: '',
    }
  }
  const commandLine = readProcessCommandLine(43210, { platform: 'win32', spawnSyncImpl })
  assert.equal(commandLine, '"C:\\Program Files\\nodejs\\node.exe" "C:\\state\\bridge.mjs" --gateway-home C:\\state')
  assert.equal(calls.length, 2)
  assert.equal(calls[0].command, 'powershell.exe')
  assert.deepEqual(calls[0].args.slice(0, 4), ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command'])
  assert.equal(calls[0].options.timeout, PROCESS_COMMAND_TIMEOUT_MS)
  assert.equal(calls[1].options.timeout, PROCESS_COMMAND_TIMEOUT_MS)
  assert.ok(PROCESS_COMMAND_TIMEOUT_MS >= 15000)
  assert.equal(PROCESS_COMMAND_ATTEMPTS, 2)
})

test('readProcessCommandLine does not retry when the query answers with empty output', () => {
  const calls = []
  const spawnSyncImpl = () => {
    calls.push(1)
    return { status: 0, stdout: '', stderr: '' }
  }
  assert.equal(readProcessCommandLine(43210, { platform: 'win32', spawnSyncImpl }), null)
  assert.equal(calls.length, 1)
})

test('readProcessCommandLine gives up after the configured attempts', () => {
  let calls = 0
  const timeoutError = Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })
  const spawnSyncImpl = () => {
    calls += 1
    return { error: timeoutError, status: null, stdout: '' }
  }
  assert.equal(readProcessCommandLine(43210, { platform: 'win32', spawnSyncImpl }), null)
  assert.equal(calls, PROCESS_COMMAND_ATTEMPTS)
  calls = 0
  assert.equal(readProcessCommandLine(43210, { platform: 'win32', spawnSyncImpl, attempts: 3 }), null)
  assert.equal(calls, 3)
})

test('readProcessCommandLine still reports the command line when PowerShell exits non-zero once', () => {
  let calls = 0
  const spawnSyncImpl = () => {
    calls += 1
    if (calls === 1) return { status: 1, stdout: '', stderr: 'CIM is busy' }
    return { status: 0, stdout: 'node C:\\state\\bridge.mjs', stderr: '' }
  }
  assert.equal(readProcessCommandLine(43210, { platform: 'win32', spawnSyncImpl }), 'node C:\\state\\bridge.mjs')
  assert.equal(calls, 2)
})

test('inspectBridgeProcess tolerates one slow Windows command-line query', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-eda-gateway-inspect-retry-'))
  try {
    const scriptPath = path.join(home, 'bridge.mjs')
    const calls = []
    const timeoutError = Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })
    const spawnSyncImpl = (command, args, options) => {
      calls.push(options.timeout)
      if (calls.length === 1) return { error: timeoutError, status: null, stdout: '' }
      return { status: 0, stdout: `"C:\\Program Files\\nodejs\\node.exe" "${scriptPath}" --gateway-home "${home}"`, stderr: '' }
    }
    const inspected = inspectBridgeProcess(43210, {
      gatewayHome: home,
      platform: 'win32',
      killImpl: () => true,
      spawnSyncImpl,
    })
    assert.equal(inspected.alive, true)
    assert.equal(inspected.verified, true)
    assert.equal(calls.length, 2)
    assert.equal(calls[0], PROCESS_COMMAND_TIMEOUT_MS)
    assert.equal(calls[1], PROCESS_COMMAND_TIMEOUT_MS)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('stopGateway forwards the command-line query timeout and attempts to inspection', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-eda-gateway-stop-inspect-'))
  try {
    fs.writeFileSync(path.join(home, 'endpoint.json'), JSON.stringify({ service: 'easyeda-gateway', port: 49800, pid: 43210 }))
    let seen = null
    const result = await stopGateway({
      gatewayHome: home,
      port: 49800,
      inspectImpl: (pid, options) => {
        seen = options
        return { alive: false, verified: false, reason: 'process is not running' }
      },
    })
    assert.equal(result.alreadyStopped, true)
    assert.equal(seen.commandTimeoutMs, PROCESS_COMMAND_TIMEOUT_MS)
    assert.equal(seen.commandAttempts, PROCESS_COMMAND_ATTEMPTS)
    assert.equal(seen.gatewayHome, home)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('stopGateway refuses endpoints it does not manage and unverified processes', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-eda-gateway-stop-guard-'))
  try {
    await assert.rejects(
      () => stopGateway({ gatewayHome: home, probeImpl: async () => null }),
      (error) => error.code === 'EDA_GATEWAY_NOT_MANAGED',
    )

    fs.writeFileSync(path.join(home, 'endpoint.json'), JSON.stringify({ service: 'easyeda-gateway', port: 49800, pid: 43210 }))
    fs.writeFileSync(path.join(home, 'bridge.lock'), '43210\n')
    const killed = []
    await assert.rejects(
      () =>
        stopGateway({
          gatewayHome: home,
          port: 49800,
          inspectImpl: () => ({ alive: true, verified: false, reason: 'another program owns this PID' }),
          killImpl: (pid, signal) => killed.push([pid, signal]),
          probeImpl: async () => null,
        }),
    (error) => error.code === 'EDA_GATEWAY_STOP_UNVERIFIED' && /another program owns this PID/.test(error.message),
    )
    assert.deepEqual(killed, [])
    assert.equal(fs.existsSync(path.join(home, 'endpoint.json')), true)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('stopGateway cleans stale files but keeps tokens and config when already exited', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-eda-gateway-stop-stale-'))
  try {
    fs.writeFileSync(path.join(home, 'endpoint.json'), JSON.stringify({ service: 'easyeda-gateway', port: 49800, pid: 43210 }))
    fs.writeFileSync(path.join(home, 'bridge.lock'), '43210\n')
    fs.writeFileSync(path.join(home, 'tokens.json'), '{"agent":"keep"}')
    fs.writeFileSync(path.join(home, 'config.json'), '{"portRange":[49800,49809]}')
    fs.mkdirSync(path.join(home, 'logs'))
    fs.writeFileSync(path.join(home, 'logs', 'stderr.log'), 'keep')

    const result = await stopGateway({
      gatewayHome: home,
      port: 49800,
      inspectImpl: () => ({ alive: false, verified: false }),
      killImpl: () => {
        throw new Error('must not signal a dead process')
      },
    })
    assert.equal(result.stopped, true)
    assert.equal(result.alreadyStopped, true)
    assert.deepEqual(result.cleaned, ['endpoint.json', 'bridge.lock'])
    assert.equal(fs.existsSync(path.join(home, 'endpoint.json')), false)
    assert.equal(fs.existsSync(path.join(home, 'bridge.lock')), false)
    assert.equal(fs.existsSync(path.join(home, 'tokens.json')), true)
    assert.equal(fs.existsSync(path.join(home, 'config.json')), true)
    assert.equal(fs.existsSync(path.join(home, 'logs', 'stderr.log')), true)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('stopGateway sends SIGTERM, waits for exit and reports a released port', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-eda-gateway-stop-ok-'))
  try {
    fs.writeFileSync(path.join(home, 'endpoint.json'), JSON.stringify({ service: 'easyeda-gateway', port: 49800, pid: 43210 }))
    fs.writeFileSync(path.join(home, 'bridge.lock'), '43210\n')
    fs.writeFileSync(path.join(home, 'tokens.json'), '{"agent":"keep"}')
    let alive = true
    const signals = []
    const killImpl = (pid, signal) => {
      signals.push([pid, signal])
      if (signal === 0) {
        if (alive) return true
        const error = new Error('gone')
        error.code = 'ESRCH'
        throw error
      }
      if (signal === 'SIGTERM') {
        alive = false
        return true
      }
      throw new Error(`unexpected signal ${signal}`)
    }
    const result = await stopGateway({
      gatewayHome: home,
      port: 49800,
      timeoutMs: 500,
      pollMs: 5,
      inspectImpl: () => ({ alive, verified: true }),
      killImpl,
      probeImpl: async () => null,
      sleepImpl: async () => {},
    })
    assert.deepEqual(result, { pid: 43210, port: 49800, stopped: true, alreadyStopped: false, cleaned: ['endpoint.json', 'bridge.lock'] })
    assert.deepEqual(signals[0], [43210, 'SIGTERM'])
    assert.equal(fs.existsSync(path.join(home, 'endpoint.json')), false)
    assert.equal(fs.existsSync(path.join(home, 'tokens.json')), true)
  } finally {
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('stopGateway reports timeout and a port that keeps answering health checks', async () => {
  const timeoutHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-eda-gateway-stop-timeout-'))
  const busyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-eda-gateway-stop-busy-'))
  try {
    fs.writeFileSync(path.join(timeoutHome, 'endpoint.json'), JSON.stringify({ service: 'easyeda-gateway', port: 49801, pid: 43211 }))
    await assert.rejects(
      () =>
        stopGateway({
          gatewayHome: timeoutHome,
          port: 49801,
          timeoutMs: 120,
          pollMs: 5,
          inspectImpl: () => ({ alive: true, verified: true }),
          killImpl: () => true,
          probeImpl: async () => null,
          sleepImpl: async () => {},
        }),
      (error) => error.code === 'EDA_GATEWAY_STOP_TIMEOUT',
    )
    assert.equal(fs.existsSync(path.join(timeoutHome, 'endpoint.json')), true)

    fs.writeFileSync(path.join(busyHome, 'endpoint.json'), JSON.stringify({ service: 'easyeda-gateway', port: 49802, pid: 43212 }))
    fs.writeFileSync(path.join(busyHome, 'tokens.json'), '{"agent":"keep"}')
    let alive = true
    const killImpl = (pid, signal) => {
      if (signal === 'SIGTERM') {
        alive = false
        return true
      }
      if (signal === 0) {
        if (alive) return true
        const error = new Error('gone')
        error.code = 'ESRCH'
        throw error
      }
      return true
    }
    await assert.rejects(
      () =>
        stopGateway({
          gatewayHome: busyHome,
          port: 49802,
          timeoutMs: 500,
          pollMs: 5,
          inspectImpl: () => ({ alive, verified: true }),
          killImpl,
          probeImpl: async () => ({ port: 49802, service: 'easyeda-gateway' }),
          sleepImpl: async () => {},
        }),
      (error) => error.code === 'EDA_GATEWAY_STOP_PORT_BUSY' && error.gatewayGone === true,
    )
    assert.equal(fs.existsSync(path.join(busyHome, 'endpoint.json')), false)
    assert.equal(fs.existsSync(path.join(busyHome, 'tokens.json')), true)
  } finally {
    fs.rmSync(timeoutHome, { recursive: true, force: true })
    fs.rmSync(busyHome, { recursive: true, force: true })
  }
})

function captureSpawn() {
  const calls = []
  const spawnImpl = (command, args, options) => {
    calls.push({ command, args, options })
    return { pid: 4242, unref() {}, on() {} }
  }
  return { calls, spawnImpl }
}

test('spawnBridge suppresses the clipboard overwrite by default and honours explicit opt-out', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-edagw-spawn-'))
  t.after(() => fs.rmSync(home, { recursive: true, force: true }))

  const first = captureSpawn()
  const spawned = spawnBridge({
    gatewayHome: home,
    env: {
      EASYEDA_GATEWAY_PORT: '1',
      EASYEDA_GATEWAY_HOST: '0.0.0.0',
      EASYEDA_GATEWAY_TOKEN: 'stale-token',
      EASYEDA_GATEWAY_URL: 'http://127.0.0.1:1',
      CUSTOM: 'keep',
    },
    spawnImpl: first.spawnImpl,
  })
  assert.equal(spawned.pid, 4242)
  assert.equal(first.calls.length, 1)
  const call = first.calls[0]
  assert.equal(call.args[0], path.join(home, 'bridge.mjs'))
  assert.equal(call.options.cwd, home)
  assert.equal(call.options.detached, true)
  assert.equal(call.options.env.EASYEDA_GATEWAY_NO_CLIPBOARD, '1')
  assert.equal(call.options.env.EASYEDA_GATEWAY_HOME, home)
  assert.equal(call.options.env.ELECTRON_RUN_AS_NODE, '1')
  assert.equal(call.options.env.CUSTOM, 'keep')
  for (const key of ['EASYEDA_GATEWAY_PORT', 'EASYEDA_GATEWAY_HOST', 'EASYEDA_GATEWAY_TOKEN', 'EASYEDA_GATEWAY_URL']) {
    assert.equal(key in call.options.env, false, `${key} should not leak into the spawned bridge`)
  }
  assert.ok(fs.readFileSync(path.join(home, 'bridge.mjs'), 'utf8').includes('__edagwOrigin'))

  const second = captureSpawn()
  spawnBridge({ gatewayHome: home, env: { EASYEDA_GATEWAY_NO_CLIPBOARD: '0' }, spawnImpl: second.spawnImpl })
  assert.equal(second.calls[0].options.env.EASYEDA_GATEWAY_NO_CLIPBOARD, '0')
})
