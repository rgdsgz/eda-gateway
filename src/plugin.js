/**
 * EDA Gateway connection controller.
 *
 * Flow: discover an existing local easyeda-gateway (health, endpoint.json,
 * then the configured port range) -> spawn the vendored bridge if none and
 * autoStart is on -> read the gateway's agent token -> verify it with
 * /v1/status -> register a streamable-http DSH MCP server -> register the
 * skill and the diagnostic tool.
 *
 * All failures are captured in the diagnostic state: a missing EDA, a stale
 * token or a missing gateway never makes the plugin itself fail to load.
 */
import { normalizeConfig } from './config.js'
import {
  ensureGateway,
  fetchStatus,
  fetchJson,
  readTokens,
  readPanelToken,
  probePort,
  describeError,
  stopGateway,
  readEndpoint,
  GATEWAY_SERVICE,
} from './gateway.js'
import { buildSkillRegistration, EDA_TOOL_NAMES, prefixedToolName, SKILL_NAME } from './skill.js'
import { PHASE_LABELS, buildHints, createStatusToolDefinition } from './status-tool.js'
import { readUpstreamInfo } from './upstream.js'
import { createDevtoolsHandler, DEVTOOLS_ROUTE_PREFIX } from './devtools.js'

const nowIso = () => new Date().toISOString()

function codedError(code, message) {
  const error = new Error(message)
  error.code = code
  return error
}

function summarizeGateway(gateway) {
  return {
    host: gateway?.host ?? '127.0.0.1',
    port: gateway?.port ?? null,
    version: gateway?.version ?? null,
    protocol: gateway?.protocol ?? null,
    uptime: gateway?.uptime ?? null,
    paired: gateway?.paired ?? null,
    autoPair: gateway?.autoPair ?? null,
    pairingCode: gateway?.pairingCode ?? null,
    source: gateway?.source ?? null,
  }
}

function isConsumerWindow(entry) {
  return Boolean(entry) && entry.consumer === true
}

function toEdaState(statusData) {
  // bridge >= 2.1.0 reports `client` (the preferred consumer) plus `windows`
  // and `clients`; 2.0.x only reported `consumer`. Accept both shapes, but only
  // count schedulable EDA windows: operator transports (the extension's status
  // panel, auth/operator clients) also appear in `windows` with consumer:false.
  const client =
    statusData?.client && typeof statusData.client === 'object'
      ? statusData.client
      : statusData?.consumer && typeof statusData.consumer === 'object'
        ? statusData.consumer
        : null
  const windows = Array.isArray(statusData?.windows) ? statusData.windows.filter(isConsumerWindow) : []
  return {
    connected: client?.online === true || windows.some((entry) => entry.online === true),
    client,
    windows,
    onlineClients: windows.filter((entry) => entry.online === true).length || (client?.online === true ? 1 : 0),
    consumer: client, // backward-compatible alias for consumers of the diagnostic report
    tasks: statusData?.tasks ?? null,
  }
}

/**
 * @param {object} ctx host plugin context (mcpManager, skills, tools)
 * @param {object} [rawConfig] plugin row config
 * @param {object} [options] injectable implementations for tests
 */
export function createGatewayPlugin(ctx, rawConfig = {}, options = {}) {
  const logger = options.logger ?? (typeof console !== 'undefined' ? console : { info() {}, warn() {} })
  const normalizeConfigImpl = options.normalizeConfig ?? normalizeConfig
  const ensureGatewayImpl = options.ensureGateway ?? ensureGateway
  const stopGatewayImpl = options.stopGateway ?? stopGateway
  const readEndpointImpl = options.readEndpoint ?? readEndpoint
  const fetchStatusImpl = options.fetchStatus ?? fetchStatus
  const readTokensImpl = options.readTokens ?? readTokens
  const readPanelTokenImpl = options.readPanelToken ?? readPanelToken
  const probePortImpl = options.probePort ?? probePort
  const buildSkillImpl = options.buildSkillRegistration ?? buildSkillRegistration
  const fetchJsonImpl = options.fetchJson ?? fetchJson

  let config = null
  let configError = null
  try {
    config = normalizeConfigImpl(rawConfig ?? {})
  } catch (error) {
    configError = error
  }

  const state = {
    phase: 'idle',
    serverName: config?.serverName ?? null,
    gatewayHome: config?.gatewayHome ?? null,
    gateway: null,
    mode: null,
    pid: null,
    tokenPresent: false,
    eda: { connected: false, client: null, windows: [], onlineClients: 0, consumer: null, tasks: null },
    mcp: null,
    skill: { name: SKILL_NAME, registered: false },
    tools: [],
    upstream: options.upstream ?? readUpstreamInfo(),
    lastError: configError
      ? { code: configError.code || 'EDA_GATEWAY_CONFIG', message: configError.message }
      : null,
    hints: [],
    attempts: 0,
    live: null,
    updatedAt: nowIso(),
  }

  let disposed = false
  let startPromise = null
  let stopPromise = null
  let operationQueue = Promise.resolve()
  let toolDisposer = null
  let skillDisposer = null
  let mcpDisposer = null
  let devtoolsDisposer = null
  let currentToken = null
  let lastStatus = null

  // Serialize lifecycle work so a stop request and an in-flight autoStart can
  // never race each other (which could otherwise leave a freshly spawned
  // bridge alive after the user already asked to stop it).
  function enqueue(task) {
    const run = operationQueue.then(task, task)
    operationQueue = run.then(
      () => undefined,
      () => undefined,
    )
    return run
  }

  function resetStoppedState() {
    currentToken = null
    lastStatus = null
    state.gateway = null
    state.mode = null
    state.pid = null
    state.eda = { connected: false, client: null, windows: [], onlineClients: 0, consumer: null, tasks: null }
    state.live = { checkedAt: nowIso(), gatewayReachable: false }
    state.tokenPresent = Boolean(readTokensImpl(config.gatewayHome))
  }

  function disposeMcp() {
    if (mcpDisposer) {
      try {
        mcpDisposer()
      } catch (error) {
        logger.warn?.(`[eda-gateway] MCP unregister failed: ${describeError(error)}`)
      }
      mcpDisposer = null
    }
  }

  function refreshMcp() {
    if (!config) return
    try {
      const list = ctx.mcpManager.list?.()
      if (Array.isArray(list)) {
        const found = list.find((entry) => entry?.name === config.serverName)
        state.mcp = found
          ? { name: found.name, configured: found.configured === true, status: found.status ?? null }
          : { name: config.serverName, configured: false, status: null }
      }
    } catch (error) {
      state.mcp = { name: config.serverName, error: describeError(error) }
    }
  }

  async function refreshLive() {
    if (!config || !state.gateway) return
    try {
      const port = state.gateway.port
      const health = await probePortImpl(port, config.probeTimeoutMs)
      state.live = { checkedAt: nowIso(), gatewayReachable: Boolean(health) }
      if (health) {
        state.gateway = { ...state.gateway, ...summarizeGateway(health) }
        if (currentToken) {
          const status = await fetchStatusImpl({ port, token: currentToken, timeoutMs: config.probeTimeoutMs })
          state.live.statusOk = status.ok
          if (status.ok) {
            lastStatus = status.data
            state.eda = toEdaState(status.data)
          } else if (status.error) {
            state.live.error = status.error
          }
        }
      }
    } catch (error) {
      state.live = { checkedAt: nowIso(), gatewayReachable: false, error: describeError(error) }
    }
    state.hints = buildHints(state, config)
    state.updatedAt = nowIso()
  }

  async function runStart({ manual = false } = {}) {
    state.attempts += 1
    state.lastError = null
    state.live = null
    state.phase = 'starting'
    state.updatedAt = nowIso()
    disposeMcp()
    try {
      const ensured = await ensureGatewayImpl({
        gatewayHome: config.gatewayHome,
        portRange: config.portRange,
        // A click on 启动网关 is an explicit request to start even when the
        // profile config has autoStart=false. Ordinary start/retry keeps
        // honouring the configured policy.
        autoStart: manual ? true : config.autoStart,
        timeoutMs: config.startupTimeoutMs,
        probeTimeoutMs: config.probeTimeoutMs,
        logger,
      })
      state.gateway = summarizeGateway(ensured.gateway)
      state.mode = ensured.mode ?? null
      state.pid = ensured.pid ?? ensured.gateway?.pid ?? null
      if (state.pid === null && state.mode === 'attached') {
        try {
          const endpoint = readEndpointImpl(config.gatewayHome)
          if (
            endpoint?.service === GATEWAY_SERVICE &&
            Number(endpoint.port) === Number(state.gateway.port) &&
            Number.isInteger(endpoint.pid) &&
            endpoint.pid > 0
          ) {
            state.pid = endpoint.pid
          }
        } catch {}
      }
      state.phase = 'connecting'
      state.updatedAt = nowIso()

      const token = readTokensImpl(config.gatewayHome)
      state.tokenPresent = Boolean(token)
      if (!token) {
        throw codedError('EDA_GATEWAY_NO_TOKEN', `no agent token was found in ${config.gatewayHome}\\tokens.json`)
      }
      currentToken = token

      const status = await fetchStatusImpl({ port: state.gateway.port, token, timeoutMs: config.probeTimeoutMs })
      if (!status.ok) {
        throw codedError(status.code || 'EDA_GATEWAY_STATUS_FAILED', status.error || 'gateway status request failed')
      }
      lastStatus = status.data
      state.eda = toEdaState(status.data)

      const entry = {
        transport: 'streamable-http',
        url: `http://127.0.0.1:${state.gateway.port}/mcp`,
        headers: { Authorization: `Bearer ${token}` },
        startupTimeoutMs: Math.min(config.startupTimeoutMs, 30000),
        toolCallTimeoutMs: config.toolCallTimeoutMs,
        toolLoading: config.toolLoading,
      }
      try {
        mcpDisposer = ctx.mcpManager.register(config.serverName, entry)
      } catch (error) {
        throw codedError('EDA_GATEWAY_MCP_REGISTER_FAILED', describeError(error))
      }
      if (typeof mcpDisposer !== 'function') mcpDisposer = null

      state.phase = 'ready'
      state.updatedAt = nowIso()
      logger.info?.(
        `[eda-gateway] ready: gateway at 127.0.0.1:${state.gateway.port} (${state.mode}), MCP server "${config.serverName}" registered`,
      )
    } catch (error) {
      if (
        !manual &&
        config.autoStart === false &&
        error?.code === 'EDA_GATEWAY_UNAVAILABLE' &&
        error?.autoStartDisabled === true
      ) {
        // Default on-demand policy: no gateway is running and nobody asked
        // us to start one. This is a normal waiting state, not a failure.
        state.phase = 'idle'
        state.lastError = null
        logger.info?.('[eda-gateway] no running gateway found; waiting for an explicit start from EDA 监测 (autoStart=false)')
      } else {
        state.phase = 'failed'
        state.lastError = {
          code: error?.code || 'EDA_GATEWAY_FAILED',
          message: describeError(error),
        }
        logger.warn?.(`[eda-gateway] connection failed [${state.lastError.code}]: ${state.lastError.message}`)
      }
    }
    refreshMcp()
    state.hints = buildHints(state, config)
    state.updatedAt = nowIso()
    return buildReport()
  }

  function start({ manual = false } = {}) {
    if (disposed) return Promise.resolve(buildReport())
    if (configError) {
      state.phase = 'failed'
      state.hints = buildHints(state, null)
      return Promise.resolve(buildReport())
    }
    if (startPromise) return startPromise
    startPromise = enqueue(() => runStart({ manual })).finally(() => {
      startPromise = null
    })
    return startPromise
  }

  function startGateway() {
    return start({ manual: true })
  }

  async function runStop() {
    if (disposed) return buildReport()
    if (!config) return buildReport()
    if (state.phase === 'stopped' && !state.gateway) return buildReport()
    state.phase = 'stopping'
    state.lastError = null
    state.updatedAt = nowIso()
    try {
      const result = await stopGatewayImpl({
        gatewayHome: config.gatewayHome,
        port: state.gateway?.port ?? null,
        pidHint: state.pid ?? null,
        timeoutMs: 5000,
      })
      disposeMcp()
      resetStoppedState()
      state.mcp = { name: config.serverName, configured: false, status: null }
      state.phase = 'stopped'
      state.lastError = null
      logger.info?.(
        `[eda-gateway] gateway stopped: pid ${result.pid}${result.alreadyStopped ? ' (already gone)' : ''}, ` +
          `port ${result.port ?? '?'} released`,
      )
    } catch (error) {
      // The process exited but something else still answers on its port.
      // Forget the dead gateway so the user can retry stopping/starting,
      // while keeping the port-busy error visible in the diagnostics.
      if (error?.gatewayGone) {
        disposeMcp()
        resetStoppedState()
        state.mcp = { name: config.serverName, configured: false, status: null }
      }
      state.phase = 'failed'
      state.lastError = { code: error?.code || 'EDA_GATEWAY_STOP_FAILED', message: describeError(error) }
      logger.warn?.(`[eda-gateway] stop failed [${state.lastError.code}]: ${state.lastError.message}`)
    }
    state.hints = buildHints(state, config)
    state.updatedAt = nowIso()
    return buildReport()
  }

  function stop() {
    if (disposed) return Promise.resolve(buildReport())
    if (stopPromise) return stopPromise
    stopPromise = enqueue(() => runStop()).finally(() => {
      stopPromise = null
    })
    return stopPromise
  }

  function buildReport() {
    const hints = state.hints.length > 0 ? state.hints : buildHints(state, config)
    const phase = state.phase
    const ok = phase === 'ready'
    const gateway = state.gateway
    const lastError = state.lastError
    const mcpText = state.mcp
      ? `${state.mcp.name}${state.mcp.status ? ` — ${JSON.stringify(state.mcp.status)}` : state.mcp.configured ? '' : ' — 尚未注册'}`
      : '尚未注册'

    let summary
    if (ok) {
      summary = `就绪：本地网关 127.0.0.1:${gateway.port}，DSH MCP 服务 ${config.serverName} 已注册；EDA 扩展${state.eda.connected ? '已连接' : '尚未连接'}。`
    } else if (phase === 'failed') {
      summary = `失败（${lastError?.code || 'EDA_GATEWAY_FAILED'}）：${lastError?.message || 'unknown error'}`
    } else if (phase === 'stopped') {
      summary = '已终止：本地网关已停止，端口已释放。'
    } else if (phase === 'idle' && config && config.autoStart === false) {
      summary = '等待启动：未发现已运行的本地网关。插件按需启动（autoStart=false），需要时在「EDA 监测」点击「启动网关」，或先启动外部网关后点击「重试连接」。'
    } else {
      summary = `阶段 ${phase}：${PHASE_LABELS[phase] ?? phase}`
    }

    const lines = [`EDA Gateway 诊断 — ${PHASE_LABELS[phase] ?? phase}（${phase}）`]
    lines.push(`- 状态: ${ok ? '就绪' : phase === 'failed' ? '失败' : phase === 'idle' ? '等待启动' : phase}`)
    if (gateway) {
      const where = state.mode === 'spawned' ? `由本插件启动 (pid ${state.pid ?? '?'})` : '复用已运行的网关'
      lines.push(
        `- 网关: 127.0.0.1:${gateway.port} · v${gateway.version ?? '?'} · protocol ${gateway.protocol ?? '?'} · uptime ${gateway.uptime ?? '?'}s · ${where}`,
      )
    } else if (phase === 'stopped') {
      lines.push('- 网关: 已终止（本地网关进程已停止，端口已释放）')
    } else if (phase === 'idle') {
      lines.push('- 网关: 未启动（未发现可复用的本地网关，等待按需启动）')
    } else {
      lines.push('- 网关: 未找到（127.0.0.1 端口扫描无 easyeda-gateway 响应）')
    }
    lines.push(`- 状态目录: ${config?.gatewayHome ?? state.gatewayHome ?? '(invalid config)'}`)
    if (state.upstream?.version) {
      const upstreamCommit = state.upstream.commit ? ` · ${String(state.upstream.commit).slice(0, 8)}` : ''
      lines.push(
        `- 内置上游: eext-run-api-gateway v${state.upstream.version}${upstreamCommit}（bridge.mjs / AGENT-SKILL.md 的版本见 upstream.json）`,
      )
    }
    lines.push(`- agent 令牌: ${state.tokenPresent ? 'tokens.json 中已找到' : '未找到'}`)
    lines.push(
      `- EDA 扩展: ${state.eda.connected ? '已连接' : '未连接'}` +
        (state.eda.onlineClients ? ` · 在线窗口 ${state.eda.onlineClients}` : '') +
        (state.eda.windows?.length ? ` · ${state.eda.windows.map((w) => w?.project?.name || w?.page?.name || w?.clientId || '未知窗口').join('、')}` : '') +
        (state.eda.client ? ` · client=${JSON.stringify(state.eda.client).slice(0, 400)}` : ''),
    )
    lines.push(`- DSH MCP: ${mcpText}`)
    if (config) lines.push(`- MCP 工具超时: ${config.toolCallTimeoutMs} ms（长耗时 EDA 操作可等这么久；可在插件配置 toolCallTimeoutMs 调整）`)
    lines.push(`- 技能: ${state.skill.registered ? `${state.skill.name} 已注册` : '未注册'}`)
    if (state.tools.length > 0) lines.push(`- 期望的 MCP 工具: ${state.tools.join(', ')}`)
    if (state.live) {
      const liveText =
        phase === 'stopped'
          ? '网关已终止'
          : state.live.gatewayReachable === false
            ? '网关无响应'
            : state.live.gatewayReachable
              ? '网关可达'
              : '未知'
      lines.push(`- 实时探测: ${liveText}${state.live.error ? ` · ${state.live.error}` : ''}`)
    }
    if (lastError) lines.push(`- 最后错误: ${lastError.code} — ${lastError.message}`)
    if (hints.length > 0) {
      lines.push('', '下一步:')
      for (const hint of hints) lines.push(`- ${hint}`)
    }

    return {
      ok,
      phase,
      summary,
      text: lines.join('\n'),
      hints,
      serverName: config?.serverName ?? null,
      gatewayHome: config?.gatewayHome ?? null,
      gateway,
      mode: state.mode,
      pid: state.pid,
      gatewayReachable: state.live?.gatewayReachable ?? null,
      tokenPresent: state.tokenPresent,
      eda: state.eda,
      mcp: state.mcp,
      mcpEntry: gateway ? { name: config?.serverName, url: `http://127.0.0.1:${gateway.port}/mcp`, toolLoading: config?.toolLoading, toolCallTimeoutMs: config?.toolCallTimeoutMs } : null,
      tools: state.tools,
      skill: state.skill,
      upstream: state.upstream,
      lastError,
      attempts: state.attempts,
      live: state.live,
      settings: config
        ? {
            gatewayHome: config.gatewayHome,
            serverName: config.serverName,
            portRange: config.portRange,
            autoStart: config.autoStart,
            probeTimeoutMs: config.probeTimeoutMs,
            startupTimeoutMs: config.startupTimeoutMs,
            toolCallTimeoutMs: config.toolCallTimeoutMs,
            toolLoading: config.toolLoading,
          }
        : null,
      checkedAt: nowIso(),
    }
  }

  async function getReport({ retry = false } = {}) {
    if (configError) {
      state.phase = 'failed'
      return buildReport()
    }
    if (retry) {
      await start()
    } else if (startPromise) {
      await startPromise
    } else if (stopPromise) {
      await stopPromise
    } else {
      await enqueue(() => refreshLive())
    }
    refreshMcp()
    return buildReport()
  }

  /**
   * Snapshot for the in-DSH developer tools. Reads the gateway's status,
   * recent task activity and log tail server-side. Activity and logs are
   * operator endpoints: the gateway only accepts a paired panel token for
   * them (the agent token is valid for /v1/status and MCP only). Both tokens
   * stay inside the host process and never leave it.
   */
  async function getTelemetry({ activityLimit = 50, logLines = 120 } = {}) {
    const startedAt = Date.now()
    const report = await getReport()
    const limit = Math.max(1, Math.min(200, Number(activityLimit) || 50))
    const tail = Math.max(1, Math.min(200, Number(logLines) || 120))
    const statusWindows = Array.isArray(lastStatus?.windows) ? lastStatus.windows.filter(isConsumerWindow) : []
    const statusConsumerIds = new Set(statusWindows.map((entry) => entry.clientId).filter(Boolean))
    const telemetry = {
      ok: report.ok,
      phase: report.phase,
      summary: report.summary,
      checkedAt: report.checkedAt,
      serverTime: nowIso(),
      latencyMs: Date.now() - startedAt,
      gateway: report.gateway,
      mode: report.mode,
      pid: report.pid,
      gatewayReachable: report.gatewayReachable,
      tokenPresent: report.tokenPresent,
      eda: report.eda,
      status: lastStatus
        ? {
            service: lastStatus.service,
            version: lastStatus.version,
            protocol: lastStatus.protocol,
            uptime: lastStatus.uptime,
            client: lastStatus.client ?? lastStatus.consumer ?? null,
            clients: Array.isArray(lastStatus.clients)
              ? lastStatus.clients.filter((entry) => entry && statusConsumerIds.has(entry.clientId))
              : [],
            windows: statusWindows,
            tasks: lastStatus.tasks ?? null,
          }
        : null,
      mcp: report.mcp,
      skill: report.skill,
      tools: report.tools,
      upstream: report.upstream,
      hints: report.hints,
      lastError: report.lastError,
      settings: report.settings,
      activity: [],
      logs: [],
      sources: { activity: null, logs: null },
    }
    const port = report.gateway?.port
    if (config && port && currentToken && report.gatewayReachable !== false) {
      const timeoutMs = Math.max(config.probeTimeoutMs, 2000)
      const base = `http://127.0.0.1:${port}`
      let panelToken = null
      try {
        panelToken = readPanelTokenImpl(config.gatewayHome)
      } catch (error) {
        panelToken = null
      }
      if (!panelToken) {
        const error = 'tokens.json 中没有已配对的 panel 令牌'
        telemetry.sources.activity = { ok: false, error }
        telemetry.sources.logs = { ok: false, error }
        telemetry.latencyMs = Date.now() - startedAt
        telemetry.serverTime = nowIso()
        return telemetry
      }
      const [activity, logs] = await Promise.all([
        fetchJsonImpl(`${base}/v1/activity?limit=${limit}`, { token: panelToken, timeoutMs }),
        fetchJsonImpl(`${base}/v1/logs?tail=${tail}`, { token: panelToken, timeoutMs }),
      ])
      if (activity.ok && activity.body?.ok === true && Array.isArray(activity.body.data?.activity)) {
        telemetry.activity = activity.body.data.activity
        telemetry.sources.activity = { ok: true }
      } else {
        telemetry.sources.activity = {
          ok: false,
          error: activity.error || `HTTP ${activity.status ?? 0}`,
        }
      }
      if (logs.ok && logs.body?.ok === true && Array.isArray(logs.body.data?.lines)) {
        telemetry.logs = logs.body.data.lines
        telemetry.sources.logs = { ok: true }
      } else {
        telemetry.sources.logs = { ok: false, error: logs.error || `HTTP ${logs.status ?? 0}` }
      }
    }
    telemetry.latencyMs = Date.now() - startedAt
    telemetry.serverTime = nowIso()
    return telemetry
  }

  function install() {
    const controller = { getReport, getTelemetry, start, startGateway, stop, dispose }

    if (configError) {
      state.phase = 'failed'
      state.hints = buildHints(state, null)
    }

    try {
      toolDisposer = ctx.tools.register(createStatusToolDefinition(controller))
    } catch (error) {
      state.toolError = describeError(error)
      logger.warn?.(`[eda-gateway] could not register the eda_gateway_status tool: ${state.toolError}`)
    }

    if (config) {
      try {
        const registration = buildSkillImpl({ serverName: config.serverName })
        skillDisposer = ctx.skills.register(registration)
        state.skill = { name: SKILL_NAME, registered: true }
      } catch (error) {
        state.skill = { name: SKILL_NAME, registered: false, error: describeError(error) }
        logger.warn?.(`[eda-gateway] could not register the ${SKILL_NAME} skill: ${describeError(error)}`)
      }
      state.tools = EDA_TOOL_NAMES.map((name) => prefixedToolName(config.serverName, name))
      state.hints = buildHints(state, config)

      try {
        if (typeof ctx.webServer?.register === 'function') {
          const handler = createDevtoolsHandler({
            getTelemetry,
            retry: () => getReport({ retry: true }),
            startGateway,
            stop,
          })
          devtoolsDisposer = ctx.webServer.register({
            kind: 'prefix',
            path: DEVTOOLS_ROUTE_PREFIX,
            handler,
            auth: 'required',
          })
        }
      } catch (error) {
        state.devtoolsError = describeError(error)
        logger.warn?.(`[eda-gateway] could not register the developer tools route: ${state.devtoolsError}`)
      }
    }
    state.updatedAt = nowIso()
    return controller
  }

  function dispose() {
    if (disposed) return
    disposed = true
    disposeMcp()
    for (const disposeResource of [devtoolsDisposer, skillDisposer, toolDisposer]) {
      if (typeof disposeResource === 'function') {
        try {
          disposeResource()
        } catch (error) {
          logger.warn?.(`[eda-gateway] unregister failed: ${describeError(error)}`)
        }
      }
    }
    devtoolsDisposer = null
    skillDisposer = null
    toolDisposer = null
    state.updatedAt = nowIso()
    logger.info?.('[eda-gateway] disposed')
  }

  return { install, start, startGateway, stop, getReport, getTelemetry, dispose }
}
