/**
 * Configuration defaults and normalization for the DSH EDA Gateway plugin.
 * No third-party dependencies: plain Node.js.
 */
import os from 'node:os'
import path from 'node:path'

export const PLUGIN_ID = 'eda-gateway'
export const DEFAULT_SERVER_NAME = 'easyeda-gateway'
export const DEFAULT_PORT_RANGE = [49800, 49809]
export const DEFAULT_PROBE_TIMEOUT_MS = 1500
export const DEFAULT_STARTUP_TIMEOUT_MS = 15000
export const DEFAULT_TOOL_CALL_TIMEOUT_MS = 630000
export const MAX_TOOL_CALL_TIMEOUT_MS = 3600000

/** Same shape the DSH MCP client accepts for a serverName. */
export const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/

export class GatewayConfigError extends Error {
  constructor(message) {
    super(message)
    this.name = 'GatewayConfigError'
    this.code = 'EDA_GATEWAY_CONFIG'
  }
}

/**
 * Where easyeda-gateway keeps endpoint.json / tokens.json / config.json.
 * Mirrors bridge.mjs: explicit plugin config, then EASYEDA_GATEWAY_HOME,
 * then the per-user state directory.
 * @param {unknown} configured value of the plugin's gatewayHome option
 * @param {Record<string, string | undefined>} [env]
 * @param {string} [platform]
 */
export function resolveGatewayHome(configured, env = process.env, platform = process.platform) {
  if (typeof configured === 'string' && configured.trim() !== '') return path.resolve(configured.trim())
  const fromEnv = env.EASYEDA_GATEWAY_HOME
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') return fromEnv
  if (platform === 'win32') {
    const base = env.LOCALAPPDATA || path.join(env.USERPROFILE || os.homedir(), 'AppData', 'Local')
    return path.join(base, 'easyeda-gateway')
  }
  return path.join(env.HOME || os.homedir(), '.config', 'easyeda-gateway')
}

function positiveNumber(value, fallback, max) {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new GatewayConfigError(`must be a positive number, got ${JSON.stringify(value)}`)
  }
  return Math.min(Math.round(value), max)
}

function normalizePortRange(value) {
  const range = value === undefined || value === null ? DEFAULT_PORT_RANGE : value
  if (!Array.isArray(range) || range.length !== 2 || !range.every(Number.isInteger)) {
    throw new GatewayConfigError('portRange must be [low, high] with integer ports')
  }
  const [low, high] = range
  if (low < 1 || high > 65535 || low > high) {
    throw new GatewayConfigError(`portRange ${low}-${high} is not a valid port range`)
  }
  if (high - low > 200) throw new GatewayConfigError('portRange may span at most 200 ports')
  return [low, high]
}

/**
 * Normalize the raw plugin config (from cordis.patch.yml / the config editor).
 * @param {Record<string, unknown>} [raw]
 * @param {{ env?: Record<string, string | undefined>, platform?: string }} [context]
 */
export function normalizeConfig(raw = {}, context = {}) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new GatewayConfigError('plugin config must be an object')
  }
  const serverName = raw.serverName === undefined ? DEFAULT_SERVER_NAME : String(raw.serverName).trim()
  if (!SERVER_NAME_PATTERN.test(serverName)) {
    throw new GatewayConfigError(
      `serverName "${serverName}" is invalid: use 1-32 characters from A-Z a-z 0-9 _ -`,
    )
  }
  const gatewayHome = resolveGatewayHome(raw.gatewayHome, context.env ?? process.env, context.platform ?? process.platform)
  return {
    gatewayHome,
    serverName,
    portRange: normalizePortRange(raw.portRange),
    // On-demand by default: only spawn the bundled gateway when explicitly
    // enabled. An already running gateway is still discovered and reused.
    autoStart: raw.autoStart === true,
    probeTimeoutMs: positiveNumber(raw.probeTimeoutMs, DEFAULT_PROBE_TIMEOUT_MS, 60000),
    startupTimeoutMs: positiveNumber(raw.startupTimeoutMs, DEFAULT_STARTUP_TIMEOUT_MS, 120000),
    toolCallTimeoutMs: positiveNumber(raw.toolCallTimeoutMs, DEFAULT_TOOL_CALL_TIMEOUT_MS, MAX_TOOL_CALL_TIMEOUT_MS),
    toolLoading: raw.toolLoading === 'on-demand' ? 'on-demand' : 'eager',
  }
}
