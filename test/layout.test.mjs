import assert from 'node:assert/strict'
import test from 'node:test'

// client.js is a browser entry (it registers itself with window.__ModuleLoader__).
// Capture the module definition with a tiny loader stub so the pure layout helpers
// can be exercised directly in Node.
let definition
const previousWindow = globalThis.window
globalThis.window = { __ModuleLoader__: { load(value) { definition = value } } }
try {
  await import('../client.js?layout-tests')
} finally {
  if (previousWindow === undefined) delete globalThis.window
  else globalThis.window = previousWindow
}
const reactStub = { createElement() {}, useState() {}, useEffect() {}, useCallback() {}, useRef() {} }
const plugin = definition.factory((name) => {
  if (name === 'react') return reactStub
  throw new Error(`unexpected client dependency: ${name}`)
})
const { defaultRect, clampRect, moveRect, resizeRect, parseStoredRect } = plugin.__layout
const viewport = { width: 1680, height: 1003 }

test('default panel is 600x720 at the top-right of the DSH viewport', () => {
  assert.deepEqual(defaultRect(viewport), { x: 1064, y: 76, width: 600, height: 720 })
})

test('a saved panel outside a smaller viewport is pulled back inside without resizing it', () => {
  const saved = { x: 1064, y: 600, width: 600, height: 720 }
  assert.deepEqual(clampRect(saved, { width: 1200, height: 800 }), { x: 592, y: 72, width: 600, height: 720 })
})

test('the panel shrinks to fit a viewport smaller than its preferred size or minimum', () => {
  const saved = { x: 0, y: 0, width: 600, height: 720 }
  assert.deepEqual(clampRect(saved, { width: 500, height: 400 }), { x: 8, y: 48, width: 484, height: 344 })
  assert.deepEqual(clampRect(saved, { width: 0, height: 0 }), { x: 8, y: 48, width: 0, height: 0 })
})

test('moving the panel keeps its size and clamps every edge, leaving room for the DSH titlebar', () => {
  const rect = { x: 500, y: 120, width: 600, height: 500 }
  assert.deepEqual(moveRect(rect, 40, 30, viewport), { x: 540, y: 150, width: 600, height: 500 })
  assert.deepEqual(moveRect(rect, -10000, -10000, viewport), { x: 8, y: 48, width: 600, height: 500 })
  assert.deepEqual(moveRect(rect, 10000, 10000, viewport), { x: 1072, y: 495, width: 600, height: 500 })
})

test('east/south resize stops at the viewport edge and at the minimum size', () => {
  const rect = { x: 100, y: 100, width: 600, height: 500 }
  assert.deepEqual(resizeRect(rect, 'se', 10000, 10000, viewport), { x: 100, y: 100, width: 1572, height: 895 })
  assert.deepEqual(resizeRect(rect, 'se', -10000, -10000, viewport), { x: 100, y: 100, width: 420, height: 320 })
})

test('west/north resize moves the opposite edge while keeping the anchored edges fixed', () => {
  const rect = { x: 500, y: 200, width: 600, height: 500 }
  assert.deepEqual(resizeRect(rect, 'nw', -50, -40, viewport), { x: 450, y: 160, width: 650, height: 540 })
  assert.deepEqual(resizeRect(rect, 'nw', -10000, -10000, viewport), { x: 8, y: 48, width: 1092, height: 652 })
  assert.deepEqual(resizeRect(rect, 'nw', 10000, 10000, viewport), { x: 680, y: 380, width: 420, height: 320 })
})

test('resize handles cannot move outside the viewport on any edge', () => {
  const rect = { x: 300, y: 200, width: 600, height: 500 }
  assert.deepEqual(resizeRect(rect, 'w', 10000, 0, viewport), { x: 480, y: 200, width: 420, height: 500 })
  assert.deepEqual(resizeRect(rect, 'n', 0, 10000, viewport), { x: 300, y: 380, width: 600, height: 320 })
  assert.deepEqual(resizeRect(rect, 's', 0, 10000, viewport), { x: 300, y: 200, width: 600, height: 795 })
  assert.deepEqual(resizeRect(rect, 'e', 10000, 0, viewport), { x: 300, y: 200, width: 1372, height: 500 })
})

test('unknown resize directions and invalid rectangles are normalized safely', () => {
  const rect = { x: 100, y: 100, width: 600, height: 500 }
  assert.deepEqual(resizeRect(rect, 'diagonal', 50, 50, viewport), rect)
  assert.deepEqual(clampRect({ x: NaN, y: 100, width: 600, height: 500 }, viewport), {
    x: 1064,
    y: 76,
    width: 600,
    height: 720,
  })
})

test('stored panel geometry is accepted only when all four values are finite and positive', () => {
  assert.deepEqual(parseStoredRect('{"x":10,"y":20,"width":500,"height":600}'), {
    x: 10,
    y: 20,
    width: 500,
    height: 600,
  })
  for (const raw of [null, '', 'not-json', '{}', '{"x":1,"y":2,"width":0,"height":300}', '{"x":1,"y":2,"width":"300","height":300}']) {
    assert.equal(parseStoredRect(raw), null)
  }
})
