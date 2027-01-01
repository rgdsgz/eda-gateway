/**
 * eda_gateway_status: the connection diagnostic tool exposed by the plugin.
 * Written as a plain DSH ToolDefinition object (no imports from DSH packages,
 * which are not resolvable from a third-party profile bundle).
 */

export const STATUS_TOOL_NAME = 'eda_gateway_status'

export const PHASE_LABELS = {
  idle: '等待启动（按需启动）',
  starting: '正在发现/启动本地网关…',
  connecting: '正在验证令牌并注册 MCP…',
  ready: '就绪',
  stopping: '正在终止本地网关…',
  stopped: '已终止（端口已释放）',
  failed: '失败',
}

/**
 * Actionable next steps derived from the connection state.
 * @returns {string[]}
 */
export function buildHints(state, config) {
  const hints = []
  const code = state.lastError?.code

  if (code === 'EDA_GATEWAY_CONFIG') {
    hints.push('插件配置无效：修正 config 后重载插件，或把配置改回默认值（serverName=easyeda-gateway、portRange=[49800,49809]）。')
  }
  if (code === 'EDA_GATEWAY_MCP_REGISTER_FAILED') {
    hints.push(
      `MCP 注册失败：通常是 serverName "${state.serverName ?? 'easyeda-gateway'}" 已被另一个 MCP 服务占用。把插件配置 serverName 换成别的名字（1-32 个 A-Z a-z 0-9 _ - 字符）后重试。`,
    )
  }
  if (code === 'EDA_GATEWAY_UNAVAILABLE') {
    hints.push('确认已安装嘉立创EDA专业版和 Run API Gateway 扩展；在 EDA 顶部菜单 Run API Gateway → 开启桥接...，并保持状态面板打开或最小化。')
    if (config && config.autoStart === false) hints.push('当前 autoStart=false（按需启动）：在 EDA 监测点击「启动网关」显式启动，或把插件配置 autoStart 设为 true 恢复自动启动后再重试。')
  }
  if (code === 'EDA_GATEWAY_NO_TOKEN' || code === 'EDA_GATEWAY_UNAUTHORIZED') {
    hints.push('网关上没有可用的 agent 令牌（tokens.json）。重启 easyeda-gateway 进程（停止后重试，插件会再拉起自带的 bridge）或重新配对 EDA 扩展，然后 retry。')
  }
  if (code === 'EDA_GATEWAY_STATUS_FAILED' || code === 'EDA_GATEWAY_NO_TOKEN') {
    hints.push('先确认 /v1/health 正常，再检查网关状态目录 permissions 与 tokens.json 是否为合法 JSON。')
  }
  if (code === 'EDA_GATEWAY_NOT_MANAGED') {
    hints.push('状态目录里没有可核验的 easyeda-gateway endpoint.json，因此没有终止任何进程。可重新启动网关，或在任务管理器确认实际运行的服务。')
  }
  if (code === 'EDA_GATEWAY_STOP_UNVERIFIED') {
    hints.push('为避免误杀其它 Node/DSH 进程，插件拒绝了这次终止：PID 的命令行与当前网关状态目录不匹配或无法读取。可在任务管理器按 PID 手动确认后结束它，再点「重试连接」。')
  }
  if (code === 'EDA_GATEWAY_STOP_TIMEOUT' || code === 'EDA_GATEWAY_STOP_FAILED') {
    hints.push('网关进程未能在规定时间内退出：可稍后重试「终止网关」，或以管理员身份检查该 PID 是否仍有权限占用。')
  }
  if (code === 'EDA_GATEWAY_STOP_PORT_BUSY') {
    hints.push('网关进程已经退出，但端口仍有程序响应 /v1/health。请检查是否有其它 EDA 窗口或手动启动的 gateway 占用了端口，再重试启动或终止。')
  }

  if (state.gateway?.pairingCode) {
    hints.push(
      `网关要求配对码：${state.gateway.pairingCode}（10 分钟内有效，过期可重新查询 health 获取）。请把该 6 位配对码原样转述给用户，在 EDA 弹窗中输入。`,
    )
  }
  if (state.gateway && state.gateway.paired === false && state.phase === 'ready') {
    hints.push('网关已运行但尚无 EDA 面板令牌（paired=false）：在嘉立创EDA专业版里打开 Run API Gateway 状态面板，完成扩展配对。')
  }

  if (state.phase === 'ready' && state.eda && !state.eda.connected) {
    hints.push(
      '网关与 DSH MCP 已就绪，但 EDA 扩展尚未连接（/v1/status 的 client 为空/离线，且 windows 为空）。在嘉立创EDA专业版顶部菜单 Run API Gateway → 开启桥接...，并保持状态面板打开或最小化；然后重试 eda_* 工具即可。',
    )
  }
  if (state.eda?.connected && (state.eda.windows?.length ?? 0) > 1) {
    hints.push(
      `检测到 ${state.eda.windows.length} 个 EDA 窗口：调用工具时可用 window 参数按 clientId / 工程名 / 工程 UUID 指定目标；不指定时单窗口自动路由，多窗口会返回 WINDOW_REQUIRED 和窗口清单。`,
    )
  }
  if (state.phase === 'ready') {
    hints.push('若 eda_* 工具仍报 EDA_NOT_CONNECTED：以 EDA 扩展状态面板为准（已连接就不要重启网关）；先查面板与 health，再调用 eda_context。')
  }
  if (state.mode === 'spawned') {
    hints.push(
      '本次会话的网关由插件在后台启动（bridge 进程独立于插件生命周期，插件卸载不会结束它）。' +
        (state.pid ? `pid=${state.pid}。` : '') +
        '需要停止时打开 DSH 的 EDA 监测 →「终止网关」，停止后端口会释放。',
    )
  }
  if (state.phase === 'ready' && state.gateway) {
    hints.push('用完后可在 DSH 的 EDA 监测点击「终止网关」释放本地端口；停止后仍可在面板点击「启动网关」重新拉起。')
  }
  if (state.phase === 'stopped') {
    hints.push(
      config?.autoStart === false
        ? '网关已终止，端口已释放，MCP 已注销。需要继续使用时，在 EDA 监测点击「启动网关」（会显式启动，不受 autoStart=false 限制）。'
        : '网关已终止，端口已释放，MCP 已注销。需要继续使用时，在 EDA 监测点击「启动网关」，或调用 eda_gateway_status 并传 retry:true。',
    )
  }
  if (state.phase === 'idle') {
    hints.push(
      config?.autoStart === false
        ? '当前按需启动（autoStart=false）：需要时在 DSH 的 EDA 监测点击「启动网关」；如果外部已经启动了网关，可在面板点击「重试连接」或调用 eda_gateway_status retry:true 来发现并复用，不会自动拉起新进程。'
        : '尚未发现可用的本地网关：调用 eda_gateway_status 并传 retry:true 重新发现或启动网关，然后读令牌并注册 MCP。',
    )
  }
  if (state.phase === 'failed' || state.phase === 'starting') {
    hints.push(
      config?.autoStart === true
        ? '修正后调用 eda_gateway_status 并传 retry:true，重新执行发现 → 启动网关 → 读令牌 → 注册 MCP。'
        : '修正后可点击「重试连接」重新发现/复用已运行的网关；需要新启动网关时点击「启动网关」（或把配置 autoStart 设为 true 后 retry）。',
    )
  }
  return [...new Set(hints)]
}

const OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    ok: { type: 'boolean' },
    phase: { type: 'string' },
    summary: { type: 'string' },
    text: { type: 'string' },
    hints: { type: 'array', items: { type: 'string' } },
  },
  required: ['ok', 'phase', 'summary', 'text', 'hints'],
  additionalProperties: true,
}

export function createStatusToolDefinition(controller) {
  return {
    name: STATUS_TOOL_NAME,
    description:
      '诊断嘉立创EDA（EasyEDA Pro）连接：检查本地 Run API Gateway 健康、令牌鉴权、EDA 扩展连接与 DSH MCP 注册状态，并给出下一步提示。' +
      '传 retry=true 会重新发现已运行的网关（autoStart=true 时也会启动网关）并重新注册 MCP，然后返回最新状态。默认按需启动（autoStart=false），需要新启动时请在「EDA 监测」面板点击「启动网关」。连接 EDA 出问题或 eda_* 工具报错时先调用它。',
    parameters: {
      type: 'object',
      properties: {
        retry: {
          type: 'boolean',
          description: '重新执行发现 →（仅 autoStart=true 或已有网关时）启动/复用 → 读令牌 → 注册 MCP 的流程，再返回状态。默认 false，只读地刷新网关/EDA 状态。',
        },
      },
      additionalProperties: false,
    },
    output: {
      schema: OUTPUT_SCHEMA,
      render(_args, value) {
        const text = typeof value?.text === 'string' ? value.text : JSON.stringify(value, null, 2)
        return [{ type: 'text', text }]
      },
    },
    async execute(args) {
      return await controller.getReport({ retry: args?.retry === true })
    },
  }
}
