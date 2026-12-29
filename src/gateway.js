/**
 * Local Run API Gateway ("easyeda-gateway") connectivity.
 *
 * Everything here is plain Node.js (global fetch, node:child_process) so the
 * plugin needs no runtime dependencies beyond the DSH host itself.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const GATEWAY_SERVICE = 'easyeda-gateway'
export const BRIDGE_HOST = '127.0.0.1'
export const BRIDGE_SCRIPT = fileURLToPath(new URL('../assets/bridge.mjs', import.meta.url))

export class GatewayUnavailableError extends Error {
  constructor(message, details = {}) {
    super(message)
    this.name = 'GatewayUnavailableError'
    this.code = 'EDA_GATEWAY_UNAVAILABLE'
    Object.assign(this, details)
  }
}

export function describeError(error) {
  if (error === undefined || error === null) return 'unknown error'
  if (typeof error === 'string') return error
  if (error.name === 'AbortError' || error.name === 'TimeoutError' || error.code === 'ABORT_ERR') return 'request timed out'
  const message = error.message || String(error)
  const cause = error.cause
  if (cause && cause.code) return `${message} (${cause.code})`
  return message
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function readJsonFile(file, logger) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
  } catch (error) {
    if (error && error.code !== 'ENOENT') logger?.debug?.(`[eda-gateway] cannot read ${file}: ${describeError(error)}`)
    return null
  }
}

/**
 * A single HTTP JSON request with a hard timeout.
 * Never throws: network failures become { ok:false, status:0, error }.
 */
export async function fetchJson(url, { token, timeoutMs = 1500, signal } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, { once: true })
  try {
    const headers = { accept: 'application/json' }
    if (token) headers.authorization = `Bearer ${token}`
    const response = await fetch(url, { headers, signal: controller.signal })
    let body = null
    try {
      body = await response.json()
    } catch {
      body = null
    }
    return { ok: response.ok, status: response.status, body }
  } catch (error) {
    return { ok: false, status: 0, error: describeError(error) }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

export function healthUrl(port) {
  return `http://${BRIDGE_HOST}:${port}/v1/health`
}

/**
 * Probe one port and validate that it is really an easyeda-gateway.
 * @returns {Promise<object|null>}
 */
export async function probePort(port, timeoutMs = 1500) {
  const response = await fetchJson(healthUrl(port), { timeoutMs })
  const health = response.body?.data
  if (!response.ok || response.body?.ok !== true || health?.service !== GATEWAY_SERVICE) return null
  return {
    port,
    host: BRIDGE_HOST,
    service: health.service,
    version: health.version,
    protocol: health.protocol,
    uptime: health.uptime,
    authRequired: health.authRequired !== false,
    paired: health.paired === true,
    autoPair: health.autoPair === true,
    pairingCode: typeof health.pairingCode === 'string' ? health.pairingCode : null,
  }
}

/**
 * Find the gateway this DSH profile should use.
 *
 * Order: the endpoint.json written by the gateway last (preferred, likely the
 * port the EDA extension remembers), then the configured port range ascending.
 * All probes are read-only GET /v1/health and never disturb the gateway.
 */
export async function discoverGateway({ gatewayHome, portRange, timeoutMs = 1500, signal } = {}) {
  const candidates = []
  if (gatewayHome) {
    const endpoint = readJsonFile(path.join(gatewayHome, 'endpoint.json'))
    if (endpoint && Number.isInteger(endpoint.port)) {
      candidates.push({ port: endpoint.port, source: 'endpoint' })
    }
  }
  const [low, high] = portRange ?? [49800, 49809]
  for (let port = low; port <= high; port += 1) candidates.push({ port, source: 'range' })
  const list = []
  const seen = new Set()
  for (const candidate of candidates) {
    if (seen.has(candidate.port)) continue
    seen.add(candidate.port)
    list.push(candidate)
  }
  // Probe in parallel to keep discovery fast (at most 202 loopback requests).
  const results = await Promise.all(
    list.map(async (candidate) => {
      const found = await probePort(candidate.port, timeoutMs)
      return found ? { ...found, source: candidate.source } : null
    }),
  )
  // Prefer endpoint-ranked results; otherwise lowest port (same preference the
  // EDA extension uses when it scans the range itself).
  for (const result of results) if (result) return result
  return null
}

export function readTokens(gatewayHome) {
  const tokens = readJsonFile(path.join(gatewayHome, 'tokens.json'))
  const agent = tokens?.agent
  return typeof agent === 'string' && /^[a-fA-F0-9]{16,}$/.test(agent) ? agent : null
}

/**
 * The gateway keeps the agent token (MCP + /v1/status) and the panel tokens
 * (paired EDA windows + operator endpoints such as /v1/activity and /v1/logs)
 * separate. Read a panel token for the local operator snapshot only; it must
 * stay inside the host process and is never reported or forwarded to clients.
 */
export function readPanelToken(gatewayHome) {
  const tokens = readJsonFile(path.join(gatewayHome, 'tokens.json'))
  const panel = Array.isArray(tokens?.panel) ? tokens.panel : []
  const token = panel.find((entry) => typeof entry === 'string' && /^[a-fA-F0-9]{16,}$/.test(entry))
  return token ?? null
}

export function readEndpoint(gatewayHome) {
  return readJsonFile(path.join(gatewayHome, 'endpoint.json'))
}

export function bridgeLogPaths(gatewayHome) {
  const logs = path.join(gatewayHome, 'logs')
  return { logsDir: logs, stdout: path.join(logs, 'gateway.out.log'), stderr: path.join(logs, 'gateway.err.log') }
}

/**
 * Spawn the vendored gateway bridge as a detached local service.
 * Uses the DSH host's own Node/Electron runtime so no separate Node install
 * is required. Never kills the service on plugin unload.
 */
export function ensureBridgeScript(gatewayHome, scriptPath = BRIDGE_SCRIPT) {
  const target = path.join(gatewayHome, 'bridge.mjs')
  const source = fs.readFileSync(scriptPath)
  let same = false
  try {
    same = fs.readFileSync(target).equals(source)
  } catch {}
  if (!same) fs.writeFileSync(target, source)
  return target
}

export function spawnBridge({ gatewayHome, scriptPath = BRIDGE_SCRIPT, env = process.env, nodePath = process.execPath } = {}) {
  fs.mkdirSync(gatewayHome, { recursive: true })
  // Run the bridge from the state directory, not from the plugin bundle:
  // bridge.mjs writes endpoint.json next to itself (its "package dir"), and
  // the installed bundle may be read-only. Copying it here keeps the bundle
  // clean and makes the running service self-contained.
  const bridgePath = ensureBridgeScript(gatewayHome, scriptPath)
  const childEnv = { ...env, EASYEDA_GATEWAY_HOME: gatewayHome, ELECTRON_RUN_AS_NODE: '1' }
  // The bridge honours these env overrides; the plugin's own config (gatewayHome
  // + portRange) is the single source of truth, so do not let an unrelated
  // inherited value redirect the DSH gateway.
  delete childEnv.EASYEDA_GATEWAY_PORT
  delete childEnv.EASYEDA_GATEWAY_HOST
  delete childEnv.EASYEDA_GATEWAY_TOKEN
  delete childEnv.EASYEDA_GATEWAY_URL
  let child
  try {
    child = spawn(nodePath, [bridgePath], {
      cwd: gatewayHome,
      env: childEnv,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    })
  } catch (error) {
    throw new GatewayUnavailableError(`could not start the bundled bridge: ${describeError(error)}`, { cause: error })
  }
  let spawnError = null
  child.on('error', (error) => {
    spawnError = error
  })
  child.unref()
  return {
    pid: child.pid ?? null,
    child,
    get spawnError() {
      return spawnError
    },
  }
}

/**
 * Poll discovery until a gateway answers or the deadline passes.
 */
export async function waitForGateway({ gatewayHome, portRange, timeoutMs = 15000, pollMs = 250, signal } = {}) {
  const deadline = Date.now() + timeoutMs
  while (true) {
    const found = await discoverGateway({ gatewayHome, portRange, timeoutMs: 1000, signal })
    if (found) return found
    if (signal?.aborted) return null
    const remaining = deadline - Date.now()
    if (remaining <= 0) return null
    await sleep(Math.min(pollMs, remaining))
  }
}

/**
 * Full ensure flow: discover an existing gateway; if none and autoStart is
 * allowed, spawn the vendored bridge and wait for /v1/health.
 *
 * @returns {Promise<{gateway:object, mode:'attached'|'spawned', pid?:number}>}
 */
export async function ensureGateway({ gatewayHome, portRange, autoStart = true, timeoutMs = 15000, probeTimeoutMs = 1500, signal, logger } = {}) {
  const existing = await discoverGateway({ gatewayHome, portRange, timeoutMs: probeTimeoutMs, signal })
  if (existing) return { gateway: existing, mode: 'attached' }

  if (!autoStart) {
    throw new GatewayUnavailableError(
      `no easyeda-gateway responded on 127.0.0.1 ports ${portRange[0]}-${portRange[1]} and autoStart is disabled`,
    )
  }

  logger?.info?.(`[eda-gateway] starting bundled gateway bridge (state: ${gatewayHome})`)
  const spawned = spawnBridge({ gatewayHome })
  if (spawned.pid === null) {
    // The 'error' event is asynchronous; give the event loop one tick to deliver it.
    await sleep(50)
    throw new GatewayUnavailableError(
      `could not start the bundled bridge: ${describeError(spawned.spawnError) || 'no pid was reported'}`,
    )
  }
  const found = await waitForGateway({ gatewayHome, portRange, timeoutMs, signal })
  if (!found) {
    throw new GatewayUnavailableError(
      `the bundled gateway bridge (pid ${spawned.pid}) did not become healthy within ${timeoutMs} ms ` +
        `(tried ports ${portRange[0]}-${portRange[1]}, state dir ${gatewayHome})`,
      { pid: spawned.pid },
    )
  }
  return { gateway: found, mode: 'spawned', pid: spawned.pid }
}

/** Authenticated /v1/status. Returns {ok, data?, error?, code?} without throwing. */
export async function fetchStatus({ port, token, timeoutMs = 1500 } = {}) {
  if (!token) return { ok: false, status: 0, code: 'EDA_GATEWAY_NO_TOKEN', error: 'tokens.json has no agent token' }
  const response = await fetchJson(`http://${BRIDGE_HOST}:${port}/v1/status`, { token, timeoutMs })
  if (response.ok && response.body?.ok === true) return { ok: true, data: response.body.data }
  if (response.status === 401) {
    return { ok: false, status: 401, code: 'EDA_GATEWAY_UNAUTHORIZED', error: 'the gateway rejected the stored agent token' }
  }
  return {
    ok: false,
    status: response.status,
    code: 'EDA_GATEWAY_STATUS_FAILED',
    error: response.error || `unexpected status response (HTTP ${response.status})`,
  }
}

export { sleep }
