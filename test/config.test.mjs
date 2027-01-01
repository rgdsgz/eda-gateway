import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { GatewayConfigError, normalizeConfig, resolveGatewayHome } from '../src/config.js'

test('normalizeConfig supplies documented defaults', () => {
  const config = normalizeConfig({}, { env: { LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' }, platform: 'win32' })
  assert.equal(config.serverName, 'easyeda-gateway')
  assert.deepEqual(config.portRange, [49800, 49809])
  assert.equal(config.autoStart, false)
  assert.equal(config.probeTimeoutMs, 1500)
  assert.equal(config.startupTimeoutMs, 15000)
  assert.equal(config.toolCallTimeoutMs, 630000)
  assert.equal(config.toolLoading, 'eager')
  assert.equal(config.gatewayHome, path.join('C:\\Users\\x\\AppData\\Local', 'easyeda-gateway'))
})

test('gatewayHome can come from config, then EASYEDA_GATEWAY_HOME', () => {
  const env = { EASYEDA_GATEWAY_HOME: 'D:\\shared\\gateway' }
  assert.equal(
    normalizeConfig({ gatewayHome: 'C:\\temp\\dsh-eda' }, { env, platform: 'win32' }).gatewayHome,
    path.resolve('C:\\temp\\dsh-eda'),
  )
  assert.equal(
    normalizeConfig({}, { env, platform: 'win32' }).gatewayHome,
    'D:\\shared\\gateway',
  )
  assert.equal(resolveGatewayHome(null, { HOME: '/home/me' }, 'linux'), path.join('/home/me', '.config', 'easyeda-gateway'))
})

test('serverName follows the DSH MCP serverName shape', () => {
  assert.equal(normalizeConfig({ serverName: 'easyeda-gateway_2' }).serverName, 'easyeda-gateway_2')
  for (const serverName of ['', 'has space', 'a'.repeat(33), '中文', 'a/b']) {
    assert.throws(() => normalizeConfig({ serverName }), GatewayConfigError, JSON.stringify(serverName))
  }
})

test('portRange is validated and bounded', () => {
  assert.deepEqual(normalizeConfig({ portRange: [50000, 50005] }).portRange, [50000, 50005])
  assert.throws(() => normalizeConfig({ portRange: [50010, 50000] }), /not a valid port range/)
  assert.throws(() => normalizeConfig({ portRange: [0, 10] }), /not a valid port range/)
  assert.throws(() => normalizeConfig({ portRange: [1, 50000] }), /at most 200 ports/)
  assert.throws(() => normalizeConfig({ portRange: [50000] }), /\[low, high\]/)
  assert.throws(() => normalizeConfig({ portRange: ['a', 'b'] }), /integer ports/)
})

test('autoStart defaults to on-demand and can be explicitly enabled; invalid timeouts are rejected', () => {
  assert.equal(normalizeConfig({}).autoStart, false)
  assert.equal(normalizeConfig({ autoStart: false }).autoStart, false)
  assert.equal(normalizeConfig({ autoStart: true }).autoStart, true)
  assert.equal(normalizeConfig({ autoStart: 'yes' }).autoStart, false)
  assert.throws(() => normalizeConfig({ probeTimeoutMs: -1 }), GatewayConfigError)
  assert.throws(() => normalizeConfig({ startupTimeoutMs: 'fast' }), GatewayConfigError)
  assert.throws(() => normalizeConfig({ toolCallTimeoutMs: 'fast' }), GatewayConfigError)
  assert.equal(normalizeConfig({ toolCallTimeoutMs: 900000 }).toolCallTimeoutMs, 900000)
  assert.equal(normalizeConfig({ toolCallTimeoutMs: 5000000 }).toolCallTimeoutMs, 3600000)
  assert.equal(normalizeConfig({ toolLoading: 'on-demand' }).toolLoading, 'on-demand')
  assert.equal(normalizeConfig({ toolLoading: 'weird' }).toolLoading, 'eager')
})
