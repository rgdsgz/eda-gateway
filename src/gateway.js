/**
 * Local Run API Gateway ("easyeda-gateway") connectivity.
 *
 * Everything here is plain Node.js (global fetch, node:child_process) so the
 * plugin needs no runtime dependencies beyond the DSH host itself.
 */
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { applyBridgePatch } from './bridge-patch.js'

export const GATEWAY_SERVICE = 'easyeda-gateway'
export const BRIDGE_HOST = '127.0.0.1'
export const BRIDGE_SCRIPT = fileURLToPath(new URL('../assets/bridge.mjs', import.meta.url))
export const BRIDGE_RUNTIME_SCRIPT = fileURLToPath(new URL('./bridge-runtime.js', import.meta.url))

export class GatewayUnavailableError extends Error {
  constructor(message, details = {}) {
    super(message)
    this.name = 'GatewayUnavailableError'
    this.code = 'EDA_GATEWAY_UNAVAILABLE'
    Object.assign(this, details)
  }
}

export class GatewayControlError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'GatewayControlError'
    this.code = code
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

function canonicalPath(value) {
  return String(value ?? '').replace(/\\/g, '/').replace(/\/+/g, '/').toLowerCase()
}

function processIsAlive(pid, killImpl) {
  try {
    killImpl(pid, 0)
    return true
  } catch (error) {
    // EPERM means the process exists but belongs to another user/elevation.
    return error?.code === 'EPERM'
  }
}

/**
 * Timeout for one process command-line query. Windows has to cold-start
 * Windows PowerShell and its CIM/WMI stack; on a busy machine that regularly
 * takes more than the old 5 s budget, so a single slow query is retried.
 */
export const PROCESS_COMMAND_TIMEOUT_MS = 15000
/** Attempts per command-line query before reporting it unavailable. */
export const PROCESS_COMMAND_ATTEMPTS = 2

function runCommandQuery(spawnSyncImpl, command, args, timeoutMs) {
  let result
  try {
    result = spawnSyncImpl(command, args, { encoding: 'utf8', windowsHide: true, timeout: timeoutMs, maxBuffer: 64 * 1024 })
  } catch {
    return { ok: false, commandLine: null }
  }
  // A timeout, spawn error or non-zero exit is an infrastructure failure, not
  // an answer: the caller may retry. A clean exit with empty output means the
  // query really produced nothing (e.g. the process is gone), so do not retry.
  if (!result || result.error || result.status !== 0 || typeof result.stdout !== 'string') {
    return { ok: false, commandLine: null }
  }
  return { ok: true, commandLine: result.stdout.replace(/^\uFEFF/, '').trim() || null }
}

/**
 * Read a process command line without pulling in any dependency. Windows uses
 * the built-in CIM cmdlet through Windows PowerShell; POSIX reads /proc (Linux)
 * or falls back to ps. Returns null when the command line is unavailable.
 *
 * A failed query (timeout, spawn error, non-zero exit) is retried up to
 * `attempts` times, each with a fresh `timeoutMs` budget. Set `attempts: 1` to
 * get the old single-shot behaviour.
 */
export function readProcessCommandLine(
  pid,
  {
    platform = process.platform,
    spawnSyncImpl = spawnSync,
    timeoutMs = PROCESS_COMMAND_TIMEOUT_MS,
    attempts = PROCESS_COMMAND_ATTEMPTS,
  } = {},
) {
  try {
    if (platform === 'linux') {
      try {
        return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim() || null
      } catch {
        return null
      }
    }
    const win32 = platform === 'win32'
    const script =
      `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue; ` +
      'if ($p) { [Console]::Out.Write([string]$p.CommandLine) }'
    const command = win32 ? 'powershell.exe' : 'ps'
    const args = win32
      ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script]
      : ['-p', String(pid), '-o', 'command=']
    const perAttemptTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : PROCESS_COMMAND_TIMEOUT_MS
    const maxAttempts = Number.isInteger(attempts) && attempts > 0 ? attempts : 1
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const { ok, commandLine } = runCommandQuery(spawnSyncImpl, command, args, perAttemptTimeout)
      if (ok) return commandLine
    }
    return null
  } catch {
    return null
  }
}

/**
 * Verify that a PID is alive AND is running the bridge script from this
 * gatewayHome. The command-line check protects against PID reuse: the plugin
 * must never terminate an unrelated Node, Electron or DSH process.
 */
export function inspectBridgeProcess(
  pid,
  {
    gatewayHome,
    platform = process.platform,
    spawnSyncImpl = spawnSync,
    killImpl = (target, signal) => process.kill(target, signal),
    readCommandLineImpl,
    commandTimeoutMs = PROCESS_COMMAND_TIMEOUT_MS,
    commandAttempts = PROCESS_COMMAND_ATTEMPTS,
  } = {},
) {
  if (!Number.isInteger(pid) || pid <= 0) return { alive: false, verified: false, reason: 'invalid pid' }
  if (!processIsAlive(pid, killImpl)) return { alive: false, verified: false, reason: 'process is not running' }
  const commandLine = readCommandLineImpl
    ? readCommandLineImpl(pid)
    : readProcessCommandLine(pid, { platform, spawnSyncImpl, timeoutMs: commandTimeoutMs, attempts: commandAttempts })
  if (!commandLine) return { alive: true, verified: false, reason: 'command line is unavailable' }
  const expected = canonicalPath(path.resolve(gatewayHome, 'bridge.mjs'))
  if (!canonicalPath(commandLine).includes(expected)) {
    return { alive: true, verified: false, reason: 'the command line does not reference the managed bridge script', commandLine }
  }
  return { alive: true, verified: true, reason: null, commandLine }
}

function cleanupGatewayFiles(gatewayHome, pid) {
  const removed = []
  const endpointPath = path.join(gatewayHome, 'endpoint.json')
  const endpoint = readJsonFile(endpointPath)
  if (endpoint && endpoint.service === GATEWAY_SERVICE && Number(endpoint.pid) === pid) {
    try {
      fs.unlinkSync(endpointPath)
      removed.push('endpoint.json')
    } catch {}
  }
  const lockPath = path.join(gatewayHome, 'bridge.lock')
  try {
    if (fs.readFileSync(lockPath, 'utf8').trim() === String(pid)) {
      fs.unlinkSync(lockPath)
      removed.push('bridge.lock')
    }
  } catch {}
  return removed
}

/**
 * Stop only the local easyeda-gateway that owns this gatewayHome's endpoint.
 *
 * 1. Resolve the PID from endpoint.json (optionally cross-checking the port).
 * 2. Refuse to signal a PID unless its command line references
 *    <gatewayHome>/bridge.mjs (PID-reuse safety).
 * 3. Signal termination, wait for the process to exit and the port to stop
 *    answering /v1/health, then remove this process's endpoint/lock files.
 *
 * tokens.json, config.json and logs are intentionally preserved.
 */
export async function stopGateway({
  gatewayHome,
  port = null,
  pidHint = null,
  timeoutMs = 5000,
  pollMs = 100,
  platform = process.platform,
  spawnSyncImpl = spawnSync,
  inspectImpl = inspectBridgeProcess,
  killImpl = (target, signal) => process.kill(target, signal),
  probeImpl = probePort,
  sleepImpl = sleep,
  commandTimeoutMs = PROCESS_COMMAND_TIMEOUT_MS,
  commandAttempts = PROCESS_COMMAND_ATTEMPTS,
} = {}) {
  if (!gatewayHome || typeof gatewayHome !== 'string') {
    throw new GatewayControlError('EDA_GATEWAY_NOT_MANAGED', 'gatewayHome is required to stop the local gateway')
  }
  const endpoint = readEndpoint(gatewayHome)
  const endpointPid = Number.isInteger(endpoint?.pid) && endpoint.pid > 0 ? endpoint.pid : null
  const endpointPort = Number.isInteger(endpoint?.port) ? endpoint.port : null
  const endpointMatches = Boolean(
    endpoint &&
      endpoint.service === GATEWAY_SERVICE &&
      endpointPid &&
      endpointPort &&
      (port === null || port === undefined || endpoint.port === port),
  )
  const pid = endpointMatches ? endpointPid : Number.isInteger(pidHint) && pidHint > 0 ? pidHint : null
  const targetPort = endpointMatches ? endpointPort : Number.isInteger(port) ? port : null
  if (pid === null) {
    throw new GatewayControlError(
      'EDA_GATEWAY_NOT_MANAGED',
      `no managed ${GATEWAY_SERVICE} endpoint was found in ${gatewayHome}; refusing to stop an unknown process`,
    )
  }

  const inspected = inspectImpl(pid, {
    gatewayHome,
    platform,
    spawnSyncImpl,
    commandTimeoutMs,
    commandAttempts,
  })
  if (!inspected?.alive) {
    const cleaned = cleanupGatewayFiles(gatewayHome, pid)
    return { pid, port: targetPort, stopped: true, alreadyStopped: true, cleaned }
  }
  if (!inspected.verified) {
    throw new GatewayControlError(
      'EDA_GATEWAY_STOP_UNVERIFIED',
      `refusing to stop PID ${pid}: it could not be verified as the gateway started from ` +
        `${path.join(gatewayHome, 'bridge.mjs')}${inspected?.reason ? ` (${inspected.reason})` : ''}`,
      { pid },
    )
  }

  const deadline = Date.now() + Math.max(100, timeoutMs)
  try {
    killImpl(pid, 'SIGTERM')
  } catch (error) {
    if (error?.code !== 'ESRCH') {
      throw new GatewayControlError('EDA_GATEWAY_STOP_FAILED', `could not stop gateway PID ${pid}: ${describeError(error)}`, {
        pid,
        cause: error,
      })
    }
  }
  while (processIsAlive(pid, killImpl)) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      throw new GatewayControlError('EDA_GATEWAY_STOP_TIMEOUT', `gateway PID ${pid} did not exit within ${timeoutMs} ms`, { pid })
    }
    await sleepImpl(Math.max(10, Math.min(pollMs, remaining)))
  }

  const cleaned = cleanupGatewayFiles(gatewayHome, pid)
  if (targetPort) {
    let released = false
    const releaseDeadline = Date.now() + Math.max(500, Math.min(timeoutMs, 2000))
    while (true) {
      const remaining = Math.max(50, Math.min(400, releaseDeadline - Date.now()))
      const found = await probeImpl(targetPort, remaining)
      if (!found) {
        released = true
        break
      }
      if (Date.now() >= releaseDeadline) break
      await sleepImpl(Math.max(10, Math.min(pollMs, Math.max(0, releaseDeadline - Date.now()))))
    }
    if (!released) {
      throw new GatewayControlError(
        'EDA_GATEWAY_STOP_PORT_BUSY',
        `gateway PID ${pid} exited, but 127.0.0.1:${targetPort} still answers /v1/health`,
        { pid, port: targetPort, gatewayGone: true },
      )
    }
  }
  return { pid, port: targetPort, stopped: true, alreadyStopped: false, cleaned }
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
export function ensureBridgeScript(gatewayHome, scriptPath = BRIDGE_SCRIPT, runtimeScriptPath = BRIDGE_RUNTIME_SCRIPT) {
  const target = path.join(gatewayHome, 'bridge.mjs')
  const source = Buffer.from(applyBridgePatch(fs.readFileSync(scriptPath, 'utf8')))
  const writeIfChanged = (file, bytes) => {
    let same = false
    try {
      same = fs.readFileSync(file).equals(bytes)
    } catch {}
    if (!same) fs.writeFileSync(file, bytes)
  }
  // The vendored upstream bridge stays pristine. Only the deployed copy in
  // the state directory gets the host compatibility bootstrap + runtime.
  writeIfChanged(target, source)
  writeIfChanged(path.join(gatewayHome, 'bridge-runtime.mjs'), fs.readFileSync(runtimeScriptPath))
  return target
}

export function spawnBridge({ gatewayHome, scriptPath = BRIDGE_SCRIPT, env = process.env, nodePath = process.execPath, spawnImpl = spawn } = {}) {
  fs.mkdirSync(gatewayHome, { recursive: true })
  // Run the bridge from the state directory, not from the plugin bundle:
  // bridge.mjs writes endpoint.json next to itself (its "package dir"), and
  // the installed bundle may be read-only. Copying it here keeps the bundle
  // clean and makes the running service self-contained.
  const bridgePath = ensureBridgeScript(gatewayHome, scriptPath)
  // The plugin starts the bridge in the background, where there is no service
  // window visible to the user: overwriting the clipboard with the pairing code
  // is surprising. The code stays available through /v1/health and the status
  // tool. Respect an explicit EASYEDA_GATEWAY_NO_CLIPBOARD=0 from the caller.
  const childEnv = {
    ...env,
    EASYEDA_GATEWAY_HOME: gatewayHome,
    ELECTRON_RUN_AS_NODE: '1',
    EASYEDA_GATEWAY_NO_CLIPBOARD: env.EASYEDA_GATEWAY_NO_CLIPBOARD ?? '1',
  }
  // The bridge honours these env overrides; the plugin's own config (gatewayHome
  // + portRange) is the single source of truth, so do not let an unrelated
  // inherited value redirect the DSH gateway.
  delete childEnv.EASYEDA_GATEWAY_PORT
  delete childEnv.EASYEDA_GATEWAY_HOST
  delete childEnv.EASYEDA_GATEWAY_TOKEN
  delete childEnv.EASYEDA_GATEWAY_URL
  let child
  try {
    child = spawnImpl(nodePath, [bridgePath], {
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
 * explicitly allowed, spawn the vendored bridge and wait for /v1/health.
 * With the default (on-demand) policy a missing gateway rejects with
 * `autoStartDisabled: true` so callers can show a waiting state instead of an
 * error; an existing gateway is attached to regardless of autoStart.
 *
 * @returns {Promise<{gateway:object, mode:'attached'|'spawned', pid?:number}>}
 */
export async function ensureGateway({ gatewayHome, portRange, autoStart = false, timeoutMs = 15000, probeTimeoutMs = 1500, signal, logger } = {}) {
  const existing = await discoverGateway({ gatewayHome, portRange, timeoutMs: probeTimeoutMs, signal })
  if (existing) return { gateway: existing, mode: 'attached' }

  if (!autoStart) {
    throw new GatewayUnavailableError(
      `no easyeda-gateway responded on 127.0.0.1 ports ${portRange[0]}-${portRange[1]} and autoStart is disabled`,
      { autoStartDisabled: true },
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
