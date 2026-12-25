import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { createGatewayPlugin } from '../src/plugin.js'
import { GatewayUnavailableError } from '../src/gateway.js'

const TOKEN = 'a'.repeat(64)

function makeCtx(options = {}) {
  const calls = { mcp: [], skills: [], tools: [], disposedResources: 0 }
  const ctx = {
    tools: {
      register(tool) {
        calls.tools.push(tool)
        return () => {
          calls.disposedResources += 1
        }
      },
    },
    skills: {
      register(skill) {
        calls.skills.push(skill)
        return () => {
          calls.disposedResources += 1
        }
      },
    },
    mcpManager: {
      register(name, entry) {
        calls.mcp.push({ name, entry })
        if (options.mcpRegisterError) throw options.mcpRegisterError
        return () => {
          calls.disposedResources += 1
        }
      },
      list() {
        return calls.mcp.map(({ name }) => ({ name, configured: true, status: { state: 'connected' } }))
      },
    },
    effect(callback) {
      callback()
    },
  }
  return { ctx, calls }
}

function makeDeps(overrides = {}) {
  const gatewayInfo = { host: '127.0.0.1', port: 49800, version: '1.0.0', protocol: 1, uptime: 5, paired: true, autoPair: true, pairingCode: null, source: 'endpoint' }
  return {
    logger: { info() {}, warn() {} },
    ensureGateway: async () => ({ gateway: gatewayInfo, mode: 'attached' }),
    readTokens: () => TOKEN,
    fetchStatus: async () => ({ ok: true, data: { consumer: { online: true, project: 'demo' }, tasks: {} } }),
    probePort: async () => gatewayInfo,
    ...overrides,
  }
}

const CONFIG = { gatewayHome: path.join(os.tmpdir(), 'dsh-eda-gateway-test-home') }

test('install + start registers the MCP server, the skill and the diagnostic tool', async () => {
  const { ctx, calls } = makeCtx()
  const plugin = createGatewayPlugin(ctx, { ...CONFIG, serverName: 'eda-test' }, makeDeps())
  plugin.install()

  assert.equal(calls.tools.length, 1)
  assert.equal(calls.tools[0].name, 'eda_gateway_status')
  assert.equal(calls.skills.length, 1)
  assert.equal(calls.skills[0].name, 'easyeda-gateway-dsh')
  assert.ok(calls.skills[0].content.includes('mcp__eda-test__eda_context'))

  const report = await plugin.start()
  assert.equal(report.ok, true)
  assert.equal(report.phase, 'ready')
  assert.equal(report.eda.connected, true)
  assert.equal(report.mcp.name, 'eda-test')

  assert.equal(calls.mcp.length, 1)
  assert.equal(calls.mcp[0].name, 'eda-test')
  assert.deepEqual(
    { transport: calls.mcp[0].entry.transport, url: calls.mcp[0].entry.url },
    { transport: 'streamable-http', url: 'http://127.0.0.1:49800/mcp' },
  )
  assert.equal(calls.mcp[0].entry.headers.Authorization, `Bearer ${TOKEN}`)
  assert.equal(calls.mcp[0].entry.toolLoading, 'eager')
  assert.equal(calls.mcp[0].entry.toolCallTimeoutMs, 630000)
  assert.equal(report.settings.toolCallTimeoutMs, 630000)
  assert.equal(report.mcpEntry.toolCallTimeoutMs, 630000)
  assert.ok(report.tools.includes('mcp__eda-test__eda_export'))
  assert.equal(report.tools.length, 13)
  assert.equal(report.upstream.version, '2.0.4')
  assert.match(report.upstream.commit, /^[0-9a-f]{40}$/)

  const value = await calls.tools[0].execute({ retry: false })
  assert.equal(value.ok, true)
  assert.match(value.text, /EDA Gateway 诊断/)
  assert.match(value.text, /内置上游: eext-run-api-gateway v2\.0\.4/)
  assert.match(value.text, /MCP 工具超时: 630000 ms/)
  const rendered = calls.tools[0].output.render({}, value)
  assert.equal(rendered[0].type, 'text')
  assert.equal(rendered[0].text, value.text)
})

test('toolCallTimeoutMs can be raised for long-running EDA operations', async () => {
  const { ctx, calls } = makeCtx()
  const plugin = createGatewayPlugin(ctx, { ...CONFIG, toolCallTimeoutMs: 720000 }, makeDeps())
  plugin.install()
  const report = await plugin.start()
  assert.equal(report.ok, true)
  assert.equal(calls.mcp[0].entry.toolCallTimeoutMs, 720000)
  assert.equal(report.settings.toolCallTimeoutMs, 720000)
  assert.match(report.text, /MCP 工具超时: 720000 ms/)
})

test('a missing gateway becomes a failed state with actionable hints', async () => {
  const { ctx, calls } = makeCtx()
  const deps = makeDeps({
    ensureGateway: async () => {
      throw new GatewayUnavailableError('no easyeda-gateway responded')
    },
  })
  const plugin = createGatewayPlugin(ctx, CONFIG, deps)
  plugin.install()
  const report = await plugin.start()
  assert.equal(report.ok, false)
  assert.equal(report.phase, 'failed')
  assert.equal(report.lastError.code, 'EDA_GATEWAY_UNAVAILABLE')
  assert.ok(report.hints.some((hint) => hint.includes('Run API Gateway')))
  assert.equal(calls.mcp.length, 0)
})

test('an MCP serverName conflict is reported as EDA_GATEWAY_MCP_REGISTER_FAILED', async () => {
  const { ctx } = makeCtx({ mcpRegisterError: new Error('mcp-manager: server "easyeda-gateway" is already configured or registered') })
  const plugin = createGatewayPlugin(ctx, CONFIG, makeDeps())
  plugin.install()
  const report = await plugin.start()
  assert.equal(report.ok, false)
  assert.equal(report.lastError.code, 'EDA_GATEWAY_MCP_REGISTER_FAILED')
  assert.ok(report.hints.some((hint) => hint.includes('serverName')))
})

test('missing agent token is reported without crashing the plugin', async () => {
  const { ctx } = makeCtx()
  const plugin = createGatewayPlugin(ctx, CONFIG, makeDeps({ readTokens: () => null }))
  plugin.install()
  const report = await plugin.start()
  assert.equal(report.ok, false)
  assert.equal(report.lastError.code, 'EDA_GATEWAY_NO_TOKEN')
  assert.equal(report.tokenPresent, false)
  assert.ok(report.hints.some((hint) => hint.includes('tokens.json')))
})

test('invalid plugin config still registers the diagnostic tool and reports the problem', async () => {
  const { ctx, calls } = makeCtx()
  const plugin = createGatewayPlugin(ctx, { ...CONFIG, serverName: 'bad name' }, makeDeps())
  plugin.install()
  assert.equal(calls.tools.length, 1)
  assert.equal(calls.skills.length, 0)
  const report = await plugin.getReport()
  assert.equal(report.ok, false)
  assert.equal(report.lastError.code, 'EDA_GATEWAY_CONFIG')
  assert.ok(report.hints[0].includes('插件配置无效'))
})

test('ready with a disconnected EDA extension reports the gateway as ready and explains what to do', async () => {
  const { ctx } = makeCtx()
  const plugin = createGatewayPlugin(ctx, CONFIG, makeDeps({ fetchStatus: async () => ({ ok: true, data: { consumer: null } }) }))
  plugin.install()
  const report = await plugin.start()
  assert.equal(report.ok, true)
  assert.equal(report.eda.connected, false)
  assert.ok(report.hints.some((hint) => hint.includes('开启桥接')))
})

test('retry disposes the old MCP registration and registers again', async () => {
  const { ctx, calls } = makeCtx()
  let called = 0
  const plugin = createGatewayPlugin(
    ctx,
    CONFIG,
    makeDeps({
      ensureGateway: async () => {
        called += 1
        return {
          gateway: { host: '127.0.0.1', port: 49800, version: '1.0.0', protocol: 1, uptime: 5, paired: true, autoPair: true },
          mode: 'attached',
        }
      },
    }),
  )
  plugin.install()
  await plugin.start()
  assert.equal(calls.mcp.length, 1)
  const report = await plugin.getReport({ retry: true })
  assert.equal(report.ok, true)
  assert.equal(called, 2)
  assert.equal(calls.mcp.length, 2)
  assert.equal(calls.disposedResources, 1)
})
