/**
 * Host HTTP endpoints that back the in-DSH developer tools panel.
 *
 * Mounted on the DSH web server as a prefix route, protected by DSH's own
 * request authentication (auth: 'required'). The browser only talks to these
 * same-origin endpoints; the gateway agent token stays inside the host.
 */

export const DEVTOOLS_ROUTE_PREFIX = '/api/eda-gateway/devtools'

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload)
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-content-type-options', 'nosniff')
  res.end(body)
}

function errorText(error) {
  return error instanceof Error ? error.message : String(error ?? 'unknown error')
}

function clampInt(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(min, Math.min(max, Math.trunc(number)))
}

/**
 * @param {{
 *   getTelemetry: (options?: {activityLimit?: number, logLines?: number}) => Promise<object>,
 *   retry: () => Promise<unknown>,
 *   startGateway: () => Promise<unknown>,
 *   stop: () => Promise<unknown>
 * }} deps
 */
export function createDevtoolsHandler({ getTelemetry, retry, startGateway, stop }) {
  return async function devtoolsHandler(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const sub = url.pathname.startsWith(DEVTOOLS_ROUTE_PREFIX)
        ? url.pathname.slice(DEVTOOLS_ROUTE_PREFIX.length) || '/'
        : url.pathname
      const method = req.method || 'GET'

      if (method === 'GET' && (sub === '/' || sub === '/snapshot')) {
        const snapshot = await getTelemetry({
          activityLimit: clampInt(url.searchParams.get('activity'), 50, 1, 200),
          logLines: clampInt(url.searchParams.get('logs'), 120, 1, 200),
        })
        sendJson(res, 200, { ok: true, snapshot })
        return
      }

      if (method === 'POST' && (sub === '/retry' || sub === '/start' || sub === '/stop')) {
        if (sub === '/retry') await retry()
        else if (sub === '/start') await startGateway()
        else await stop()
        const snapshot = await getTelemetry({ activityLimit: 50, logLines: 120 })
        sendJson(res, 200, { ok: true, snapshot })
        return
      }

      if (sub !== '/' && sub !== '/snapshot' && sub !== '/retry' && sub !== '/start' && sub !== '/stop') {
        sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: `unknown developer tools endpoint: ${sub}` } })
        return
      }
      sendJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: `${method} is not supported on ${sub}` } })
    } catch (error) {
      if (!res.headersSent) {
        sendJson(res, 500, { ok: false, error: { code: 'DEVTOOLS_FAILED', message: errorText(error) } })
      } else if (!res.writableEnded) {
        res.end()
      }
    }
  }
}
