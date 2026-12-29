/**
 * Host-side compatibility fixes injected into the deployed bridge copy.
 *
 * The vendored upstream bridge stays untouched. `src/bridge-patch.js` appends
 * a small bootstrap to the copy in the gateway state directory; that bootstrap
 * imports this module (deployed beside it as bridge-runtime.mjs).
 *
 * This file is plain Node.js ESM and is also imported directly by the tests.
 */

export const BRIDGE_HOST_FIX_VERSION = '0.5.1'
export const NET_LABEL_REGISTRY_FILE = 'bridge-net-labels.json'

const SAVE_FAILED = 'failed to write'
const NET_LABEL_WARNING = 'the label is placed without snapping: it names a net only when it touches a wire or pin endpoint; confirm with eda_check get_netlist (a label in empty space does not create the net)'
const WRITE_TRANSFER_WARNING = '[dsh-eda-gateway] EDA cannot write the workspace path directly: the bridge staged the file in a host-writable temp directory and copied it to the requested path'

function jsLiteral(value) {
  return JSON.stringify(value)
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

function finiteNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

function errorResult(code, message) {
  return { isError: true, status: 'error', error: { code, message } }
}

function addNetLabelCode(input) {
  return `const input = ${jsLiteral(input)};
const api = eda.sch_SourcePrimitiveAttribute;
if (!api || typeof api.addNetLabel !== 'function') {
  return { __edagw: 'add_net_label', ok: false, reason: 'api-unavailable' };
}
const info = await eda.dmt_Project.getCurrentProjectInfo();
const current = await eda.dmt_SelectControl.getCurrentDocumentInfo();
if (!info || !info.uuid || !current || Number(current.documentType) !== 1) {
  return { __edagw: 'add_net_label', ok: false, reason: 'identity-unavailable' };
}
let identity = null;
for (const board of (Array.isArray(info.data) ? info.data : [])) {
  const schematic = board && board.schematic;
  const pages = schematic && Array.isArray(schematic.page) ? schematic.page : [];
  const page = pages.find((item) => item && item.uuid === current.uuid);
  if (page) {
    identity = { projectId: info.uuid, schematicName: schematic.name, pageName: page.name };
    break;
  }
}
if (!identity || !identity.schematicName || !identity.pageName) {
  return { __edagw: 'add_net_label', ok: false, reason: 'identity-unavailable' };
}
const result = await api.addNetLabel({ ...identity, net: input.net, x: input.x, y: input.y });
if (result && result.ok === true && result.value && result.value.primitiveId) {
  return {
    __edagw: 'add_net_label',
    ok: true,
    primitiveId: String(result.value.primitiveId),
    net: result.value.net ?? input.net,
    identity,
  };
}
return {
  __edagw: 'add_net_label',
  ok: false,
  reason: 'api-failed',
  error: result && result.error ? result.error : { message: 'addNetLabel returned no primitiveId' },
};`
}

function updateNetLabelCode(input) {
  return `const input = ${jsLiteral(input)};
const api = eda.sch_SourcePrimitiveAttribute;
if (!api || typeof api.updateNetLabel !== 'function') {
  return { __edagw: 'move_net_label', ok: false, reason: 'api-unavailable' };
}
const options = { ...input.identity, primitiveId: input.primitiveId, ...input.patch };
const result = await api.updateNetLabel(options);
if (result && result.ok === true && result.value && result.value.primitiveId) {
  return {
    __edagw: 'move_net_label',
    ok: true,
    primitiveId: String(result.value.primitiveId),
    net: result.value.net ?? null,
  };
}
return {
  __edagw: 'move_net_label',
  ok: false,
  reason: 'api-failed',
  error: result && result.error ? result.error : { message: 'updateNetLabel returned no primitiveId' },
};`
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value))
}

/**
 * @param {{fs:any,path:any,os:any,stateDir:string,uid:(prefix?:string)=>string,now?:()=>number}} deps
 */
export function createBridgeHostFixes({ fs, path, os, stateDir, uid, now = () => Date.now() }) {
  const handoffDir = path.join(os.tmpdir(), 'dsh-eda-gateway-handoff')
  const registryFile = path.join(stateDir, NET_LABEL_REGISTRY_FILE)
  const labels = new Map()

  // Restore ids returned by an earlier bridge process so a label can still be
  // moved after the gateway is restarted. A missing/corrupt file is harmless.
  try {
    const saved = JSON.parse(fs.readFileSync(registryFile, 'utf8'))
    for (const [id, entry] of Object.entries(saved?.labels || {})) {
      const identity = entry?.identity
      if (
        /^[a-f0-9]{8,}$/i.test(id) &&
        identity &&
        typeof identity.projectId === 'string' &&
        typeof identity.schematicName === 'string' &&
        typeof identity.pageName === 'string'
      ) {
        labels.set(id, { identity: { ...identity }, net: typeof entry.net === 'string' ? entry.net : null })
      }
    }
  } catch {}

  function persistLabels() {
    try {
      fs.mkdirSync(stateDir, { recursive: true })
      const body = JSON.stringify({ version: 1, labels: Object.fromEntries(labels) }, null, 2)
      const tmp = `${registryFile}.${process.pid}.tmp`
      try {
        fs.writeFileSync(tmp, body)
        fs.renameSync(tmp, registryFile)
      } catch {
        try { fs.rmSync(tmp, { force: true }) } catch {}
        fs.writeFileSync(registryFile, body)
      }
    } catch {
      // The id is still usable for this process; failing to persist it must not
      // turn a successful schematic edit into a tool error.
    }
  }

  function redirectWrite(toolArgs) {
    const original = typeof toolArgs.path === 'string' ? toolArgs.path.trim() : ''
    if (!original || !path.isAbsolute(original)) return null
    fs.mkdirSync(handoffDir, { recursive: true })
    const rawExt = path.extname(original)
    const ext = /^\.[A-Za-z0-9]{1,12}$/.test(rawExt) ? rawExt : ''
    const temp = path.join(handoffDir, `eda-${process.pid}-${now()}-${uid('')}${ext}`)
    return {
      original,
      temp,
      overwrite: toolArgs.overwrite === true,
      args: { ...toolArgs, path: temp },
    }
  }

  function cleanupTemp(temp) {
    try { fs.rmSync(temp, { force: true }) } catch {}
  }

  function rewriteError(result, redirect) {
    if (!redirect || !result?.error?.message) return result
    return { ...result, error: { ...result.error, message: String(result.error.message).split(redirect.temp).join(redirect.original) } }
  }

  async function callWithHostWrite(args, ctx, upstream, name) {
    const redirect = redirectWrite(args)
    if (!redirect) return upstream(name, args, ctx)
    let result
    try {
      result = await upstream(name, redirect.args, ctx)
    } catch (error) {
      cleanupTemp(redirect.temp)
      if (redirect.original && error && typeof error.message === 'string') {
        error.message = error.message.split(redirect.temp).join(redirect.original)
      }
      throw error
    }
    if (!result || result.isError || result.ok !== true) {
      cleanupTemp(redirect.temp)
      return rewriteError(result, redirect)
    }
    // Browser editions return base64 instead of using sys_FileSystem; leave
    // that contract untouched.
    if (result.saved !== true) {
      cleanupTemp(redirect.temp)
      return result
    }
    try {
      const exists = fs.existsSync(redirect.original)
      if (exists && !redirect.overwrite) {
        return errorResult('SAVE_FAILED', `${SAVE_FAILED} ${redirect.original}: destination already exists; pass overwrite: true to replace it (EDA's direct save refuses existing files too)`)
      }
      fs.mkdirSync(path.dirname(redirect.original), { recursive: true })
      fs.copyFileSync(redirect.temp, redirect.original)
      const bytes = fs.statSync(redirect.original).size
      const warnings = Array.isArray(result.warnings) ? [...result.warnings, WRITE_TRANSFER_WARNING] : [WRITE_TRANSFER_WARNING]
      return { ...result, path: redirect.original, bytes, hostStaged: true, warnings }
    } catch (error) {
      const detail = error && error.code ? `${error.code}: ${error.message || error}` : String(error?.message || error)
      return errorResult('SAVE_FAILED', `${SAVE_FAILED} ${redirect.original} (host copy from the EDA-writable staging file failed: ${detail})`)
    } finally {
      cleanupTemp(redirect.temp)
    }
  }

  async function callAddNetLabel(args, ctx, upstream) {
    const x = finiteNumber(args.x)
    const y = finiteNumber(args.y)
    const net = typeof args.net === 'string' ? args.net : ''
    if (x === null || y === null || !net) return upstream('eda_schematic', args, ctx)
    const intent = 'Add schematic net label through the Source API (dsh-eda-gateway host compatibility)'
    const probe = await upstream('eda_script', { ...args, code: addNetLabelCode({ x, y, net }), intent }, ctx)
    if (probe && probe.__edagw === 'add_net_label' && probe.ok === true && typeof probe.primitiveId === 'string' && probe.primitiveId) {
      labels.set(probe.primitiveId, { identity: cloneJson(probe.identity), net: typeof probe.net === 'string' ? probe.net : net })
      persistLabels()
      return {
        ok: true,
        action: 'add_net_label',
        warnings: [NET_LABEL_WARNING],
        created: true,
        primitiveId: probe.primitiveId,
        net: probe.net ?? net,
        x,
        y,
        via: 'source',
      }
    }
    // Old EDA builds (or unexpected Source failures) keep the upstream
    // behaviour, but say explicitly when the canvas API again returned no id.
    const fallback = await upstream('eda_schematic', args, ctx)
    if (fallback && fallback.ok === true && (fallback.primitiveId === null || fallback.primitiveId === undefined)) {
      const warnings = Array.isArray(fallback.warnings) ? [...fallback.warnings] : []
      warnings.push('[dsh-eda-gateway] Source-layer net label API was unavailable or failed; the canvas API created the label without a primitiveId, so it cannot be targeted by delete/move yet')
      return { ...fallback, warnings, via: 'canvas' }
    }
    return fallback
  }

  async function callMoveComponents(args, ctx, upstream) {
    const items = Array.isArray(args.items) ? args.items : []
    const labelItems = []
    const rest = []
    for (const item of items) {
      const id = item && typeof item.primitiveId === 'string' ? item.primitiveId : ''
      if (id && labels.has(id)) labelItems.push({ item, id })
      else rest.push(item)
    }
    if (labelItems.length === 0) return upstream('eda_schematic', args, ctx)

    const parsed = []
    for (const { item, id } of labelItems) {
      const x = finiteNumber(item.x)
      const y = finiteNumber(item.y)
      if (x === null || y === null) {
        return errorResult('INVALID_PARAM', 'move_components requires finite numeric item.x and item.y for every net label')
      }
      const patch = { x, y }
      if (item.rotation !== undefined) {
        const rotation = finiteNumber(item.rotation)
        if (rotation === null) return errorResult('INVALID_PARAM', 'move_components item.rotation must be a finite number')
        patch.rotation = rotation
      }
      if (item.mirror !== undefined) patch.mirror = !!item.mirror
      parsed.push({ id, patch })
    }

    const results = []
    const warnings = []
    if (rest.length > 0) {
      const componentResult = await upstream('eda_schematic', { ...args, items: rest }, ctx)
      if (!componentResult || componentResult.isError || componentResult.ok !== true) return componentResult
      if (Array.isArray(componentResult.results)) results.push(...componentResult.results)
      if (Array.isArray(componentResult.warnings)) warnings.push(...componentResult.warnings)
    }

    for (const { id, patch } of parsed) {
      const entry = labels.get(id)
      const intent = `Move schematic net label ${id} through the Source API (dsh-eda-gateway host compatibility)`
      const probe = await upstream('eda_script', {
        ...args,
        code: updateNetLabelCode({ identity: entry.identity, primitiveId: id, patch }),
        intent,
      }, ctx)
      if (!(probe && probe.__edagw === 'move_net_label' && probe.ok === true)) {
        const code = String(probe?.error?.code || 'NET_LABEL_MOVE_FAILED')
        const message = String(probe?.error?.message || `Source updateNetLabel failed for net label ${id}`)
        return errorResult(code, `${message}${results.length ? ` (${results.length} earlier item(s) in this move_components call were already applied)` : ''}`)
      }
      if (typeof probe.net === 'string') entry.net = probe.net
      results.push({ id, applied: patch, verify: null, via: 'source' })
    }
    persistLabels()
    warnings.push('[dsh-eda-gateway] net label(s) moved via Source updateNetLabel (no snapping; netlist/drawing refresh may take about a second) — verify with eda_check get_netlist or a screenshot')
    return { ok: true, action: 'move_components', warnings, moved: results.length, results }
  }

  async function callTool(name, toolArgs, ctx, upstream) {
    const args = toolArgs && typeof toolArgs === 'object' ? toolArgs : {}

    if (name === 'eda_schematic' && args.action === 'add_net_label') {
      return callAddNetLabel(args, ctx, upstream)
    }
    if (name === 'eda_schematic' && args.action === 'move_components') {
      return callMoveComponents(args, ctx, upstream)
    }
    if (name === 'eda_export') {
      return callWithHostWrite(args, ctx, upstream, name)
    }
    if (name === 'eda_view' && ['take_screenshot', 'take_screenshot_3d', 'render_page'].includes(args.action)) {
      return callWithHostWrite(args, ctx, upstream, name)
    }
    if (name === 'eda_library' && args.action === 'render_entry') {
      return callWithHostWrite(args, ctx, upstream, name)
    }

    const result = await upstream(name, args, ctx)
    if (name === 'eda_schematic' && args.action === 'delete_primitives' && result?.ok === true && Array.isArray(result.deleted)) {
      let changed = false
      for (const id of result.deleted) {
        if (labels.delete(String(id))) changed = true
      }
      if (changed) persistLabels()
    }
    return result
  }

  return { callTool }
}
