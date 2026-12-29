import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

import { ensureGateway, fetchStatus, probePort, readTokens, stopGateway } from '../src/gateway.js'

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
}

test('bundled bridge starts on a dedicated state dir and port', { timeout: 60000 }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-eda-gateway-integration-'))
  const port = await freePort()
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ portRange: [port, port] }))

  let pid
  try {
    const result = await ensureGateway({
      gatewayHome: home,
      portRange: [port, port],
      autoStart: true,
      timeoutMs: 20000,
      probeTimeoutMs: 500,
    })
    assert.equal(result.mode, 'spawned')
    assert.equal(result.gateway.port, port)
    assert.ok(result.pid > 0)

    const endpoint = JSON.parse(fs.readFileSync(path.join(home, 'endpoint.json'), 'utf8'))
    pid = endpoint.pid
    assert.equal(endpoint.port, port)
    assert.equal(pid, result.pid)

    const token = readTokens(home)
    assert.match(token, /^[a-fA-F0-9]{16,}$/)

    const status = await fetchStatus({ port, token, timeoutMs: 2000 })
    assert.equal(status.ok, true)
    assert.equal(status.data.service, 'easyeda-gateway')
    assert.equal(status.data.port, port)
    assert.equal(status.data.client, null)
    assert.deepEqual(status.data.windows, [])
    // `version` is the gateway HTTP API version, independent from the upstream release version.
    assert.equal(status.data.version, '1.0.0')
    assert.equal(Array.isArray(status.data.windows), true)

    const bad = await fetchStatus({ port, token: '0'.repeat(64), timeoutMs: 2000 })
    assert.equal(bad.ok, false)
    assert.equal(bad.code, 'EDA_GATEWAY_UNAUTHORIZED')

    const stopped = await stopGateway({ gatewayHome: home, port, timeoutMs: 15000 })
    assert.equal(stopped.stopped, true)
    assert.equal(stopped.alreadyStopped, false)
    assert.equal(stopped.pid, pid)
    assert.equal(stopped.port, port)
    assert.ok(stopped.cleaned.includes('endpoint.json'))
    assert.equal(await probePort(port, 300), null)
    assert.equal(fs.existsSync(path.join(home, 'tokens.json')), true)
    assert.equal(fs.existsSync(path.join(home, 'endpoint.json')), false)
  } finally {
    if (!pid) {
      try {
        pid = JSON.parse(fs.readFileSync(path.join(home, 'endpoint.json'), 'utf8')).pid
      } catch {}
    }
    if (pid) {
      try {
        process.kill(pid)
      } catch {}
    }
    await new Promise((resolve) => setTimeout(resolve, 400))
    fs.rmSync(home, { recursive: true, force: true })
  }
})
