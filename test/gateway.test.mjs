import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  GatewayUnavailableError,
  discoverGateway,
  ensureGateway,
  fetchStatus,
  probePort,
  readPanelToken,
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

test('ensureGateway without autoStart fails with a descriptive error', async () => {
  await assert.rejects(
    () => ensureGateway({ gatewayHome: path.join(os.tmpdir(), 'no-such-eda-home-2'), portRange: [1, 2], autoStart: false, timeoutMs: 200 }),
    (error) => error instanceof GatewayUnavailableError && /autoStart is disabled/.test(error.message),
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
