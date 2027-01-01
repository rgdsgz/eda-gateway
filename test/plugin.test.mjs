import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { createGatewayPlugin } from '../src/plugin.js'
import { GatewayUnavailableError } from '../src/gateway.js'
import { readUpstreamInfo } from '../src/upstream.js'

const TOKEN = 'a'.repeat(64)
const PANEL_TOKEN = 'b'.repeat(64)
const UPSTREAM_VERSION = readUpstreamInfo().version

function makeCtx(options = {}) {
  const calls = { mcp: [], skills: [], tools: [], webServer: [], disposedResources: 0 }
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
    webServer: {
      register(entry) {
        calls.webServer.push(entry)
        return () => {
          calls.disposedResources += 1
        }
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
  const statusData = {
    client: {
      clientId: 'win-demo-1',
      online: true,
      lastSeen: 1767000000000,
      eda: { version: '4.1.140' },
      project: { uuid: 'p-1', name: 'demo' },
      document: { name: '原理图' },
      page: { name: '主图页' },
    },
    clients: [{ clientId: 'win-demo-1', online: true, project: 'demo', page: '主图页' }],
    windows: [
      {
        clientId: 'win-demo-1',
        online: true,
        consumer: true,
        busy: false,
        runtime: 'desktop',
        edaVersion: '4.1.140',
        project: { uuid: 'p-1', name: 'demo' },
        document: { name: '原理图' },
        page: { name: '主图页' },
        lastSeen: 1767000000000,
      },
    ],
    tasks: { queued: 0, dispatched: 0, claimed: 0, running: 0, total: 0 },
  }
  return {
    logger: { info() {}, warn() {} },
    ensureGateway: async () => ({ gateway: gatewayInfo, mode: 'attached' }),
    readTokens: () => TOKEN,
    readPanelToken: () => PANEL_TOKEN,
    fetchStatus: async () => ({ ok: true, data: statusData }),
    probePort: async () => gatewayInfo,
    fetchJson: async (url) => {
      if (url.includes('/v1/activity')) {
        return {
          ok: true,
          status: 200,
          body: {
            ok: true,
            data: {
              activity: [
                { id: 't-1', name: 'eda_context', title: 'Eda Context', client: 'win-demo-1', state: 'done', createdAt: 1767000000000, finishedAt: 1767000000100, durationMs: 100, error: null },
              ],
            },
          },
        }
      }
      if (url.includes('/v1/logs')) {
        return { ok: true, status: 200, body: { ok: true, data: { file: 'bridge.log', lines: ['2026-12-29T05:00:00.000Z [info] bridge started'] } } }
      }
      return { ok: false, status: 404, error: 'unexpected URL' }
    },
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
  assert.equal(report.upstream.version, UPSTREAM_VERSION)
  assert.match(report.upstream.commit, /^[0-9a-f]{40}$/)

  const value = await calls.tools[0].execute({ retry: false })
  assert.equal(value.ok, true)
  assert.match(value.text, /EDA Gateway 诊断/)
  assert.ok(value.text.includes(`内置上游: eext-run-api-gateway v${UPSTREAM_VERSION}`))
  assert.match(value.text, /MCP 工具超时: 630000 ms/)
  assert.equal(report.eda.connected, true)
  assert.equal(report.eda.windows.length, 1)
  assert.equal(report.eda.onlineClients, 1)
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
  const plugin = createGatewayPlugin(
    ctx,
    CONFIG,
    makeDeps({ fetchStatus: async () => ({ ok: true, data: { client: null, clients: [], windows: [], tasks: {} } }) }),
  )
  plugin.install()
  const report = await plugin.start()
  assert.equal(report.ok, true)
  assert.equal(report.eda.connected, false)
  assert.ok(report.hints.some((hint) => hint.includes('开启桥接')))
})

test('bridge 2.0.x status shape with only consumer is still understood', async () => {
  const { ctx } = makeCtx()
  const plugin = createGatewayPlugin(
    ctx,
    CONFIG,
    makeDeps({
      fetchStatus: async () => ({
        ok: true,
        data: { consumer: { clientId: 'legacy-1', online: true, project: { name: 'legacy' } }, tasks: { running: 0, total: 0 } },
      }),
    }),
  )
  plugin.install()
  const report = await plugin.start()
  assert.equal(report.ok, true)
  assert.equal(report.eda.connected, true)
  assert.equal(report.eda.client.clientId, 'legacy-1')
  assert.equal(report.eda.consumer.clientId, 'legacy-1')
  assert.deepEqual(report.eda.windows, [])
})

test('multiple online windows are reported and hinted', async () => {
  const { ctx, calls } = makeCtx()
  const plugin = createGatewayPlugin(
    ctx,
    CONFIG,
    makeDeps({
      fetchStatus: async () => ({
        ok: true,
        data: {
          client: null,
          clients: [
            { clientId: 'win-a', online: true, project: 'STM32-最小系统', page: '原理图' },
            { clientId: 'win-b', online: true, project: '遥控板', page: 'PCB' },
          ],
          windows: [
            { clientId: 'win-a', online: true, consumer: true, busy: false, edaVersion: '4.1.140', project: { uuid: 'a', name: 'STM32-最小系统' }, page: { name: '原理图' } },
            { clientId: 'win-b', online: true, consumer: true, busy: true, edaVersion: '4.1.140', project: { uuid: 'b', name: '遥控板' }, page: { name: 'PCB' } },
          ],
          tasks: { queued: 1, dispatched: 0, claimed: 0, running: 1, total: 2 },
        },
      }),
    }),
  )
  plugin.install()
  const report = await plugin.start()
  assert.equal(report.eda.connected, true)
  assert.equal(report.eda.onlineClients, 2)
  assert.equal(report.eda.windows.length, 2)
  assert.match(report.text, /在线窗口 2/)
  assert.match(report.text, /STM32-最小系统、遥控板/)
  assert.ok(report.hints.some((hint) => hint.includes('window 参数')))
  const rendered = await calls.tools[0].execute({ retry: false })
  assert.equal(rendered.eda.windows.length, 2)
})

test('non-consumer operator transports are not counted as EDA windows', async () => {
  const { ctx, calls } = makeCtx()
  const plugin = createGatewayPlugin(
    ctx,
    CONFIG,
    makeDeps({
      fetchStatus: async () => ({
        ok: true,
        data: {
          client: { clientId: 'runtime-a', online: true, eda: { version: '4.1.148' }, project: { name: 'STM32' }, page: { name: 'P1' } },
          clients: [
            { clientId: 'runtime-a', online: true, eda: { version: '4.1.148' }, project: '/STM32', page: 'P1' },
            { clientId: 'runtime-b', online: true, eda: { version: '4.1.148' }, project: '/STM32', page: 'P1' },
            { clientId: 'panel-op-1', online: true, eda: null, project: null, page: null },
          ],
          windows: [
            { clientId: 'runtime-a', online: true, consumer: true, busy: false, runtime: 'desktop', edaVersion: '4.1.148', project: { name: 'STM32' }, page: { name: 'P1' } },
            { clientId: 'runtime-b', online: true, consumer: true, busy: false, runtime: 'desktop', edaVersion: '4.1.148', project: { name: 'STM32' }, page: { name: 'P1' } },
            { clientId: 'panel-op-1', online: true, consumer: false, busy: false, runtime: null, edaVersion: null, project: null, document: null, page: null },
          ],
          tasks: { queued: 0, dispatched: 0, claimed: 0, running: 0, total: 0 },
        },
      }),
    }),
  )
  plugin.install()
  const report = await plugin.start()
  assert.equal(report.eda.connected, true)
  assert.equal(report.eda.onlineClients, 2)
  assert.deepEqual(report.eda.windows.map((w) => w.clientId), ['runtime-a', 'runtime-b'])
  assert.match(report.text, /在线窗口 2/)
  assert.ok(report.hints.some((hint) => hint.includes('window 参数')))
  const rendered = await calls.tools[0].execute({ retry: false })
  assert.deepEqual(rendered.eda.windows.map((w) => w.clientId), ['runtime-a', 'runtime-b'])

  const snapshot = await plugin.getTelemetry()
  assert.deepEqual(snapshot.eda.windows.map((w) => w.clientId), ['runtime-a', 'runtime-b'])
  assert.equal(snapshot.eda.onlineClients, 2)
  assert.deepEqual(snapshot.status.windows.map((w) => w.clientId), ['runtime-a', 'runtime-b'])
  assert.deepEqual(snapshot.status.clients.map((c) => c.clientId), ['runtime-a', 'runtime-b'])
})

test('a lone non-consumer operator transport does not look like a connected EDA window', async () => {
  const { ctx } = makeCtx()
  const plugin = createGatewayPlugin(
    ctx,
    CONFIG,
    makeDeps({
      fetchStatus: async () => ({
        ok: true,
        data: {
          client: null,
          clients: [{ clientId: 'panel-op-1', online: true, eda: null, project: null, page: null }],
          windows: [{ clientId: 'panel-op-1', online: true, consumer: false, busy: false, runtime: null, edaVersion: null, project: null, document: null, page: null }],
          tasks: { queued: 0, dispatched: 0, claimed: 0, running: 0, total: 0 },
        },
      }),
    }),
  )
  plugin.install()
  const report = await plugin.start()
  assert.equal(report.eda.connected, false)
  assert.equal(report.eda.onlineClients, 0)
  assert.deepEqual(report.eda.windows, [])
  assert.doesNotMatch(report.text, /在线窗口/)
})

test('developer tools host route serves a token-free snapshot and retry', async () => {
  const { ctx, calls } = makeCtx()
  const urls = []
  const authTokens = []
  let ensured = 0
  const deps = makeDeps({
    ensureGateway: async () => {
      ensured += 1
      return { gateway: { host: '127.0.0.1', port: 49800, version: UPSTREAM_VERSION, protocol: 1, uptime: 5, paired: true }, mode: 'attached' }
    },
    fetchJson: async (url, options) => {
      urls.push(url)
      authTokens.push(options?.token)
      if (url.includes('/v1/activity')) {
        return {
          ok: true,
          status: 200,
          body: {
            ok: true,
            data: {
              activity: [
                { id: 't-1', name: 'eda_pcb', title: 'PCB 操作', client: 'win-demo-1', state: 'running', createdAt: 1767000000000, finishedAt: null, durationMs: null, error: null },
              ],
            },
          },
        }
      }
      if (url.includes('/v1/logs')) {
        return { ok: true, status: 200, body: { ok: true, data: { file: 'bridge.log', lines: ['2026-12-29T05:00:00.000Z [warn] slow task'] } } }
      }
      return { ok: false, status: 404, error: 'unexpected URL' }
    },
  })
  const plugin = createGatewayPlugin(ctx, CONFIG, deps)
  plugin.install()
  assert.equal(calls.webServer.length, 1)
  const route = calls.webServer[0]
  assert.equal(route.kind, 'prefix')
  assert.equal(route.auth, 'required')
  assert.equal(route.path, '/api/eda-gateway/devtools')
  await plugin.start()

  async function call(url, method = 'GET') {
    const res = {
      statusCode: 0,
      headers: {},
      body: '',
      headersSent: false,
      writableEnded: false,
      setHeader(name, value) {
        this.headers[name.toLowerCase()] = value
      },
      end(chunk = '') {
        this.body += chunk
        this.writableEnded = true
      },
    }
    await route.handler({ url, method }, res)
    return { status: res.statusCode, headers: res.headers, body: res.body, json: res.body ? JSON.parse(res.body) : null }
  }

  const snapshotResponse = await call('/api/eda-gateway/devtools/snapshot?activity=10&logs=20')
  assert.equal(snapshotResponse.status, 200)
  assert.equal(snapshotResponse.headers['cache-control'], 'no-store')
  const snap = snapshotResponse.json.snapshot
  assert.equal(snapshotResponse.json.ok, true)
  assert.equal(snap.ok, true)
  assert.equal(snap.phase, 'ready')
  assert.equal(snap.upstream.version, UPSTREAM_VERSION)
  assert.equal(snap.eda.connected, true)
  assert.equal(snap.eda.windows[0].project.name, 'demo')
  assert.equal(snap.activity[0].name, 'eda_pcb')
  assert.equal(snap.activity[0].state, 'running')
  assert.deepEqual(snap.logs, ['2026-12-29T05:00:00.000Z [warn] slow task'])
  assert.equal(snap.sources.activity.ok, true)
  assert.equal(snap.sources.logs.ok, true)
  assert.equal(typeof snap.latencyMs, 'number')
  assert.equal('mcpEntry' in snap, false)
  assert.equal(snapshotResponse.body.includes(TOKEN), false)
  assert.equal(snapshotResponse.body.includes(PANEL_TOKEN), false)
  assert.ok(urls.some((url) => url.endsWith('/v1/activity?limit=10')))
  assert.ok(urls.some((url) => url.endsWith('/v1/logs?tail=20')))
  // Operator endpoints accept the paired panel token only; the agent token is
  // reserved for /v1/status and MCP.
  assert.deepEqual(new Set(authTokens), new Set([PANEL_TOKEN]))

  const retryResponse = await call('/api/eda-gateway/devtools/retry', 'POST')
  assert.equal(retryResponse.status, 200)
  assert.equal(ensured, 2)
  assert.equal(retryResponse.json.snapshot.upstream.version, UPSTREAM_VERSION)

  const notFound = await call('/api/eda-gateway/devtools/nope')
  assert.equal(notFound.status, 404)
  assert.equal(notFound.json.ok, false)
  const wrongMethod = await call('/api/eda-gateway/devtools/snapshot', 'POST')
  assert.equal(wrongMethod.status, 405)
})

test('developer tools snapshot reports activity/log errors without failing the route', async () => {
  const { ctx, calls } = makeCtx()
  const plugin = createGatewayPlugin(
    ctx,
    CONFIG,
    makeDeps({
      fetchJson: async (url) => ({ ok: false, status: 500, error: url.includes('/v1/activity') ? 'boom-activity' : 'boom-logs' }),
    }),
  )
  plugin.install()
  await plugin.start()
  const route = calls.webServer[0]
  const res = {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(name, value) {
      this.headers[name] = value
    },
    end(chunk = '') {
      this.body += chunk
    },
  }
  await route.handler({ url: '/api/eda-gateway/devtools/snapshot', method: 'GET' }, res)
  assert.equal(res.statusCode, 200)
  const snapshot = JSON.parse(res.body).snapshot
  assert.equal(snapshot.ok, true)
  assert.deepEqual(snapshot.activity, [])
  assert.equal(snapshot.sources.activity.ok, false)
  assert.equal(snapshot.sources.activity.error, 'boom-activity')
  assert.equal(snapshot.sources.logs.ok, false)
})

test('developer tools snapshot reports a missing panel token without calling operator endpoints', async () => {
  const { ctx, calls, } = makeCtx()
  let operatorCalls = 0
  const plugin = createGatewayPlugin(
    ctx,
    CONFIG,
    makeDeps({
      readPanelToken: () => null,
      fetchJson: async () => {
        operatorCalls += 1
        return { ok: true, status: 200, body: { ok: true, data: {} } }
      },
    }),
  )
  plugin.install()
  await plugin.start()
  const route = calls.webServer[0]
  const res = {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader(name, value) {
      this.headers[name] = value
    },
    end(chunk = '') {
      this.body += chunk
    },
  }
  await route.handler({ url: '/api/eda-gateway/devtools/snapshot', method: 'GET' }, res)
  assert.equal(res.statusCode, 200)
  const snapshot = JSON.parse(res.body).snapshot
  assert.equal(operatorCalls, 0)
  assert.deepEqual(snapshot.activity, [])
  assert.equal(snapshot.sources.activity.ok, false)
  assert.match(snapshot.sources.activity.error, /panel/)
  assert.equal(snapshot.sources.logs.ok, false)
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

test('default on-demand config waits instead of spawning; startGateway explicitly starts', async () => {
  const { ctx, calls } = makeCtx()
  const attempts = []
  const plugin = createGatewayPlugin(
    ctx,
    CONFIG,
    makeDeps({
      ensureGateway: async (options) => {
        attempts.push(options.autoStart)
        if (!options.autoStart) {
          throw new GatewayUnavailableError('no easyeda-gateway responded and autoStart is disabled', { autoStartDisabled: true })
        }
        return {
          gateway: { host: '127.0.0.1', port: 49800, version: '1.0.0', protocol: 1, uptime: 12, paired: true },
          mode: 'spawned',
          pid: 43210,
        }
      },
    }),
  )
  plugin.install()
  const first = await plugin.start()
  assert.equal(first.ok, false)
  assert.equal(first.phase, 'idle')
  assert.equal(first.lastError, null)
  assert.equal(first.gateway, null)
  assert.equal(first.settings.autoStart, false)
  assert.match(first.summary, /等待启动/)
  assert.match(first.summary, /启动网关/)
  assert.match(first.text, /网关: 未启动/)
  assert.ok(first.hints.some((hint) => hint.includes('按需启动') && hint.includes('启动网关')))
  assert.equal(calls.mcp.length, 0)
  assert.deepEqual(attempts, [false])

  const manual = await plugin.startGateway()
  assert.equal(manual.ok, true)
  assert.equal(manual.phase, 'ready')
  assert.equal(manual.mode, 'spawned')
  assert.equal(manual.pid, 43210)
  assert.deepEqual(attempts, [false, true])
  assert.equal(calls.mcp.length, 1)
})

test('default on-demand config still reuses an already running external gateway', async () => {
  const { ctx, calls } = makeCtx()
  const attempts = []
  const plugin = createGatewayPlugin(
    ctx,
    CONFIG,
    makeDeps({
      ensureGateway: async (options) => {
        attempts.push(options.autoStart)
        return {
          gateway: { host: '127.0.0.1', port: 49800, version: '1.0.0', protocol: 1, uptime: 30, paired: true },
          mode: 'attached',
        }
      },
    }),
  )
  plugin.install()
  const report = await plugin.start()
  assert.equal(report.ok, true)
  assert.equal(report.phase, 'ready')
  assert.equal(report.mode, 'attached')
  assert.equal(report.settings.autoStart, false)
  assert.deepEqual(attempts, [false])
  assert.equal(calls.mcp.length, 1)
})

test('explicit autoStart true keeps automatic startup for profiles that opt in', async () => {
  const { ctx, calls } = makeCtx()
  const attempts = []
  const plugin = createGatewayPlugin(
    ctx,
    { ...CONFIG, autoStart: true },
    makeDeps({
      ensureGateway: async (options) => {
        attempts.push(options.autoStart)
        return {
          gateway: { host: '127.0.0.1', port: 49800, version: '1.0.0', protocol: 1, uptime: 4, paired: true },
          mode: 'spawned',
          pid: 43211,
        }
      },
    }),
  )
  plugin.install()
  const report = await plugin.start()
  assert.equal(report.ok, true)
  assert.equal(report.phase, 'ready')
  assert.equal(report.mode, 'spawned')
  assert.equal(report.settings.autoStart, true)
  assert.deepEqual(attempts, [true])
  assert.equal(calls.mcp.length, 1)
})

test('after stopping under default on-demand policy, retry waits instead of spawning again', async () => {
  const { ctx, calls } = makeCtx()
  const attempts = []
  let running = false
  const plugin = createGatewayPlugin(
    ctx,
    CONFIG,
    makeDeps({
      ensureGateway: async (options) => {
        attempts.push(options.autoStart)
        if (!running && !options.autoStart) {
          throw new GatewayUnavailableError('no easyeda-gateway responded and autoStart is disabled', { autoStartDisabled: true })
        }
        running = true
        return {
          gateway: { host: '127.0.0.1', port: 49800, version: '1.0.0', protocol: 1, uptime: 12, paired: true },
          mode: 'spawned',
          pid: 43212,
        }
      },
      stopGateway: async (args) => {
        running = false
        return { pid: args.pidHint, port: args.port, stopped: true, alreadyStopped: false, cleaned: ['endpoint.json'] }
      },
    }),
  )
  plugin.install()
  const waiting = await plugin.getReport({ retry: true })
  assert.equal(waiting.phase, 'idle')
  assert.deepEqual(attempts, [false])

  const started = await plugin.startGateway()
  assert.equal(started.phase, 'ready')
  assert.equal(calls.mcp.length, 1)
  assert.deepEqual(attempts, [false, true])

  const stopped = await plugin.stop()
  assert.equal(stopped.phase, 'stopped')
  assert.equal(calls.mcp.length, 1)

  const retried = await plugin.getReport({ retry: true })
  assert.equal(retried.ok, false)
  assert.equal(retried.phase, 'idle')
  assert.equal(retried.gateway, null)
  assert.equal(retried.lastError, null)
  assert.match(retried.summary, /等待启动/)
  assert.deepEqual(attempts, [false, true, false])
  assert.equal(calls.mcp.length, 1)
})

test('developer tools stop unregisters MCP, releases state and start reconnects', async () => {
  const { ctx, calls } = makeCtx()
  let ensured = 0
  let nextPid = 43210
  const stops = []
  const plugin = createGatewayPlugin(
    ctx,
    CONFIG,
    makeDeps({
      ensureGateway: async () => {
        ensured += 1
        return {
          gateway: { host: '127.0.0.1', port: 49800, version: '1.0.0', protocol: 1, uptime: ensured * 10, paired: true },
          mode: 'spawned',
          pid: nextPid++,
        }
      },
      stopGateway: async (args) => {
        stops.push(args)
        return { pid: args.pidHint, port: args.port, stopped: true, alreadyStopped: false, cleaned: ['endpoint.json', 'bridge.lock'] }
      },
    }),
  )
  plugin.install()
  const ready = await plugin.start()
  assert.equal(ready.ok, true)
  assert.equal(ready.pid, 43210)
  const route = calls.webServer[0]

  async function call(url, method = 'GET') {
    const res = {
      statusCode: 0,
      headers: {},
      body: '',
      headersSent: false,
      writableEnded: false,
      setHeader(name, value) {
        this.headers[name.toLowerCase()] = value
      },
      end(chunk = '') {
        this.body += chunk
        this.writableEnded = true
      },
    }
    await route.handler({ url, method }, res)
    return { status: res.statusCode, headers: res.headers, body: res.body, json: res.body ? JSON.parse(res.body) : null }
  }

  const disposedBefore = calls.disposedResources
  const stopResponse = await call('/api/eda-gateway/devtools/stop', 'POST')
  assert.equal(stopResponse.status, 200)
  const stopped = stopResponse.json.snapshot
  assert.equal(stopped.ok, false)
  assert.equal(stopped.phase, 'stopped')
  assert.equal(stopped.gateway, null)
  assert.equal(stopped.pid, null)
  assert.equal(stopped.eda.connected, false)
  assert.equal(stopped.eda.windows.length, 0)
  assert.match(stopped.summary, /已终止/)
  assert.ok(stopped.hints.some((hint) => hint.includes('启动网关')))
  assert.equal(calls.disposedResources, disposedBefore + 1)
  assert.deepEqual(stops, [{ gatewayHome: CONFIG.gatewayHome, port: 49800, pidHint: 43210, timeoutMs: 5000 }])
  assert.equal(stopResponse.body.includes(TOKEN), false)
  assert.equal(stopResponse.body.includes(PANEL_TOKEN), false)

  const diagnostic = await calls.tools[0].execute({ retry: false })
  assert.match(diagnostic.text, /已终止/)
  assert.match(diagnostic.text, /端口已释放/)

  const repeated = await plugin.stop()
  assert.equal(repeated.phase, 'stopped')
  assert.equal(stops.length, 1)

  const startResponse = await call('/api/eda-gateway/devtools/start', 'POST')
  assert.equal(startResponse.status, 200)
  const restarted = startResponse.json.snapshot
  assert.equal(restarted.ok, true)
  assert.equal(restarted.phase, 'ready')
  assert.equal(restarted.gateway.port, 49800)
  assert.equal(restarted.pid, 43211)
  assert.equal(restarted.eda.connected, true)
  assert.equal(ensured, 2)
  assert.equal(calls.mcp.length, 2)
  assert.equal(stops.length, 1)
})

test('a port that stays busy after the gateway exits is reported as a failed stop', async () => {
  const { ctx, calls } = makeCtx()
  const plugin = createGatewayPlugin(
    ctx,
    CONFIG,
    makeDeps({
      ensureGateway: async () => ({
        gateway: { host: '127.0.0.1', port: 49800, version: '1.0.0', protocol: 1, uptime: 5, paired: true },
        mode: 'spawned',
        pid: 43220,
      }),
      stopGateway: async () => {
        const error = new Error('gateway exited but the port still answers')
        error.code = 'EDA_GATEWAY_STOP_PORT_BUSY'
        error.gatewayGone = true
        throw error
      },
    }),
  )
  plugin.install()
  await plugin.start()
  const disposedBefore = calls.disposedResources
  const report = await plugin.stop()
  assert.equal(report.phase, 'failed')
  assert.equal(report.ok, false)
  assert.equal(report.gateway, null)
  assert.equal(report.pid, null)
  assert.equal(report.eda.connected, false)
  assert.equal(report.lastError.code, 'EDA_GATEWAY_STOP_PORT_BUSY')
  assert.equal(calls.disposedResources, disposedBefore + 1)
})
