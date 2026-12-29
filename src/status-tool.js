/**
 * eda_gateway_status: the connection diagnostic tool exposed by the plugin.
 * Written as a plain DSH ToolDefinition object (no imports from DSH packages,
 * which are not resolvable from a third-party profile bundle).
 */

export const STATUS_TOOL_NAME = 'eda_gateway_status'

export const PHASE_LABELS = {
  idle: '未开始',
  starting: '正在发现/启动本地网关…',
  connecting: '正在验证令牌并注册 MCP…',
  ready: '就绪',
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
    if (config && config.autoStart === false) hints.push('当前 autoStart=false：先把插件配置 autoStart 设为 true（或手动启动 bridge）再重试。')
  }
  if (code === 'EDA_GATEWAY_NO_TOKEN' || code === 'EDA_GATEWAY_UNAUTHORIZED') {
    hints.push('网关上没有可用的 agent 令牌（tokens.json）。重启 easyeda-gateway 进程（停止后重试，插件会再拉起自带的 bridge）或重新配对 EDA 扩展，然后 retry。')
  }
  if (code === 'EDA_GATEWAY_STATUS_FAILED' || code === 'EDA_GATEWAY_NO_TOKEN') {
    hints.push('先确认 /v1/health 正常，再检查网关状态目录 permissions 与 tokens.json 是否为合法 JSON。')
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
        '需要停止时可在任务管理器结束该进程，或使用网关服务目录里的 stop 脚本。',
    )
  }
  if (state.phase === 'failed' || state.phase === 'idle' || state.phase === 'starting') {
    hints.push('修正后调用 eda_gateway_status 并传 retry:true，重新执行发现 → 自启动 → 读令牌 → 注册 MCP。')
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
      '传 retry=true 会重新发现/自启动网关并重新注册 MCP，然后返回最新状态。连接 EDA 出问题或 eda_* 工具报错时先调用它。',
    parameters: {
      type: 'object',
      properties: {
        retry: {
          type: 'boolean',
          description: '重新执行发现 → 自启动 → 读令牌 → 注册 MCP 的流程，再返回状态。默认 false，只读地刷新网关/EDA 状态。',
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
