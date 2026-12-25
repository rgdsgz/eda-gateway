import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  ROOT_DIR,
  UPSTREAM_RAW,
  applyUpstream,
  checkUpstream,
  fetchUpstreamCommit,
  readManifest,
  sha256Hex,
} from '../scripts/sync-upstream.mjs'
import { readUpstreamInfo } from '../src/upstream.js'

const manifest = readManifest(ROOT_DIR)
const assetBytes = Object.fromEntries(
  Object.entries(manifest.files).map(([localPath]) => [localPath, fs.readFileSync(path.join(ROOT_DIR, localPath))]),
)

function fakeFetch({ version = manifest.version, overrides = {} } = {}) {
  return async (url) => {
    if (url === `${UPSTREAM_RAW}package.json`) return new Response(JSON.stringify({ version }), { status: 200 })
    for (const [localPath, entry] of Object.entries(manifest.files)) {
      if (url === `${UPSTREAM_RAW}${entry.upstreamPath}`) {
        return new Response(overrides[localPath] ?? assetBytes[localPath], { status: 200 })
      }
    }
    throw new Error(`unexpected URL ${url}`)
  }
}

function copyFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-eda-upstream-'))
  fs.mkdirSync(path.join(dir, 'assets'), { recursive: true })
  for (const [localPath, bytes] of Object.entries(assetBytes)) fs.writeFileSync(path.join(dir, localPath), bytes)
  fs.writeFileSync(path.join(dir, 'upstream.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  return dir
}

test('upstream.json pins the shipped vendored files', () => {
  assert.match(manifest.commit, /^[0-9a-f]{40}$/)
  assert.equal(manifest.repository, 'https://github.com/easyeda/eext-run-api-gateway')
  for (const [localPath, entry] of Object.entries(manifest.files)) {
    assert.equal(sha256Hex(assetBytes[localPath]), entry.sha256, localPath)
  }
  const info = readUpstreamInfo()
  assert.equal(info.version, manifest.version)
  assert.equal(info.commit, manifest.commit)
  assert.equal(readUpstreamInfo(path.join(os.tmpdir(), 'no-such-upstream-file.json')), null)
})

test('checkUpstream reports up to date when upstream matches vendored files', async () => {
  const state = await checkUpstream({ rootDir: ROOT_DIR, fetchImpl: fakeFetch() })
  assert.equal(state.upToDate, true)
  assert.deepEqual(state.changedFiles, [])
  assert.equal(state.versionChanged, false)
  assert.deepEqual(state.localDrift, [])
})

test('checkUpstream detects changed files and version changes', async () => {
  const state = await checkUpstream({
    rootDir: ROOT_DIR,
    fetchImpl: fakeFetch({ version: '9.9.9', overrides: { 'assets/bridge.mjs': Buffer.from('new bridge\n') } }),
  })
  assert.equal(state.upToDate, false)
  assert.equal(state.versionChanged, true)
  assert.deepEqual(state.changedFiles, ['assets/bridge.mjs'])
  assert.equal(state.files['assets/bridge.mjs'].sha256, sha256Hex('new bridge\n'))
})

test('applyUpstream rewrites changed files and upstream.json', async () => {
  const dir = copyFixture()
  try {
    const state = await checkUpstream({
      rootDir: dir,
      fetchImpl: fakeFetch({ version: '2.0.5', overrides: { 'assets/bridge.mjs': Buffer.from('new bridge\n') } }),
    })
    assert.equal(state.localDrift.length, 0)
    const next = applyUpstream(state, { commit: 'a'.repeat(40) })
    assert.equal(fs.readFileSync(path.join(dir, 'assets/bridge.mjs'), 'utf8'), 'new bridge\n')
    assert.equal(next.version, '2.0.5')
    assert.equal(next.commit, 'a'.repeat(40))
    assert.equal(next.files['assets/bridge.mjs'].sha256, sha256Hex('new bridge\n'))
    assert.equal(next.files['assets/AGENT-SKILL.md'].sha256, manifest.files['assets/AGENT-SKILL.md'].sha256)
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'upstream.json'), 'utf8')), next)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('applyUpstream refuses to overwrite a locally modified vendored file', async () => {
  const dir = copyFixture()
  try {
    fs.appendFileSync(path.join(dir, 'assets/bridge.mjs'), '\n// local edit\n')
    const state = await checkUpstream({ rootDir: dir, fetchImpl: fakeFetch() })
    assert.deepEqual(state.localDrift, ['assets/bridge.mjs'])
    assert.equal(state.upToDate, false)
    assert.throws(() => applyUpstream(state, { commit: 'b'.repeat(40) }), /locally modified vendored files/)
    assert.ok(fs.readFileSync(path.join(dir, 'assets/bridge.mjs'), 'utf8').includes('// local edit'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('fetchUpstreamCommit reads sha and reports HTTP failures', async () => {
  const sha = await fetchUpstreamCommit(async () => new Response(JSON.stringify({ sha: 'c'.repeat(40) }), { status: 200 }))
  assert.equal(sha, 'c'.repeat(40))
  await assert.rejects(fetchUpstreamCommit(async () => ({ ok: false, status: 403 })), /HTTP 403/)
})
