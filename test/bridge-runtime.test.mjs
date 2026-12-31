import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { applyBridgePatch, BRIDGE_PATCH_MARKER } from '../src/bridge-patch.js'
import { BRIDGE_RUNTIME_SCRIPT, BRIDGE_SCRIPT, ensureBridgeScript } from '../src/gateway.js'
import { createBridgeHostFixes, NET_LABEL_REGISTRY_FILE } from '../src/bridge-runtime.js'

let stamp = { value: Date.now() }
function makeHome(t, prefix = 'dsh-edagw-runtime-test-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

function makeFixes(stateDir, tag = 't') {
  let seq = 0
  return createBridgeHostFixes({
    fs,
    path,
    os,
    stateDir,
    uid: (prefix = '') => `${prefix}${tag}${(++seq).toString(16).padStart(8, '0')}`,
    now: () => ++stamp.value,
  })
}

const LABEL_ID = 'a1b2c3d4e5f60718'
const IDENTITY = { projectId: 'project-uuid-1', schematicName: 'Schematic1', pageName: 'P1' }

test('applyBridgePatch keeps upstream bridge pristine and produces an idempotent deployable wrapper', (t) => {
  const home = makeHome(t)
  const original = fs.readFileSync(BRIDGE_SCRIPT, 'utf8')
  assert.ok(original.includes('async function callTool(name, toolArgs, ctx) {'))
  assert.ok(!original.includes(BRIDGE_PATCH_MARKER))

  const patched = applyBridgePatch(original)
  assert.ok(patched.includes(BRIDGE_PATCH_MARKER))
  assert.ok(patched.includes('async function __edagwUpstreamCallTool(name, toolArgs, ctx) {'))
  assert.ok(patched.includes("import { createBridgeHostFixes } from './bridge-runtime.mjs'"))
  assert.equal(applyBridgePatch(patched), patched)
  assert.throws(() => applyBridgePatch('export const unrelated = 1'), /callTool\(name, toolArgs, ctx\) signature not found/)

  const first = ensureBridgeScript(home)
  assert.equal(first, path.join(home, 'bridge.mjs'))
  assert.equal(fs.readFileSync(first, 'utf8'), patched)
  assert.ok(fs.readFileSync(path.join(home, 'bridge-runtime.mjs')).equals(fs.readFileSync(BRIDGE_RUNTIME_SCRIPT)))
  // The vendored asset is never edited by deployment.
  assert.equal(fs.readFileSync(BRIDGE_SCRIPT, 'utf8'), original)
  assert.equal(ensureBridgeScript(home), first)
})

test('deployed bridge keeps the package-level edaOrigin across config rewrites', () => {
  const original = fs.readFileSync(BRIDGE_SCRIPT, 'utf8')
  const upstreamSave = "\tsafe(() => atomicWrite(path.join(APP_DIR, 'config.json'), JSON.stringify(config, null, 2)));"
  assert.equal(original.split(upstreamSave).length - 1, 1, 'upstream bridge should contain exactly one saveConfig atomicWrite line')

  const patched = applyBridgePatch(original)
  assert.ok(!patched.includes(upstreamSave), 'deployed copy must not rewrite config.json without the trusted origin')
  assert.ok(patched.includes('const __edagwConfig = { ...config };'))
  assert.ok(patched.includes("const __edagwOrigin = readJsonFile(PKG_CONFIG_FILE, {})?.edaOrigin;"))
  assert.ok(patched.includes("if (typeof __edagwOrigin === 'string' && __edagwOrigin) __edagwConfig.edaOrigin = __edagwOrigin;"))
  assert.ok(patched.includes("JSON.stringify(__edagwConfig, null, 2)"))

  const withoutSave = original.replace(upstreamSave, '')
  assert.throws(
    () => applyBridgePatch(withoutSave),
    /saveConfig\(\) atomicWrite\(config\.json\) line not found \(expected once, found 0\)/,
  )
})

test('desktop export to an absolute workspace path is staged through a host-writable temp file and copied back', async (t) => {
  const stateDir = makeHome(t, 'dsh-edagw-state-')
  const outDir = path.join(makeHome(t, 'dsh-edagw-dest-'), 'nested', 'reports')
  const original = path.join(outDir, 'bom.csv')
  const payload = Buffer.from('Reference,Value\r\nU1,STM32\r\n')
  const calls = []
  const fixes = makeFixes(stateDir)
  const upstream = async (name, args) => {
    calls.push({ name, args: { ...args } })
    assert.notEqual(args.path, original, 'EDA must not be asked to write the host workspace path directly')
    assert.equal(path.dirname(args.path), path.join(os.tmpdir(), 'dsh-eda-gateway-handoff'))
    assert.ok(args.path.startsWith(path.join(os.tmpdir(), 'dsh-eda-gateway-handoff')))
    assert.equal(path.extname(args.path), '.csv')
    assert.equal(fs.existsSync(path.dirname(args.path)), true)
    fs.writeFileSync(args.path, payload)
    return { ok: true, action: 'export_bom', warnings: ['upstream warning'], saved: true, path: args.path, fileName: 'bom.csv', bytes: payload.length, source: 'pcb_ManufactureData' }
  }

  const result = await fixes.callTool('eda_export', { action: 'export_bom', path: original, format: 'csv' }, {}, upstream)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'eda_export')
  assert.equal(result.ok, true)
  assert.equal(result.saved, true)
  assert.equal(result.path, original)
  assert.equal(result.fileName, 'bom.csv')
  assert.equal(result.bytes, payload.length)
  assert.equal(result.hostStaged, true)
  assert.equal(result.source, 'pcb_ManufactureData')
  assert.deepEqual(result.warnings.slice(0, 1), ['upstream warning'])
  assert.match(result.warnings[1], /host-writable temp directory/)
  assert.deepEqual(fs.readFileSync(original), payload)
  assert.equal(fs.existsSync(calls[0].args.path), false, 'staging file is cleaned after copy')
})

test('view and library image saves receive the same host-write fallback', async (t) => {
  const stateDir = makeHome(t, 'dsh-edagw-state-')
  const root = makeHome(t, 'dsh-edagw-images-')
  const fixes = makeFixes(stateDir)
  for (const [tool, args, fileName] of [
    ['eda_view', { action: 'render_page', page: 'P1', path: path.join(root, 'render.svg') }, 'render.svg'],
    ['eda_library', { action: 'render_entry', kind: 'symbol', uuid: 'u1', libraryUuid: 'l1', path: path.join(root, 'entry.png') }, 'entry.png'],
  ]) {
    const payload = Buffer.from(`payload:${tool}`)
    const upstream = async (name, forwarded) => {
      assert.equal(name, tool)
      assert.notEqual(forwarded.path, args.path)
      assert.equal(path.extname(forwarded.path), path.extname(args.path))
      fs.writeFileSync(forwarded.path, payload)
      return { ok: true, action: forwarded.action, warnings: [], saved: true, path: forwarded.path, fileName, bytes: payload.length }
    }
    const result = await fixes.callTool(tool, args, {}, upstream)
    assert.equal(result.ok, true, tool)
    assert.equal(result.saved, true, tool)
    assert.equal(result.path, args.path, tool)
    assert.equal(result.hostStaged, true, tool)
    assert.deepEqual(fs.readFileSync(args.path), payload, tool)
    assert.equal(fs.existsSync(upstream.lastPath || ''), false)
  }
})

test('host write honours overwrite, removes staging files on failure and leaves relative/browser paths alone', async (t) => {
  const stateDir = makeHome(t, 'dsh-edagw-state-')
  const root = makeHome(t, 'dsh-edagw-dest-')
  const original = path.join(root, 'plot.png')
  fs.writeFileSync(original, 'old')
  const fixes = makeFixes(stateDir)
  const seen = []
  const upstream = async (name, args) => {
    seen.push(args.path)
    if (!path.isAbsolute(args.path)) return { ok: true, action: args.action, saved: true, path: args.path }
    fs.writeFileSync(args.path, 'new')
    return { ok: true, action: args.action, saved: true, path: args.path, bytes: 3 }
  }

  const refused = await fixes.callTool('eda_view', { action: 'take_screenshot', path: original }, {}, upstream)
  assert.deepEqual(refused, {
    isError: true,
    status: 'error',
    error: {
      code: 'SAVE_FAILED',
      message: `failed to write ${original}: destination already exists; pass overwrite: true to replace it (EDA's direct save refuses existing files too)`,
    },
  })
  assert.equal(fs.readFileSync(original, 'utf8'), 'old')
  assert.equal(fs.existsSync(seen[0]), false)

  const replaced = await fixes.callTool('eda_view', { action: 'take_screenshot', path: original, overwrite: true }, {}, upstream)
  assert.equal(replaced.ok, true)
  assert.equal(replaced.path, original)
  assert.equal(fs.readFileSync(original, 'utf8'), 'new')
  assert.equal(fs.existsSync(seen[1]), false)

  // A relative path is left to upstream unchanged.
  const relative = await fixes.callTool('eda_export', { action: 'export_bom', path: 'relative/bom.csv' }, {}, upstream)
  assert.equal(seen[2], 'relative/bom.csv')
  assert.equal(relative.path, 'relative/bom.csv')

  // Browser/off-desktop editors return base64 (saved:false); no host copy is attempted.
  let browserArgs
  const browser = await fixes.callTool('eda_export', { action: 'export_bom', path: path.join(root, 'browser.csv') }, {}, async (name, args) => {
    browserArgs = args
    return { ok: true, action: 'export_bom', saved: false, browser: true, warnings: [], fileName: 'b.csv', bytes: 3, mime: 'text/csv', base64: 'YSxi' }
  })
  assert.equal(browser.saved, false)
  assert.equal(browser.base64, 'YSxi')
  assert.equal(browser.path, undefined)
  assert.equal(fs.existsSync(browserArgs.path), false)
  assert.equal(fs.existsSync(path.join(root, 'browser.csv')), false)

  // EDA-side failure reports the user's path, not the internal staging path and cleans up.
  let failedTemp
  const failed = await fixes.callTool('eda_export', { action: 'export_bom', path: path.join(root, 'failed.csv') }, {}, async (name, args) => {
    failedTemp = args.path
    fs.writeFileSync(args.path, 'partial')
    return { isError: true, status: 'error', error: { code: 'SAVE_FAILED', message: `failed to write ${args.path} (simulated EDA failure)` } }
  })
  assert.equal(failed.isError, true)
  assert.equal(failed.error.code, 'SAVE_FAILED')
  assert.match(failed.error.message, /failed\.csv \(simulated EDA failure\)/)
  assert.ok(!failed.error.message.includes(failedTemp))
  assert.equal(fs.existsSync(failedTemp), false)
})

test('add_net_label uses the Source API id and remembers the label identity for later semantic operations', async (t) => {
  const stateDir = makeHome(t, 'dsh-edagw-state-')
  const fixes = makeFixes(stateDir)
  const calls = []
  const upstream = async (name, args) => {
    calls.push({ name, args })
    if (name === 'eda_script') {
      assert.match(args.code, /sch_SourcePrimitiveAttribute/)
      assert.match(args.code, /addNetLabel/)
      assert.match(args.code, /"net":"OSC_IN"/)
      assert.match(args.code, /"x":650/)
      return { __edagw: 'add_net_label', ok: true, primitiveId: LABEL_ID, net: 'OSC_IN', identity: IDENTITY }
    }
    throw new Error(`unexpected upstream fallback: ${name} ${JSON.stringify(args)}`)
  }

  const result = await fixes.callTool('eda_schematic', { action: 'add_net_label', x: '650', y: 550, net: 'OSC_IN' }, {}, upstream)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'eda_script')
  assert.equal(result.ok, true)
  assert.equal(result.action, 'add_net_label')
  assert.equal(result.created, true)
  assert.equal(result.primitiveId, LABEL_ID)
  assert.equal(result.net, 'OSC_IN')
  assert.equal(result.x, 650)
  assert.equal(result.y, 550)
  assert.equal(result.via, 'source')
  assert.equal(result.warnings.length, 1)
  assert.match(result.warnings[0], /without snapping/)
  assert.match(result.warnings[0], /eda_check get_netlist/)

  const registry = JSON.parse(fs.readFileSync(path.join(stateDir, NET_LABEL_REGISTRY_FILE), 'utf8'))
  assert.equal(registry.labels[LABEL_ID].net, 'OSC_IN')
  assert.deepEqual(registry.labels[LABEL_ID].identity, IDENTITY)

  // Upstream's existing delete_primitives accepts this Source id; the wrapper
  // only forgets the registry entry after upstream reports the deletion.
  const deleted = await fixes.callTool('eda_schematic', { action: 'delete_primitives', primitiveIds: [LABEL_ID] }, {}, async (name, args) => {
    assert.equal(name, 'eda_schematic')
    assert.equal(args.action, 'delete_primitives')
    return { ok: true, action: 'delete_primitives', warnings: ['verify'], deleted: [LABEL_ID] }
  })
  assert.deepEqual(deleted.deleted, [LABEL_ID])
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(stateDir, NET_LABEL_REGISTRY_FILE), 'utf8')).labels, {})
})

test('add_net_label falls back to upstream canvas path when Source API is unavailable, with an explicit warning', async (t) => {
  const stateDir = makeHome(t, 'dsh-edagw-state-')
  const fixes = makeFixes(stateDir)
  const calls = []
  const upstream = async (name, args) => {
    calls.push({ name, action: args.action })
    if (name === 'eda_script') return { __edagw: 'add_net_label', ok: false, reason: 'api-unavailable' }
    assert.equal(name, 'eda_schematic')
    assert.equal(args.action, 'add_net_label')
    return { ok: true, action: 'add_net_label', warnings: ['original warning'], created: true, primitiveId: null, net: 'OLD_EDA', x: 10, y: 20 }
  }
  const result = await fixes.callTool('eda_schematic', { action: 'add_net_label', x: 10, y: 20, net: 'OLD_EDA' }, {}, upstream)
  assert.deepEqual(calls, [{ name: 'eda_script', action: 'add_net_label' }, { name: 'eda_schematic', action: 'add_net_label' }])
  assert.equal(result.ok, true)
  assert.equal(result.via, 'canvas')
  assert.equal(result.warnings.length, 2)
  assert.equal(result.warnings[0], 'original warning')
  assert.match(result.warnings[1], /created the label without a primitiveId/)

  // Invalid coordinates are upstream's job: the compatibility path stays out.
  const invalidCalls = []
  const invalid = await fixes.callTool('eda_schematic', { action: 'add_net_label', x: 'not-a-number', y: 20, net: 'N' }, {}, async (name, args) => {
    invalidCalls.push(name)
    return { isError: true, status: 'error', error: { code: 'INVALID_PARAM', message: 'x must be numeric' } }
  })
  assert.deepEqual(invalidCalls, ['eda_schematic'])
  assert.equal(invalid.error.code, 'INVALID_PARAM')
})

test('move_components moves a remembered net label through updateNetLabel and survives a bridge-style restart', async (t) => {
  const stateDir = makeHome(t, 'dsh-edagw-state-')
  const createFixes = makeFixes(stateDir, 'a')
  const created = await createFixes.callTool('eda_schematic', { action: 'add_net_label', x: 100, y: 200, net: 'NRST' }, {}, async (name, args) => {
    assert.equal(name, 'eda_script')
    assert.match(args.code, /addNetLabel/)
    return { __edagw: 'add_net_label', ok: true, primitiveId: LABEL_ID, net: 'NRST', identity: IDENTITY }
  })
  assert.equal(created.primitiveId, LABEL_ID)

  const moveCalls = []
  const moveUpstream = async (name, args) => {
    moveCalls.push({ name, args })
    assert.equal(name, 'eda_script')
    assert.match(args.code, /updateNetLabel/)
    assert.match(args.code, new RegExp(LABEL_ID))
    assert.match(args.code, /project-uuid-1/)
    assert.match(args.code, /"x":320/)
    assert.match(args.code, /"y":240/)
    assert.match(args.code, /"mirror":true/)
    return { __edagw: 'move_net_label', ok: true, primitiveId: LABEL_ID, net: 'NRST' }
  }
  const moved = await createFixes.callTool('eda_schematic', {
    action: 'move_components',
    items: [{ primitiveId: LABEL_ID, x: '320', y: 240, mirror: true }],
  }, {}, moveUpstream)
  assert.equal(moveCalls.length, 1)
  assert.equal(moved.ok, true)
  assert.equal(moved.action, 'move_components')
  assert.equal(moved.moved, 1)
  assert.deepEqual(moved.results, [{ id: LABEL_ID, applied: { x: 320, y: 240, mirror: true }, verify: null, via: 'source' }])
  assert.match(moved.warnings[0], /netlist\/drawing refresh may take about a second/)

  // A fresh runtime instance (as after a gateway restart) reloads identities from stateDir.
  const restarted = makeFixes(stateDir, 'b')
  const secondCalls = []
  const movedAgain = await restarted.callTool('eda_schematic', {
    action: 'move_components',
    items: [{ primitiveId: LABEL_ID, x: 500, y: 600 }],
  }, {}, async (name, args) => {
    secondCalls.push({ name, args })
    assert.match(args.code, /"x":500/)
    assert.match(args.code, /"y":600/)
    assert.match(args.code, /"schematicName":"Schematic1"/)
    return { __edagw: 'move_net_label', ok: true, primitiveId: LABEL_ID, net: 'NRST' }
  })
  assert.equal(secondCalls.length, 1)
  assert.equal(movedAgain.ok, true)
  assert.deepEqual(movedAgain.results[0].applied, { x: 500, y: 600 })
})

test('move_components can combine ordinary components with a Source net label and rejects invalid label moves cleanly', async (t) => {
  const stateDir = makeHome(t, 'dsh-edagw-state-')
  const fixes = makeFixes(stateDir)
  await fixes.callTool('eda_schematic', { action: 'add_net_label', x: 100, y: 200, net: 'SWCLK' }, {}, async () => ({
    __edagw: 'add_net_label', ok: true, primitiveId: LABEL_ID, net: 'SWCLK', identity: IDENTITY,
  }))

  const calls = []
  const upstream = async (name, args) => {
    calls.push({ name, args })
    if (name === 'eda_schematic') {
      assert.equal(args.action, 'move_components')
      assert.deepEqual(args.items, [{ designator: 'R1', x: 50, y: 60 }])
      return { ok: true, action: 'move_components', warnings: [], moved: 1, results: [{ id: 'component-1', applied: { x: 50, y: 60 }, verify: { id: 'component-1' } }] }
    }
    assert.equal(name, 'eda_script')
    assert.match(args.code, /updateNetLabel/)
    return { __edagw: 'move_net_label', ok: true, primitiveId: LABEL_ID, net: 'SWCLK' }
  }
  const mixed = await fixes.callTool('eda_schematic', {
    action: 'move_components',
    items: [{ primitiveId: LABEL_ID, x: 120, y: 220 }, { designator: 'R1', x: 50, y: 60 }],
  }, {}, upstream)
  assert.equal(mixed.ok, true)
  assert.equal(mixed.moved, 2)
  assert.deepEqual(mixed.results.map((item) => item.id), ['component-1', LABEL_ID])
  assert.deepEqual(calls.map((call) => call.name), ['eda_schematic', 'eda_script'])
  assert.equal(mixed.warnings.length, 1)

  // Invalid coordinates are rejected before any component in the batch is moved.
  let called = false
  const invalid = await fixes.callTool('eda_schematic', {
    action: 'move_components',
    items: [{ designator: 'R1', x: 50, y: 60 }, { primitiveId: LABEL_ID, x: 'bad', y: 220 }],
  }, {}, async () => { called = true; return { ok: true } })
  assert.equal(invalid.isError, true)
  assert.equal(invalid.error.code, 'INVALID_PARAM')
  assert.equal(called, false)

  // A Source failure is surfaced as a structured error, not silently ignored.
  const failed = await fixes.callTool('eda_schematic', {
    action: 'move_components',
    items: [{ primitiveId: LABEL_ID, x: 1, y: 2 }],
  }, {}, async () => ({ __edagw: 'move_net_label', ok: false, error: { code: 'PRIMITIVE_NOT_FOUND', message: '网络标签不存在' } }))
  assert.equal(failed.isError, true)
  assert.equal(failed.error.code, 'PRIMITIVE_NOT_FOUND')
  assert.match(failed.error.message, /网络标签不存在/)
})
