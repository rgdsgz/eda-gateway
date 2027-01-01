/**
 * Browser half of dsh-eda-gateway: the in-DSH "EDA Gateway 开发者工具".
 *
 * - A compact status pill in the session header opens the panel.
 * - The panel lives in shell.overlay (frame-wide floating layer) and polls
 *   the same-origin host API every 2 seconds while open (15 s while closed,
 *   just to keep the header dot fresh).
 * - No secrets reach the browser: the host route talks to the gateway.
 */
window.__ModuleLoader__.load({
  id: 'dsh-eda-gateway',
  factory(require) {
    const React = require('react')
    const { useState, useEffect, useCallback, useRef } = React
    const h = React.createElement

    const API_BASE = '/api/eda-gateway/devtools'
    const API_SNAPSHOT = `${API_BASE}/snapshot?activity=80&logs=160`
    const API_RETRY = `${API_BASE}/retry`
    const API_START = `${API_BASE}/start`
    const API_STOP = `${API_BASE}/stop`

    /* ----------------------------- shared store ----------------------------- */
    const store = {
      open: false,
      snapshot: null,
      transportError: null,
      receivedAt: 0,
      listeners: new Set(),
      emit() {
        for (const listener of this.listeners) listener()
      },
    }
    function update(patch) {
      Object.assign(store, patch)
      store.emit()
    }
    function useStore() {
      const [, force] = useState(0)
      useEffect(() => {
        const listener = () => force((value) => value + 1)
        store.listeners.add(listener)
        return () => store.listeners.delete(listener)
      }, [])
      return store
    }

    /* ------------------------------- helpers -------------------------------- */
    const ICONS = {
      refresh: ['M21 12a9 9 0 1 1-2.64-6.36', 'M21 3v6h-6'],
      close: ['M6 6l12 12', 'M18 6L6 18'],
      activity: ['M3 12h4l3-8 4 16 3-8h4'],
      server: ['M4 5h16v5H4z', 'M4 14h16v5H4z', 'M7.5 7.5h.01', 'M7.5 16.5h.01'],
      terminal: ['M4 17l6-5-6-5', 'M12 19h8'],
      play: ['M8 5l11 7-11 7z'],
      stop: ['M6 6h12v12H6z'],
    }
    function Icon({ name, size = 16 }) {
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': true,
          style: { display: 'block', flex: 'none' },
        },
        ...ICONS[name].map((d, index) => h('path', { key: index, d })),
      )
    }

    function statusMeta(snapshot, transportError) {
      if (transportError) {
        return { color: '#f87171', glow: 'rgba(248,113,113,.16)', label: '数据源离线', pulse: false }
      }
      if (!snapshot) {
        return { color: '#8b8b9e', glow: 'rgba(139,139,158,.16)', label: '连接中', pulse: true }
      }
      const connected = snapshot.eda?.connected === true
      if (snapshot.phase === 'ready') {
        return connected
          ? { color: '#34d399', glow: 'rgba(52,211,153,.16)', label: '就绪', pulse: true }
          : { color: '#fbbf24', glow: 'rgba(251,191,36,.16)', label: '等待 EDA', pulse: false }
      }
      if (snapshot.phase === 'starting' || snapshot.phase === 'connecting' || snapshot.phase === 'stopping') {
        return {
          color: '#60a5fa',
          glow: 'rgba(96,165,250,.16)',
          label: snapshot.phase === 'stopping' ? '正在终止' : '连接中',
          pulse: true,
        }
      }
      if (snapshot.phase === 'stopped') {
        return { color: '#a1a1b8', glow: 'rgba(161,161,184,.16)', label: '已终止', pulse: false }
      }
      if (snapshot.phase === 'failed') {
        return { color: '#f87171', glow: 'rgba(248,113,113,.16)', label: '连接失败', pulse: false }
      }
      return { color: '#fbbf24', glow: 'rgba(251,191,36,.16)', label: '等待启动', pulse: false }
    }

    function fmtUptime(seconds) {
      const total = Number(seconds)
      if (!Number.isFinite(total) || total < 0) return '—'
      const s = Math.trunc(total)
      if (s < 60) return `${s}s`
      if (s < 3600) return `${Math.floor(s / 60)}m ${s % 60}s`
      if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`
      return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`
    }
    function fmtDuration(ms) {
      const value = Number(ms)
      if (ms == null || !Number.isFinite(value)) return '—'
      if (value < 1000) return `${Math.round(value)} ms`
      if (value < 60000) return `${(value / 1000).toFixed(2)} s`
      return `${Math.floor(value / 60000)}m ${Math.round((value % 60000) / 1000)}s`
    }
    function fmtTime(ts) {
      if (!ts) return '—'
      const date = new Date(ts)
      if (Number.isNaN(date.getTime())) return '—'
      return date.toLocaleTimeString('zh-CN', { hour12: false })
    }
    function shortId(id, max = 22) {
      const text = String(id ?? '')
      if (text.length <= max) return text
      return `${text.slice(0, max - 1)}…`
    }
    function deriveWindows(snapshot) {
      // A status window is only an EDA window when it can receive tasks. The
      // upstream /v1/status list also contains operator transports (for example
      // the extension's own status panel) with consumer:false; those must never
      // be shown or counted as EDA windows.
      const windows = Array.isArray(snapshot?.eda?.windows) ? snapshot.eda.windows.filter((w) => w && w.consumer === true) : []
      if (windows.length > 0) return windows
      const client = snapshot?.eda?.client
      if (client && client.online === true) {
        return [
          {
            clientId: client.clientId,
            online: true,
            consumer: true,
            busy: false,
            edaVersion: client.eda?.version ?? null,
            project: client.project ?? null,
            document: client.document ?? null,
            page: client.page ?? null,
            lastSeen: client.lastSeen ?? 0,
          },
        ]
      }
      return []
    }
    function mcpText(snapshot) {
      const mcp = snapshot?.mcp
      if (!mcp) return '未注册'
      const state = mcp.status?.state
      const suffix = state || (mcp.configured ? '已注册' : '尚未注册')
      return `${mcp.name} · ${suffix}`
    }
    const TASK_LABELS = {
      queued: '排队中',
      dispatched: '已派发',
      claimed: '已认领',
      running: '执行中',
      done: '完成',
      ok: '完成',
      error: '失败',
      failed: '失败',
      timeout: '超时',
      rejected: '已拒绝',
      expired: '已过期',
      unknown: '状态未知',
      cancelled: '已取消',
    }
    function taskColor(state) {
      if (['done', 'ok'].includes(state)) return { color: '#6ee7b7', chip: 'edagw-chip-green', pulse: false }
      if (['running', 'claimed'].includes(state)) return { color: '#93c5fd', chip: 'edagw-chip-blue', pulse: true }
      if (['queued', 'dispatched'].includes(state)) return { color: '#fcd34d', chip: 'edagw-chip-amber', pulse: false }
      if (['error', 'failed', 'timeout', 'rejected', 'expired', 'unknown', 'cancelled'].includes(state))
        return { color: '#fca5a5', chip: 'edagw-chip-red', pulse: false }
      return { color: '#a1a1b8', chip: 'edagw-chip-gray', pulse: false }
    }
    function logLevel(line) {
      const match = /^\S+\s+\[(warn|warning|error|debug|info)\]/i.exec(String(line))
      if (!match) return ''
      const level = match[1].toLowerCase()
      return level === 'warning' ? 'warn' : level
    }

    /* -------------------------- floating panel geometry ---------------------- */
    // The panel is a true floating window clamped to the DSH viewport: it can be
    // dragged by its header, resized from every edge/corner, and always shrinks
    // back inside the viewport when the DSH window gets smaller.
    const PANEL_STORAGE_KEY = 'dsh-eda-gateway.devtools-panel.rect.v1'
    const PANEL_MARGIN = 8
    const PANEL_TOP_MARGIN = 48
    const PANEL_DEFAULT_WIDTH = 600
    const PANEL_DEFAULT_HEIGHT = 720
    const PANEL_DEFAULT_TOP = 76
    const PANEL_DEFAULT_RIGHT = 16
    const PANEL_MIN_WIDTH = 420
    const PANEL_MIN_HEIGHT = 320
    const PANEL_COMPACT_WIDTH = 580
    const RESIZE_HANDLES = [
      ['n', '调整窗口大小：上边缘'],
      ['s', '调整窗口大小：下边缘'],
      ['e', '调整窗口大小：右边缘'],
      ['w', '调整窗口大小：左边缘'],
      ['ne', '调整窗口大小：右上角'],
      ['nw', '调整窗口大小：左上角'],
      ['se', '调整窗口大小：右下角'],
      ['sw', '调整窗口大小：左下角'],
    ]
    function clampNumber(value, min, max) {
      return Math.min(Math.max(value, min), max)
    }
    function safeViewport(viewport) {
      const width = Number(viewport?.width)
      const height = Number(viewport?.height)
      return {
        width: Number.isFinite(width) && width > 0 ? Math.floor(width) : 0,
        height: Number.isFinite(height) && height > 0 ? Math.floor(height) : 0,
      }
    }
    function parseStoredRect(raw) {
      if (raw == null || raw === '') return null
      try {
        const value = typeof raw === 'string' ? JSON.parse(raw) : raw
        if (!value || typeof value !== 'object') return null
        const rect = { x: value.x, y: value.y, width: value.width, height: value.height }
        for (const key of ['x', 'y', 'width', 'height']) {
          if (typeof rect[key] !== 'number' || !Number.isFinite(rect[key])) return null
        }
        if (rect.width <= 0 || rect.height <= 0) return null
        return rect
      } catch {
        return null
      }
    }
    function clampRect(rect, viewport) {
      const view = safeViewport(viewport)
      const availableWidth = Math.max(0, view.width - PANEL_MARGIN * 2)
      const availableHeight = Math.max(0, view.height - PANEL_TOP_MARGIN - PANEL_MARGIN)
      const minWidth = Math.min(PANEL_MIN_WIDTH, availableWidth)
      const minHeight = Math.min(PANEL_MIN_HEIGHT, availableHeight)
      const input =
        rect &&
        ['x', 'y', 'width', 'height'].every((key) => typeof rect[key] === 'number' && Number.isFinite(rect[key]))
          ? rect
          : null
      const desiredWidth = input ? input.width : Math.min(PANEL_DEFAULT_WIDTH, availableWidth)
      const desiredHeight = input ? input.height : Math.min(PANEL_DEFAULT_HEIGHT, availableHeight)
      const width = Math.round(clampNumber(desiredWidth, minWidth, availableWidth))
      const height = Math.round(clampNumber(desiredHeight, minHeight, availableHeight))
      const maxX = Math.max(PANEL_MARGIN, view.width - PANEL_MARGIN - width)
      const maxY = Math.max(PANEL_TOP_MARGIN, view.height - PANEL_MARGIN - height)
      const desiredX = input ? input.x : view.width - width - PANEL_DEFAULT_RIGHT
      const desiredY = input ? input.y : PANEL_DEFAULT_TOP
      return {
        x: Math.round(clampNumber(desiredX, Math.min(PANEL_MARGIN, maxX), maxX)),
        y: Math.round(clampNumber(desiredY, Math.min(PANEL_TOP_MARGIN, maxY), maxY)),
        width,
        height,
      }
    }
    function defaultRect(viewport) {
      return clampRect(null, viewport)
    }
    function moveRect(rect, dx, dy, viewport) {
      const base = clampRect(rect, viewport)
      return clampRect({ ...base, x: base.x + dx, y: base.y + dy }, viewport)
    }
    function resizeRect(rect, direction, dx, dy, viewport) {
      const base = clampRect(rect, viewport)
      const dir = String(direction || '').toLowerCase()
      if (!['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].includes(dir)) return base
      const view = safeViewport(viewport)
      const availableWidth = Math.max(0, view.width - PANEL_MARGIN * 2)
      const availableHeight = Math.max(0, view.height - PANEL_TOP_MARGIN - PANEL_MARGIN)
      const minWidth = Math.min(PANEL_MIN_WIDTH, availableWidth)
      const minHeight = Math.min(PANEL_MIN_HEIGHT, availableHeight)
      const maxRight = Math.max(PANEL_MARGIN, view.width - PANEL_MARGIN)
      const maxBottom = Math.max(PANEL_TOP_MARGIN, view.height - PANEL_MARGIN)
      let left = base.x
      let top = base.y
      let right = base.x + base.width
      let bottom = base.y + base.height
      if (dir.includes('e')) right = clampNumber(right + dx, left + minWidth, maxRight)
      if (dir.includes('w')) left = clampNumber(left + dx, PANEL_MARGIN, right - minWidth)
      if (dir.includes('s')) bottom = clampNumber(bottom + dy, top + minHeight, maxBottom)
      if (dir.includes('n')) top = clampNumber(top + dy, PANEL_TOP_MARGIN, bottom - minHeight)
      return { x: Math.round(left), y: Math.round(top), width: Math.round(right - left), height: Math.round(bottom - top) }
    }
    function rectsEqual(a, b) {
      return Boolean(a && b) && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
    }
    function readViewport() {
      return { width: window.innerWidth, height: window.innerHeight }
    }
    function readStoredPanelRect() {
      try {
        return parseStoredRect(window.localStorage.getItem(PANEL_STORAGE_KEY))
      } catch {
        return null
      }
    }
    function storePanelRect(rect) {
      try {
        window.localStorage.setItem(PANEL_STORAGE_KEY, JSON.stringify(rect))
      } catch {
        // localStorage may be unavailable in hardened webviews; layout still works in memory.
      }
    }

    /* ------------------------------- styles --------------------------------- */
    const CSS = `
.edagw-panel,.edagw-panel *{box-sizing:border-box}
.edagw-panel{position:fixed;display:flex;flex-direction:column;overflow:hidden;border-radius:18px;border:1px solid rgba(255,255,255,.11);background:linear-gradient(180deg,#1b1b27 0%,#14141c 100%);color:#e9e9f4;box-shadow:0 28px 80px rgba(0,0,0,.6),0 0 0 1px rgba(0,0,0,.35);z-index:2147483000;font-family:ui-sans-serif,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;font-size:13px;line-height:1.4;animation:edagw-in .18s ease-out}
.edagw-head{flex:none;display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 14px 14px 18px;border-bottom:1px solid rgba(255,255,255,.08);background:linear-gradient(120deg,rgba(124,92,255,.28),rgba(56,189,248,.08) 58%,rgba(0,0,0,0) 100%);cursor:grab;user-select:none;-webkit-user-select:none;touch-action:none}
.edagw-panel.edagw-dragging .edagw-head{cursor:grabbing}
.edagw-panel.edagw-dragging,.edagw-panel.edagw-resizing{user-select:none;-webkit-user-select:none}
.edagw-grip{flex:none;align-self:stretch;width:8px;border-radius:4px;opacity:.48;background-image:radial-gradient(circle,rgba(255,255,255,.62) 1px,transparent 1.35px);background-size:4px 5px;background-position:center;transition:opacity .15s}
.edagw-head:hover .edagw-grip{opacity:.9}
.edagw-brand{display:flex;align-items:center;gap:11px;min-width:0}
.edagw-logo{width:36px;height:36px;flex:none;display:flex;align-items:center;justify-content:center;border-radius:11px;background:linear-gradient(135deg,#8b5cf6,#38bdf8);color:#fff;font-size:11px;font-weight:800;letter-spacing:.03em;box-shadow:0 4px 14px rgba(124,92,255,.38)}
.edagw-title{font-size:14.5px;font-weight:650;letter-spacing:.01em;color:#f4f4fb;line-height:1.25;white-space:nowrap}
.edagw-subtitle{font-size:11px;color:#a3a3bd;margin-top:2px;white-space:nowrap}
.edagw-head-right{flex:none;display:flex;align-items:center;gap:6px}
.edagw-badge{display:inline-flex;align-items:center;gap:6px;height:24px;padding:0 9px;border-radius:999px;border:1px solid rgba(255,255,255,.12);background:rgba(255,255,255,.04);font-size:11.5px;font-weight:600;white-space:nowrap}
.edagw-dot{display:inline-block;width:7px;height:7px;border-radius:50%;flex:none}
.edagw-pulse{animation:edagw-pulse 1.8s ease-in-out infinite}
.edagw-iconbtn{width:28px;height:28px;flex:none;display:inline-flex;align-items:center;justify-content:center;padding:0;border-radius:8px;border:1px solid transparent;background:transparent;color:#b7b7cf;cursor:pointer;transition:background .15s,color .15s}
.edagw-iconbtn:hover{background:rgba(255,255,255,.1);color:#fff}
.edagw-iconbtn:disabled{opacity:.5;cursor:default}
.edagw-spin svg{animation:edagw-spin .8s linear infinite}
.edagw-body{flex:1;overflow-y:auto;padding:16px 18px 14px;background:radial-gradient(120% 80% at 100% 0%,rgba(124,92,255,.07),transparent 55%);scrollbar-width:thin;scrollbar-color:rgba(255,255,255,.16) transparent}
.edagw-body::-webkit-scrollbar{width:8px}
.edagw-body::-webkit-scrollbar-thumb{background:rgba(255,255,255,.13);border-radius:8px;border:2px solid transparent;background-clip:content-box}
.edagw-metrics{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
.edagw-metric{min-width:0;padding:10px 11px;border-radius:12px;border:1px solid rgba(255,255,255,.07);background:rgba(255,255,255,.045)}
.edagw-metric-label{font-size:10.5px;color:#9898b3;letter-spacing:.04em;white-space:nowrap}
.edagw-metric-value{margin-top:4px;font-size:18px;font-weight:650;line-height:1.2;color:#f5f5fc;white-space:nowrap;font-variant-numeric:tabular-nums}
.edagw-metric-sub{margin-top:3px;font-size:10.5px;color:#7f7f9b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.edagw-gwbar{display:flex;flex-wrap:wrap;align-items:center;gap:5px 9px;margin-top:11px;padding:8px 11px;border-radius:10px;border:1px solid rgba(255,255,255,.055);background:rgba(255,255,255,.03);font-size:11.5px;color:#b0b0c8}
.edagw-gwitem{display:inline-flex;align-items:center;gap:6px;color:#dedeef;white-space:nowrap}
.edagw-mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Cascadia Code",monospace}
.edagw-sep{width:1px;height:11px;background:rgba(255,255,255,.13)}
.edagw-tabs{display:flex;gap:4px;margin-top:14px;border-bottom:1px solid rgba(255,255,255,.08)}
.edagw-tab{position:relative;display:inline-flex;align-items:center;gap:6px;padding:8px 12px 9px;border:0;border-radius:8px 8px 0 0;background:transparent;color:#9c9cb8;font-family:inherit;font-size:12.5px;font-weight:550;cursor:pointer;transition:color .15s,background .15s}
.edagw-tab:hover{color:#e2e2f2;background:rgba(255,255,255,.04)}
.edagw-tab.edagw-active{color:#c7b8ff}
.edagw-tab.edagw-active::after{content:"";position:absolute;left:10px;right:10px;bottom:-1px;height:2px;border-radius:2px;background:linear-gradient(90deg,#8b5cf6,#38bdf8)}
.edagw-tabcount{display:inline-flex;align-items:center;justify-content:center;min-width:16px;height:16px;padding:0 4px;border-radius:8px;background:rgba(255,255,255,.09);color:#b8b8d0;font-size:10px}
.edagw-tab.edagw-active .edagw-tabcount{background:rgba(139,92,246,.25);color:#d7ccff}
.edagw-section{display:flex;align-items:center;justify-content:space-between;margin:15px 0 8px;font-size:11px;font-weight:600;letter-spacing:.05em;color:#8f8fab}
.edagw-section:first-child{margin-top:2px}
.edagw-section-count{font-weight:500;letter-spacing:0;color:#777791}
.edagw-windows{display:flex;flex-direction:column;gap:7px}
.edagw-window{display:flex;align-items:flex-start;gap:10px;padding:10px 12px;border-radius:11px;border:1px solid rgba(255,255,255,.07);background:rgba(255,255,255,.04)}
.edagw-window-dot{margin-top:4px}
.edagw-window-main{flex:1;min-width:0}
.edagw-window-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:12.5px;font-weight:600;color:#ededf8}
.edagw-window-project{max-width:310px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.edagw-window-sub{margin-top:4px;font-size:11px;line-height:1.45;color:#9b9bb7;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.edagw-window-id{margin-top:3px;font-size:10.5px;color:#6f6f8c;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.edagw-chip{display:inline-flex;align-items:center;height:18px;padding:0 6px;border-radius:5px;border:1px solid transparent;font-size:10px;font-weight:600;letter-spacing:.02em;white-space:nowrap}
.edagw-chip-green{color:#6ee7b7;background:rgba(52,211,153,.11);border-color:rgba(52,211,153,.2)}
.edagw-chip-amber{color:#fcd34d;background:rgba(251,191,36,.1);border-color:rgba(251,191,36,.2)}
.edagw-chip-red{color:#fca5a5;background:rgba(248,113,113,.1);border-color:rgba(248,113,113,.2)}
.edagw-chip-blue{color:#93c5fd;background:rgba(96,165,250,.12);border-color:rgba(96,165,250,.22)}
.edagw-chip-gray{color:#a1a1b8;background:rgba(255,255,255,.06);border-color:rgba(255,255,255,.1)}
.edagw-rows{border-radius:11px;border:1px solid rgba(255,255,255,.065);background:rgba(255,255,255,.03);overflow:hidden}
.edagw-row{display:flex;align-items:flex-start;gap:12px;padding:8px 12px;border-bottom:1px solid rgba(255,255,255,.05);font-size:12px;line-height:1.5}
.edagw-row:last-child{border-bottom:0}
.edagw-row-label{flex:none;width:86px;color:#8f8fab}
.edagw-row-value{flex:1;min-width:0;color:#dcdceb;word-break:break-word}
.edagw-row-value.edagw-ok{color:#6ee7b7}
.edagw-row-value.edagw-warn{color:#fcd34d}
.edagw-row-value.edagw-bad{color:#fca5a5}
.edagw-banner{display:flex;align-items:flex-start;gap:8px;margin-bottom:10px;padding:9px 11px;border-radius:10px;font-size:11.5px;line-height:1.55;word-break:break-word}
.edagw-banner-error{color:#fecaca;background:rgba(248,113,113,.09);border:1px solid rgba(248,113,113,.22)}
.edagw-banner-warn{color:#fde68a;background:rgba(251,191,36,.07);border:1px solid rgba(251,191,36,.18)}
.edagw-hints{margin-top:13px;padding:10px 12px;border-radius:11px;background:rgba(251,191,36,.055);border:1px solid rgba(251,191,36,.15)}
.edagw-hints-title{margin-bottom:4px;font-size:11px;font-weight:600;letter-spacing:.03em;color:#fcd34d}
.edagw-hint{position:relative;margin-top:3px;padding-left:11px;font-size:11.5px;line-height:1.55;color:#d6d2bd;word-break:break-word}
.edagw-hint::before{content:"";position:absolute;left:1px;top:7px;width:4px;height:4px;border-radius:50%;background:#eab308}
.edagw-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:7px;margin-top:10px;padding:34px 16px;border-radius:12px;border:1px dashed rgba(255,255,255,.09);background:rgba(255,255,255,.015);text-align:center;color:#7f7f9d;font-size:12px}
.edagw-empty-icon{width:38px;height:38px;margin-bottom:2px;display:flex;align-items:center;justify-content:center;border-radius:11px;background:rgba(255,255,255,.045);color:#7777a0}
.edagw-empty-title{font-size:12.5px;font-weight:600;color:#c3c3da}
.edagw-empty-desc{max-width:300px;font-size:11.5px;line-height:1.5;color:#82829e}
.edagw-actlist{display:flex;flex-direction:column;gap:6px;margin-top:8px}
.edagw-act{padding:9px 11px;border-radius:10px;border:1px solid rgba(255,255,255,.06);background:rgba(255,255,255,.035)}
.edagw-act-top{display:flex;align-items:center;gap:7px;min-width:0}
.edagw-act-name{flex:none;max-width:47%;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px;font-weight:600;color:#e8e8f6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.edagw-act-title{flex:1;min-width:0;font-size:11.5px;color:#a7a7c3;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.edagw-act-meta{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px;margin-top:5px;padding-left:14px;font-size:10.5px;color:#7e7e9c}
.edagw-act-error{margin-top:5px;padding-left:14px;font-size:11px;line-height:1.45;color:#fca5a5;word-break:break-word}
.edagw-logs{margin-top:8px;padding:10px 12px;border-radius:11px;border:1px solid rgba(255,255,255,.07);background:#0c0c12;color:#a8a8bd;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,"Cascadia Code",monospace;font-size:10.8px;line-height:1.65}
.edagw-logline{white-space:pre-wrap;word-break:break-word}
.edagw-logline.edagw-log-warn{color:#fcd34d}
.edagw-logline.edagw-log-error{color:#f87171}
.edagw-logts{color:#62627f}
.edagw-loglv{font-weight:600}
.edagw-foot{flex:none;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:10px 24px 10px 18px;border-top:1px solid rgba(255,255,255,.075);background:rgba(0,0,0,.2)}
.edagw-foot-left{display:flex;align-items:center;gap:7px;min-width:0;font-size:11px;color:#9999b4;white-space:nowrap}
.edagw-foot-time{color:#6f6f8c}
.edagw-foot-right{display:flex;align-items:center;gap:6px;flex:none}
.edagw-btn{display:inline-flex;align-items:center;gap:5px;height:27px;padding:0 10px;border-radius:8px;border:1px solid rgba(255,255,255,.1);background:rgba(255,255,255,.045);color:#d0d0e4;font-family:inherit;font-size:11.5px;font-weight:550;white-space:nowrap;cursor:pointer;transition:background .15s,color .15s}
.edagw-btn:hover{background:rgba(255,255,255,.085);color:#fff}
.edagw-btn:disabled{opacity:.5;cursor:default}
.edagw-btn-primary{border-color:rgba(139,92,246,.36);background:linear-gradient(135deg,rgba(139,92,246,.28),rgba(56,189,248,.16));color:#ece8ff}
.edagw-btn-primary:hover{background:linear-gradient(135deg,rgba(139,92,246,.4),rgba(56,189,248,.24))}
.edagw-btn-start{border-color:rgba(52,211,153,.32);background:rgba(52,211,153,.11);color:#a7f3d0}
.edagw-btn-start:hover{background:rgba(52,211,153,.19);color:#d1fae5}
.edagw-btn-danger{border-color:rgba(248,113,113,.3);background:rgba(248,113,113,.09);color:#fca5a5}
.edagw-btn-danger:hover{background:rgba(248,113,113,.17);color:#fee2e2}
.edagw-btn-confirm{border-color:rgba(248,113,113,.62);background:rgba(248,113,113,.25);color:#fff1f2}
.edagw-btn:disabled:hover{background:rgba(255,255,255,.045);color:#d0d0e4}
.edagw-loading{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;padding:80px 0;color:#8f8fab;font-size:12px}
.edagw-loading-ring{width:22px;height:22px;border-radius:50%;border:2px solid rgba(139,92,246,.25);border-top-color:#8b5cf6;animation:edagw-spin .8s linear infinite}
.edagw-resize{position:absolute;z-index:6;touch-action:none;user-select:none;-webkit-user-select:none}
.edagw-resize:hover{background-color:rgba(139,92,246,.22)}
.edagw-resize-n{top:0;left:14px;right:14px;height:6px;cursor:ns-resize}
.edagw-resize-s{bottom:0;left:14px;right:14px;height:6px;cursor:ns-resize}
.edagw-resize-e{right:0;top:14px;bottom:14px;width:6px;cursor:ew-resize}
.edagw-resize-w{left:0;top:14px;bottom:14px;width:6px;cursor:ew-resize}
.edagw-resize-ne{top:0;right:0;width:14px;height:14px;cursor:nesw-resize}
.edagw-resize-nw{top:0;left:0;width:14px;height:14px;cursor:nwse-resize}
.edagw-resize-sw{bottom:0;left:0;width:14px;height:14px;cursor:nesw-resize}
.edagw-resize-se{right:0;bottom:0;width:24px;height:24px;cursor:nwse-resize;background-image:linear-gradient(135deg,transparent 0 52%,rgba(255,255,255,.34) 52% 56%,transparent 56% 64%,rgba(255,255,255,.24) 64% 68%,transparent 68% 76%,rgba(255,255,255,.16) 76% 80%,transparent 80%)}
.edagw-panel.edagw-compact .edagw-metrics{grid-template-columns:repeat(2,minmax(0,1fr))}
.edagw-panel.edagw-compact .edagw-subtitle{display:none}
.edagw-panel.edagw-compact .edagw-foot{justify-content:flex-end;flex-wrap:wrap;row-gap:6px;padding-left:12px}
.edagw-panel.edagw-compact .edagw-foot-left{display:none}
.edagw-panel.edagw-compact .edagw-foot-right{flex-wrap:wrap;justify-content:flex-end;max-width:100%}
@keyframes edagw-in{from{opacity:0;transform:translateY(6px) scale(.985)}to{opacity:1;transform:none}}
@keyframes edagw-pulse{0%,100%{opacity:1}50%{opacity:.35}}
@keyframes edagw-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.edagw-panel{animation:none}.edagw-pulse{animation:none}.edagw-loading-ring{animation:none}}
`

    /* ------------------------------- UI pieces ------------------------------- */
    function DevtoolsTrigger() {
      const state = useStore()
      const [hover, setHover] = useState(false)
      const info = statusMeta(state.snapshot, state.transportError)
      const active = state.open || hover
      return h(
        'button',
        {
          type: 'button',
          title: 'EDA Gateway 开发者工具 — 点击展开实时监测',
          'aria-label': 'EDA Gateway 开发者工具',
          'aria-expanded': state.open,
          onClick: () => update({ open: !store.open }),
          onMouseEnter: () => setHover(true),
          onMouseLeave: () => setHover(false),
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            height: 28,
            padding: '0 9px',
            borderRadius: 8,
            border: `1px solid ${active ? 'var(--dsw-alias-border-primary, rgba(128,128,150,.4))' : 'transparent'}`,
            background: active ? 'var(--dsw-alias-bg-hover, rgba(128,128,150,.14))' : 'transparent',
            color: 'var(--dsw-alias-text-secondary, currentColor)',
            fontSize: 12,
            fontWeight: 500,
            lineHeight: 1,
            fontFamily: 'inherit',
            cursor: 'pointer',
            transition: 'background .15s, border-color .15s',
            whiteSpace: 'nowrap',
          },
        },
        h('span', {
          className: info.pulse ? 'edagw-dot edagw-pulse' : 'edagw-dot',
          style: { background: info.color, boxShadow: `0 0 0 3px ${info.glow}` },
          'aria-hidden': true,
        }),
        'EDA',
        h('span', { style: { opacity: 0.62, fontWeight: 400 } }, '监测'),
      )
    }

    function Banner({ tone, children }) {
      return h('div', { className: `edagw-banner edagw-banner-${tone}` }, children)
    }
    function Empty({ icon, title, desc }) {
      return h(
        'div',
        { className: 'edagw-empty' },
        h('div', { className: 'edagw-empty-icon' }, h(Icon, { name: icon, size: 19 })),
        h('div', { className: 'edagw-empty-title' }, title),
        h('div', { className: 'edagw-empty-desc' }, desc),
      )
    }
    function InfoRow({ label, value, tone, mono, title }) {
      return h(
        'div',
        { className: 'edagw-row' },
        h('span', { className: 'edagw-row-label' }, label),
        h(
          'span',
          {
            className: `edagw-row-value${tone ? ` edagw-${tone}` : ''}${mono ? ' edagw-mono' : ''}`,
            title: title ?? (typeof value === 'string' ? value : undefined),
          },
          value,
        ),
      )
    }
    function Section({ title, count, children }) {
      return h(
        React.Fragment,
        null,
        h('div', { className: 'edagw-section' }, h('span', null, title), count != null ? h('span', { className: 'edagw-section-count' }, count) : null),
        children,
      )
    }

    function renderOverview(snapshot, connected) {
      const windows = deriveWindows(snapshot)
      const stopped = snapshot.phase === 'stopped'
      const waiting = snapshot.phase === 'idle' && !snapshot.gateway
      const out = []
      out.push(
        h(
          Section,
          { key: 'sec-windows', title: 'EDA 窗口', count: `${windows.length} 个` },
          windows.length === 0
            ? h(Empty, {
                icon: 'server',
                title: stopped ? '网关已终止' : waiting ? '网关未启动' : '尚未连接 EDA 窗口',
                desc: stopped
                  ? '本地网关与端口已释放，MCP 已注销。点击下方「启动网关」可重新拉起，然后继续在 EDA 中工作。'
                  : waiting
                    ? '插件默认按需启动，未发现已运行的本地网关。需要时点击下方「启动网关」，即可启动并连接 EDA。'
                    : '在嘉立创EDA专业版打开 Run API Gateway 面板并开启桥接，窗口会实时出现在这里。',
              })
            : h(
                'div',
                { className: 'edagw-windows' },
                ...windows.map((w, index) =>
                  h(
                    'div',
                    { className: 'edagw-window', key: w.clientId ?? index },
                    h('span', {
                      className: `edagw-dot edagw-window-dot${w.busy || (w.online && w.consumer) ? ' edagw-pulse' : ''}`,
                      style: { background: w.online ? (w.busy ? '#60a5fa' : '#34d399') : '#71717a' },
                    }),
                    h(
                      'div',
                      { className: 'edagw-window-main' },
                      h(
                        'div',
                        { className: 'edagw-window-title' },
                        h('span', { className: 'edagw-window-project' }, w.project?.name || w.project?.friendlyName || '未打开工程'),
                        w.busy
                          ? h('span', { className: 'edagw-chip edagw-chip-blue' }, '执行中')
                          : w.consumer && w.online
                            ? h('span', { className: 'edagw-chip edagw-chip-green' }, '可调度')
                            : w.online
                              ? h('span', { className: 'edagw-chip edagw-chip-green' }, '在线')
                              : h('span', { className: 'edagw-chip edagw-chip-gray' }, '离线'),
                      ),
                      h(
                        'div',
                        { className: 'edagw-window-sub' },
                        [
                          w.edaVersion ? `EDA ${w.edaVersion}` : 'EDA 版本未知',
                          w.page?.name || w.document?.name || '无活动图页',
                          w.runtime || null,
                          w.lastSeen ? `最近心跳 ${fmtTime(w.lastSeen)}` : null,
                        ]
                          .filter(Boolean)
                          .join(' · '),
                      ),
                      h('div', { className: 'edagw-window-id edagw-mono', title: w.clientId || '' }, `clientId  ${w.clientId || '—'}`),
                    ),
                  ),
                ),
              ),
        ),
      )

      const upstream = snapshot.upstream
      const rows = [
        h(InfoRow, { key: 'mcp', label: 'MCP 服务', value: mcpText(snapshot), mono: true }),
        h(InfoRow, {
          key: 'skill',
          label: 'DSH 技能',
          value: snapshot.skill?.registered ? `${snapshot.skill.name || 'easyeda-gateway-dsh'} 已注册` : '未注册',
          tone: snapshot.skill?.registered ? 'ok' : 'warn',
        }),
        h(InfoRow, {
          key: 'token',
          label: 'Agent 令牌',
          value: snapshot.tokenPresent ? '已找到（tokens.json）' : '缺失',
          tone: snapshot.tokenPresent ? 'ok' : 'bad',
        }),
        h(InfoRow, {
          key: 'mode',
          label: '网关进程',
          value:
            stopped
              ? '已终止 · 端口已释放'
              : waiting
                ? '未启动 · 等待按需开启'
              : snapshot.mode === 'spawned'
                ? `插件自启 · PID ${snapshot.pid ?? '?'}`
                : snapshot.mode === 'attached'
                  ? `复用已运行网关${snapshot.pid ? ` · PID ${snapshot.pid}` : ''}`
                  : snapshot.gateway
                    ? '已发现网关'
                    : '未发现',
        }),
        h(InfoRow, {
          key: 'home',
          label: '状态目录',
          value: snapshot.settings?.gatewayHome ?? snapshot.gatewayHome ?? '—',
          mono: true,
        }),
      ]
      if (upstream?.version) {
        rows.push(
          h(InfoRow, {
            key: 'upstream',
            label: '内置上游',
            value: `eext-run-api-gateway v${upstream.version}${upstream.commit ? ` · ${String(upstream.commit).slice(0, 8)}` : ''}`,
            mono: true,
          }),
        )
      }
      if (snapshot.lastError) {
        rows.push(
          h(InfoRow, {
            key: 'error',
            label: '最后错误',
            value: `${snapshot.lastError.code} — ${snapshot.lastError.message}`,
            tone: 'bad',
          }),
        )
      }
      out.push(
        h(
          Section,
          { key: 'sec-conn', title: '连接信息' },
          h('div', { className: 'edagw-rows' }, ...rows),
        ),
      )

      if ((!snapshot.ok || !connected) && Array.isArray(snapshot.hints) && snapshot.hints.length > 0) {
        out.push(
          h(
            'div',
            { className: 'edagw-hints', key: 'hints' },
            h('div', { className: 'edagw-hints-title' }, '诊断提示'),
            ...snapshot.hints.map((hint, index) => h('div', { className: 'edagw-hint', key: index }, hint)),
          ),
        )
      }
      return out
    }

    function renderActivity(snapshot) {
      const items = Array.isArray(snapshot.activity) ? snapshot.activity : []
      const source = snapshot.sources?.activity
      const out = []
      if (source && source.ok === false) {
        out.push(h(Banner, { key: 'activity-error', tone: 'warn' }, `活动数据不可用：${source.error}`))
      }
      if (items.length === 0) {
        out.push(
          h(Empty, {
            key: 'activity-empty',
            icon: 'activity',
            title: '暂无任务活动',
            desc: '调用 eda_* 工具后，网关派发给 EDA 扩展的任务会实时出现在这里。',
          }),
        )
        return out
      }
      out.push(
        h(
          'div',
          { className: 'edagw-actlist', key: 'activity-list' },
          ...items.map((item, index) => {
            const meta = taskColor(item.state)
            const parts = [
              h('span', { key: 'time' }, fmtTime(item.createdAt)),
              h('span', { key: 'dur' }, `耗时 ${fmtDuration(item.durationMs)}`),
            ]
            if (item.client) parts.push(h('span', { key: 'client', className: 'edagw-mono', title: item.client }, `client ${shortId(item.client, 20)}`))
            return h(
              'div',
              { className: 'edagw-act', key: item.id ?? index },
              h(
                'div',
                { className: 'edagw-act-top' },
                h('span', { className: `edagw-dot${meta.pulse ? ' edagw-pulse' : ''}`, style: { background: meta.color } }),
                h('span', { className: 'edagw-act-name' }, item.name || '未知任务'),
                h('span', { className: 'edagw-act-title', title: item.title || '' }, item.title || ''),
                h('span', { className: `edagw-chip ${meta.chip}` }, TASK_LABELS[item.state] || item.state || '未知'),
              ),
              h('div', { className: 'edagw-act-meta' }, ...parts),
              item.error ? h('div', { className: 'edagw-act-error' }, String(item.error)) : null,
            )
          }),
        ),
      )
      return out
    }

    function renderLogs(snapshot) {
      const lines = Array.isArray(snapshot.logs) ? snapshot.logs : []
      const source = snapshot.sources?.logs
      const out = []
      if (source && source.ok === false) {
        out.push(h(Banner, { key: 'logs-error', tone: 'warn' }, `日志数据不可用：${source.error}`))
      }
      if (lines.length === 0) {
        out.push(
          h(Empty, {
            key: 'logs-empty',
            icon: 'terminal',
            title: '暂无网关日志',
            desc: '网关写入日志后（启动、配对、API 快照上传等）会显示在这里。',
          }),
        )
        return out
      }
      out.push(
        h(
          'div',
          { className: 'edagw-logs', key: 'logs-box' },
          ...lines.map((line, index) => {
            const level = logLevel(line)
            const match = /^(\S+)\s+\[(\w+)\]\s*(.*)$/.exec(String(line))
            const content = match
              ? [
                  h('span', { className: 'edagw-logts', key: 'ts' }, match[1]),
                  ' ',
                  h('span', { className: 'edagw-loglv', key: 'lv' }, `[${match[2]}]`),
                  ' ',
                  match[3],
                ]
              : String(line)
            return h(
              'div',
              { key: index, className: `edagw-logline${level === 'warn' ? ' edagw-log-warn' : level === 'error' ? ' edagw-log-error' : ''}` },
              content,
            )
          }),
        ),
      )
      return out
    }

    function DevtoolsOverlay() {
      const state = useStore()
      const open = state.open
      const [busy, setBusy] = useState(false)
      const [busyAction, setBusyAction] = useState(null)
      const [confirmStop, setConfirmStop] = useState(false)
      const [tab, setTab] = useState('overview')
      const [rect, setRect] = useState(() => clampRect(readStoredPanelRect(), readViewport()))
      const [gestureMode, setGestureMode] = useState(null)
      const rectRef = useRef(rect)
      const gestureRef = useRef(null)
      const lastHeaderTapRef = useRef(null)

      const fetchSnapshot = useCallback(async (signal) => {
        try {
          const response = await fetch(API_SNAPSHOT, {
            method: 'GET',
            credentials: 'same-origin',
            headers: { accept: 'application/json' },
            signal,
            cache: 'no-store',
          })
          let payload = null
          try {
            payload = await response.json()
          } catch {
            payload = null
          }
          if (!response.ok || !payload?.ok || !payload.snapshot) {
            throw new Error(payload?.error?.message || `HTTP ${response.status}`)
          }
          if (!signal?.aborted) update({ snapshot: payload.snapshot, transportError: null, receivedAt: Date.now() })
        } catch (error) {
          if (error?.name !== 'AbortError' && !signal?.aborted) {
            update({ transportError: error?.message || String(error) })
          }
        }
      }, [])

      useEffect(() => {
        let cancelled = false
        let timer = null
        let controller = null
        async function tick() {
          controller = new AbortController()
          await fetchSnapshot(controller.signal)
          if (cancelled) return
          timer = setTimeout(tick, store.open ? 2000 : 15000)
        }
        tick()
        return () => {
          cancelled = true
          if (timer) clearTimeout(timer)
          controller?.abort()
        }
      }, [open, fetchSnapshot])

      useEffect(() => {
        if (!confirmStop) return undefined
        const timer = setTimeout(() => setConfirmStop(false), 4000)
        return () => clearTimeout(timer)
      }, [confirmStop])

      useEffect(() => {
        rectRef.current = rect
      }, [rect])

      useEffect(() => {
        const handleViewportChange = () => {
          const current = rectRef.current
          const next = clampRect(current, readViewport())
          if (!rectsEqual(current, next)) {
            rectRef.current = next
            setRect(next)
          }
        }
        handleViewportChange()
        window.addEventListener('resize', handleViewportChange)
        window.visualViewport?.addEventListener('resize', handleViewportChange)
        return () => {
          window.removeEventListener('resize', handleViewportChange)
          window.visualViewport?.removeEventListener('resize', handleViewportChange)
        }
      }, [])

      useEffect(() => {
        const timer = setTimeout(() => storePanelRect(rect), 120)
        return () => clearTimeout(timer)
      }, [rect])

      const manualRefresh = useCallback(async (url, method, action = 'refresh') => {
        if (busy) return
        setBusy(true)
        setBusyAction(action)
        setConfirmStop(false)
        try {
          const response = await fetch(url, {
            method: method || 'GET',
            credentials: 'same-origin',
            headers: { accept: 'application/json' },
            cache: 'no-store',
          })
          let payload = null
          try {
            payload = await response.json()
          } catch {
            payload = null
          }
          if (!response.ok || !payload?.ok || !payload.snapshot) {
            throw new Error(payload?.error?.message || `HTTP ${response.status}`)
          }
          update({ snapshot: payload.snapshot, transportError: null, receivedAt: Date.now() })
        } catch (error) {
          update({ transportError: error?.message || String(error) })
        } finally {
          setBusy(false)
          setBusyAction(null)
        }
      }, [busy])

      if (!open) return null

      function beginGesture(event, mode, direction = '') {
        if (event.button !== undefined && event.button !== 0) return
        if (event.isPrimary === false) return
        // The title bar is already user-select:none. Keep its default mouse
        // events so the native double-click that resets the panel still fires.
        if (mode === 'resize') event.preventDefault()
        event.stopPropagation()
        gestureRef.current = {
          pointerId: event.pointerId,
          mode,
          direction,
          startX: event.clientX,
          startY: event.clientY,
          rect: rectRef.current,
          lastRect: null,
        }
        try {
          event.currentTarget.setPointerCapture?.(event.pointerId)
        } catch {}
        setGestureMode(mode === 'move' ? 'move' : `resize-${direction}`)
      }

      function handleGestureMove(event) {
        const gesture = gestureRef.current
        if (!gesture || gesture.pointerId !== event.pointerId) return
        event.preventDefault()
        const dx = event.clientX - gesture.startX
        const dy = event.clientY - gesture.startY
        const viewport = readViewport()
        const next =
          gesture.mode === 'move'
            ? moveRect(gesture.rect, dx, dy, viewport)
            : resizeRect(gesture.rect, gesture.direction, dx, dy, viewport)
        gesture.lastRect = next
        rectRef.current = next
        setRect(next)
      }

      function endGesture(event) {
        const gesture = gestureRef.current
        if (!gesture || (event?.pointerId !== undefined && gesture.pointerId !== event.pointerId)) return
        gestureRef.current = null
        setGestureMode(null)
        try {
          event?.currentTarget?.releasePointerCapture?.(gesture.pointerId)
        } catch {}
        if (gesture.lastRect) storePanelRect(gesture.lastRect)
      }

      function resetPanelRect() {
        lastHeaderTapRef.current = null
        const next = defaultRect(readViewport())
        rectRef.current = next
        setRect(next)
        storePanelRect(next)
      }

      function handleHeadPointerDown(event) {
        const target = event.target
        if (target && typeof target.closest === 'function' && target.closest('button')) return
        const now = Date.now()
        const previous = lastHeaderTapRef.current
        if (
          previous &&
          now - previous.time <= 900 &&
          Math.abs(event.clientX - previous.x) <= 6 &&
          Math.abs(event.clientY - previous.y) <= 6
        ) {
          event.preventDefault()
          resetPanelRect()
          return
        }
        lastHeaderTapRef.current = { time: now, x: event.clientX, y: event.clientY }
        beginGesture(event, 'move')
      }

      function handleHeadDoubleClick(event) {
        const target = event.target
        if (target && typeof target.closest === 'function' && target.closest('button')) return
        resetPanelRect()
      }

      const snapshot = state.snapshot
      const info = statusMeta(snapshot, state.transportError)
      const connected = snapshot?.eda?.connected === true
      const gateway = snapshot?.gateway ?? {}
      const windows = snapshot ? deriveWindows(snapshot) : []
      const onlineWindows = snapshot?.eda?.onlineClients ?? windows.filter((w) => w.online).length
      const counts = snapshot?.status?.tasks ?? snapshot?.eda?.tasks ?? {}
      const activeTasks = Number(counts.total ?? 0)
      const uptime = snapshot?.status?.uptime ?? gateway.uptime
      const gatewayStopped = snapshot?.phase === 'stopped'
      const gatewayWaiting = snapshot?.phase === 'idle' && !snapshot?.gateway
      const gatewayInactive = gatewayStopped || gatewayWaiting
      const gatewayPhaseBusy = snapshot?.phase === 'starting' || snapshot?.phase === 'connecting' || snapshot?.phase === 'stopping'
      const gatewayRunning = Boolean(snapshot?.gateway) && !gatewayStopped
      const canStart = Boolean(snapshot?.settings) && !gatewayRunning && !gatewayPhaseBusy
      const canStop = gatewayRunning && !gatewayPhaseBusy

      const body = []
      if (state.transportError) {
        body.push(
          h(Banner, { key: 'transport-error', tone: 'error' }, `监测接口请求失败：${state.transportError}。请确认 DSH 已登录，或稍后重试。`),
        )
      }
      if (!snapshot) {
        if (!state.transportError) {
          body.push(
            h('div', { className: 'edagw-loading', key: 'loading' }, h('div', { className: 'edagw-loading-ring' }), '正在读取网关监测数据…'),
          )
        }
      } else {
        const metrics = [
          {
            label: '轮询延迟',
            value: gatewayInactive || snapshot.latencyMs == null ? '—' : `${snapshot.latencyMs} ms`,
            sub: gatewayStopped ? '网关已终止' : gatewayWaiting ? '网关未启动' : 'host → bridge',
            title: '从 DSH 宿主探测网关、拉取状态/活动/日志的往返耗时',
          },
          {
            label: 'EDA 窗口',
      value: `${onlineWindows}/${windows.length}`,
            sub: windows.length === 0 ? '没有窗口' : windows.length - onlineWindows > 0 ? `${windows.length - onlineWindows} 离线/忙` : '全部在线',
          },
          {
            label: '进行中任务',
            value: String(activeTasks),
            sub: `running ${counts.running ?? 0} · queued ${counts.queued ?? 0}`,
          },
          {
            label: '网关运行',
            value: fmtUptime(uptime),
            sub: gatewayStopped ? '已终止' : gatewayWaiting ? '未启动' : gateway.version ? `v${gateway.version}` : '版本未知',
          },
        ]
        body.push(
          h(
            'div',
            { className: 'edagw-metrics', key: 'metrics' },
            ...metrics.map((metric) =>
              h(
                'div',
                { className: 'edagw-metric', key: metric.label, title: metric.title },
                h('div', { className: 'edagw-metric-label' }, metric.label),
                h('div', { className: 'edagw-metric-value' }, metric.value),
                h('div', { className: 'edagw-metric-sub' }, metric.sub),
              ),
            ),
          ),
          gatewayInactive
            ? h(
                'div',
                { className: 'edagw-gwbar', key: 'gwbar' },
                h(
                  'span',
                  { className: 'edagw-gwitem edagw-mono' },
                  h('span', { className: 'edagw-dot', style: { background: '#71717a' } }),
                  gatewayStopped ? '本地网关已终止' : '本地网关未启动',
                ),
                h('span', { className: 'edagw-sep' }),
                h('span', null, gatewayStopped ? '端口已释放' : '等待按需开启'),
                h('span', { className: 'edagw-sep' }),
                h('span', null, gatewayStopped ? 'MCP 已注销' : 'MCP 未注册'),
              )
            : h(
                'div',
                { className: 'edagw-gwbar', key: 'gwbar' },
                h(
                  'span',
                  { className: 'edagw-gwitem edagw-mono' },
                  h('span', { className: 'edagw-dot', style: { background: snapshot.gatewayReachable ? '#34d399' : '#f87171' } }),
                  `${gateway.host || '127.0.0.1'}:${gateway.port ?? '—'}`,
                ),
                h('span', { className: 'edagw-sep' }),
                h('span', null, `v${gateway.version ?? '?'}`),
                h('span', { className: 'edagw-sep' }),
                h('span', null, `protocol ${gateway.protocol ?? '?'}`),
                h('span', { className: 'edagw-sep' }),
                h('span', null, snapshot.mode === 'spawned' ? `插件自启${snapshot.pid ? ` · PID ${snapshot.pid}` : ''}` : snapshot.mode === 'attached' ? '复用已运行网关' : '模式未知'),
              ),
        )

        const tabs = [
          { id: 'overview', label: '概览' },
          { id: 'activity', label: '活动', count: Array.isArray(snapshot.activity) ? snapshot.activity.length : 0 },
          { id: 'logs', label: '日志' },
        ]
        body.push(
          h(
            'div',
            { className: 'edagw-tabs', role: 'tablist', key: 'tabs' },
            ...tabs.map((item) =>
              h(
                'button',
                {
                  key: item.id,
                  type: 'button',
                  role: 'tab',
                  'aria-selected': tab === item.id,
                  className: `edagw-tab${tab === item.id ? ' edagw-active' : ''}`,
                  onClick: () => setTab(item.id),
                },
                item.label,
                item.count != null ? h('span', { className: 'edagw-tabcount' }, String(item.count)) : null,
              ),
            ),
          ),
        )
        const content = tab === 'overview' ? renderOverview(snapshot, connected) : tab === 'activity' ? renderActivity(snapshot) : renderLogs(snapshot)
        body.push(h('div', { key: 'tab-content', style: { marginTop: tab === 'overview' ? 0 : 12 } }, ...content))
      }

      return h(
        React.Fragment,
        null,
        h('style', null, CSS),
        h(
          'div',
          {
            className: `edagw-panel${rect.width < PANEL_COMPACT_WIDTH ? ' edagw-compact' : ''}${
              gestureMode === 'move' ? ' edagw-dragging' : gestureMode ? ' edagw-resizing' : ''
            }`,
            role: 'dialog',
            'aria-label': 'EDA Gateway 开发者工具',
            style: {
              left: `${rect.x}px`,
              top: `${rect.y}px`,
              width: `${rect.width}px`,
              height: `${rect.height}px`,
            },
          },
          h(
            'div',
            {
              className: 'edagw-head',
              title: '按住拖动窗口；拖动边缘或角落调整大小；双击恢复默认',
              onPointerDown: handleHeadPointerDown,
              onPointerMove: handleGestureMove,
              onPointerUp: endGesture,
              onPointerCancel: endGesture,
              onLostPointerCapture: endGesture,
              onDoubleClick: handleHeadDoubleClick,
            },
            h('span', { className: 'edagw-grip', 'aria-hidden': true }),
            h(
              'div',
              { className: 'edagw-brand' },
              h('div', { className: 'edagw-logo' }, 'EDA'),
              h(
                'div',
                null,
                h('div', { className: 'edagw-title' }, 'Gateway 开发者工具'),
                h('div', { className: 'edagw-subtitle' }, 'Run API Gateway · 实时监测'),
              ),
            ),
            h(
              'div',
              { className: 'edagw-head-right' },
              h(
                'span',
                { className: 'edagw-badge', style: { color: info.color } },
                h('span', { className: `edagw-dot${info.pulse ? ' edagw-pulse' : ''}`, style: { background: info.color } }),
                info.label,
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: `edagw-iconbtn${busy ? ' edagw-spin' : ''}`,
                  title: '立即刷新',
                  'aria-label': '立即刷新',
                  disabled: busy,
                  onClick: () => manualRefresh(API_SNAPSHOT, 'GET', 'refresh'),
                },
                h(Icon, { name: 'refresh', size: 15 }),
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'edagw-iconbtn',
                  title: '收起面板',
                  'aria-label': '收起面板',
                  onClick: () => update({ open: false }),
                },
                h(Icon, { name: 'close', size: 15 }),
              ),
            ),
          ),
          h('div', { className: 'edagw-body' }, ...body),
          h(
            'div',
            { className: 'edagw-foot' },
            h(
              'div',
              { className: 'edagw-foot-left' },
              h('span', { className: `edagw-dot${info.pulse ? ' edagw-pulse' : ''}`, style: { background: info.color } }),
              h('span', null, `${state.transportError ? '离线' : '实时轮询'} · 每 ${open ? '2' : '15'} s`),
              state.receivedAt ? h('span', { className: 'edagw-foot-time' }, `更新于 ${fmtTime(state.receivedAt)}`) : null,
            ),
            h(
              'div',
              { className: 'edagw-foot-right' },
              h(
                'button',
                {
                  type: 'button',
                  className: 'edagw-btn',
                  title: '立即拉取最新数据',
                  disabled: busy,
                  onClick: () => manualRefresh(API_SNAPSHOT, 'GET', 'refresh'),
                },
                h(Icon, { name: 'refresh', size: 13 }),
                '刷新',
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'edagw-btn edagw-btn-primary',
                  title: snapshot?.settings?.autoStart === false
                    ? '重新发现并复用已运行的网关、验证令牌并注册 MCP（autoStart=false，不会自动启动新网关）'
                    : '重新发现/启动网关、验证令牌并注册 MCP',
                  disabled: busy,
                  onClick: () => manualRefresh(API_RETRY, 'POST', 'retry'),
                },
                h(Icon, { name: 'server', size: 13 }),
                busyAction === 'retry' ? '处理中…' : '重试连接',
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: 'edagw-btn edagw-btn-start',
                  title: snapshot?.settings
                    ? gatewayRunning
                      ? '网关正在运行；需要重启时请先点击「终止网关」'
                      : '启动本地 easyeda-gateway 并重新注册 MCP（按需手动启动，不受 autoStart 限制）'
                    : '插件配置无效，无法启动网关',
                  disabled: busy || !canStart,
                  onClick: () => manualRefresh(API_START, 'POST', 'start'),
                },
                h(Icon, { name: 'play', size: 12 }),
                busyAction === 'start' ? '启动中…' : '启动网关',
              ),
              h(
                'button',
                {
                  type: 'button',
                  className: `edagw-btn edagw-btn-danger${confirmStop ? ' edagw-btn-confirm' : ''}`,
                  title: confirmStop
                    ? activeTasks > 0
                      ? `有 ${activeTasks} 个进行中的任务，再次点击将中断它们、终止本地网关并释放端口`
                      : '再次点击确认终止本地网关并释放端口'
                    : '终止由本插件管理/复用的本地 easyeda-gateway 并释放端口（会先请求确认）',
                  disabled: busy || !canStop,
                  onClick: () => {
                    if (confirmStop) manualRefresh(API_STOP, 'POST', 'stop')
                    else setConfirmStop(true)
                  },
                },
                h(Icon, { name: 'stop', size: 12 }),
                busyAction === 'stop' ? '终止中…' : confirmStop ? '确认终止' : '终止网关',
              ),
            ),
          ),
          ...RESIZE_HANDLES.map(([direction, label]) =>
            h('div', {
              key: `resize-${direction}`,
              className: `edagw-resize edagw-resize-${direction}`,
              title: label,
              'aria-hidden': true,
              'data-resize': direction,
              onPointerDown: (event) => beginGesture(event, 'resize', direction),
              onPointerMove: handleGestureMove,
              onPointerUp: endGesture,
              onPointerCancel: endGesture,
              onLostPointerCapture: endGesture,
            }),
          ),
        ),
      )
    }

    return {
      inject: ['slots'],
      __layout: {
        PANEL_STORAGE_KEY,
        PANEL_MARGIN,
        PANEL_TOP_MARGIN,
        PANEL_MIN_WIDTH,
        PANEL_MIN_HEIGHT,
        clampRect,
        defaultRect,
        moveRect,
        resizeRect,
        parseStoredRect,
      },
      apply(ctx) {
        ctx.slots.inject('conversation.session.header.utilities', () =>
          ctx.slots.register(
            {
              name: 'conversation.session.header.utilities',
              id: 'eda-gateway-devtools-trigger',
              order: 60,
              label: 'EDA 网关监测',
            },
            DevtoolsTrigger,
          ),
        )
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register(
            {
              name: 'shell.overlay',
              id: 'eda-gateway-devtools-panel',
              order: 80,
              label: 'EDA 网关开发者工具',
            },
            DevtoolsOverlay,
          ),
        )
      },
    }
  },
})
