#!/usr/bin/env node
/**
 * Check or apply updates to the files vendored from
 * easyeda/eext-run-api-gateway.
 *
 * The upstream repository has no releases feed we can rely on: tags lag and
 * /v1/health reports the bridge protocol version, not the release. This
 * script compares the actual vendored file contents and upstream
 * package.json's version instead.
 *
 *   node scripts/sync-upstream.mjs --check   # exit 0: current, 1: update, 2: error
 *   node scripts/sync-upstream.mjs --apply   # rewrite assets/ + upstream.json
 */
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const UPSTREAM_RAW = 'https://raw.githubusercontent.com/easyeda/eext-run-api-gateway/HEAD/'
export const UPSTREAM_COMMIT_API = 'https://api.github.com/repos/easyeda/eext-run-api-gateway/commits/HEAD'
const REQUEST_HEADERS = {
  'User-Agent': 'dsh-eda-gateway-sync',
  Accept: 'application/vnd.github+json',
}

export function sha256Hex(value) {
  return createHash('sha256').update(value).digest('hex')
}

export function readManifest(rootDir = ROOT_DIR) {
  const file = path.join(rootDir, 'upstream.json')
  const manifest = JSON.parse(readFileSync(file, 'utf8'))
  if (!manifest || typeof manifest.version !== 'string' || !manifest.files || typeof manifest.files !== 'object') {
    throw new Error(`invalid upstream manifest: ${file}`)
  }
  for (const [localPath, entry] of Object.entries(manifest.files)) {
    if (!entry || typeof entry.upstreamPath !== 'string' || typeof entry.sha256 !== 'string') {
      throw new Error(`invalid upstream manifest entry: ${localPath}`)
    }
  }
  return manifest
}

async function fetchBytes(url, fetchImpl) {
  let response
  try {
    response = await fetchImpl(url, { headers: REQUEST_HEADERS })
  } catch (error) {
    throw new Error(`GET ${url} failed: ${error?.message ?? error}`, { cause: error })
  }
  if (!response?.ok) throw new Error(`GET ${url} -> HTTP ${response?.status ?? 'error'}`)
  return Buffer.from(await response.arrayBuffer())
}

/**
 * Local vendored files whose SHA-256 no longer matches upstream.json.
 * Empty when everything is pristine.
 */
export function findLocalDrift(rootDir, manifest) {
  const drift = []
  for (const [localPath, entry] of Object.entries(manifest.files)) {
    try {
      const actual = sha256Hex(readFileSync(path.join(rootDir, localPath)))
      if (actual !== entry.sha256) drift.push(localPath)
    } catch {
      drift.push(localPath)
    }
  }
  return drift
}

/**
 * Fetch upstream package.json and every vendored file, then compare.
 * Network access is injectable so tests never touch the internet.
 */
export async function checkUpstream({ rootDir = ROOT_DIR, fetchImpl = fetch } = {}) {
  const manifest = readManifest(rootDir)
  const packageBytes = await fetchBytes(`${UPSTREAM_RAW}package.json`, fetchImpl)
  let remoteVersion
  try {
    remoteVersion = JSON.parse(packageBytes.toString('utf8')).version
  } catch {
    throw new Error('upstream package.json is not valid JSON')
  }
  if (typeof remoteVersion !== 'string' || !remoteVersion) throw new Error('upstream package.json has no version')

  const files = {}
  const changedFiles = []
  for (const [localPath, entry] of Object.entries(manifest.files)) {
    const bytes = await fetchBytes(`${UPSTREAM_RAW}${entry.upstreamPath}`, fetchImpl)
    const sha256 = sha256Hex(bytes)
    files[localPath] = { bytes, sha256 }
    if (sha256 !== entry.sha256) changedFiles.push(localPath)
  }
  const versionChanged = remoteVersion !== manifest.version
  const localDrift = findLocalDrift(rootDir, manifest)
  return {
    rootDir,
    manifest,
    remoteVersion,
    files,
    changedFiles,
    versionChanged,
    localDrift,
    upToDate: changedFiles.length === 0 && !versionChanged && localDrift.length === 0,
  }
}

/** Commit SHA of the upstream HEAD (the content we just fetched). */
export async function fetchUpstreamCommit(fetchImpl = fetch) {
  const response = await fetchImpl(UPSTREAM_COMMIT_API, { headers: REQUEST_HEADERS })
  if (!response?.ok) throw new Error(`GET ${UPSTREAM_COMMIT_API} -> HTTP ${response?.status ?? 'error'}`)
  const data = await response.json()
  if (!data?.sha) throw new Error('upstream commit API returned no sha')
  return data.sha
}

/**
 * Write changed vendored files and the refreshed manifest.
 * Files are replaced through a temp file in the same directory.
 */
export function applyUpstream(state, { commit } = {}) {
  if (state.localDrift.length > 0) {
    throw new Error(`refusing to overwrite locally modified vendored files: ${state.localDrift.join(', ')}`)
  }
  const { rootDir, manifest, files } = state
  for (const localPath of state.changedFiles) {
    const target = path.join(rootDir, localPath)
    const temp = `${target}.tmp-sync`
    writeFileSync(temp, files[localPath].bytes)
    renameSync(temp, target)
  }
  const nextFiles = {}
  for (const [localPath, entry] of Object.entries(manifest.files)) {
    nextFiles[localPath] = { upstreamPath: entry.upstreamPath, sha256: files[localPath].sha256 }
  }
  const next = {
    ...manifest,
    version: state.remoteVersion,
    commit: commit ?? manifest.commit,
    files: nextFiles,
  }
  writeFileSync(path.join(rootDir, 'upstream.json'), `${JSON.stringify(next, null, 2)}\n`)
  return next
}

function usage() {
  console.log('Usage: node scripts/sync-upstream.mjs <--check|--apply>')
  console.log('  --check   compare upstream HEAD with upstream.json (exit 1 when updates exist)')
  console.log('  --apply   rewrite assets/ and upstream.json from upstream HEAD')
}

async function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.includes('-h') || argv.length === 0) {
    usage()
    return argv.length === 0 ? 2 : 0
  }
  const check = argv.includes('--check')
  const apply = argv.includes('--apply')
  if (check === apply) {
    console.error('pass exactly one of --check / --apply')
    usage()
    return 2
  }
  try {
    const state = await checkUpstream()
    console.log(`recorded: v${state.manifest.version} (${String(state.manifest.commit).slice(0, 8)})`)
    console.log(`upstream: v${state.remoteVersion} (HEAD)`)
    if (state.localDrift.length > 0) {
      console.log(`local drift: ${state.localDrift.join(', ')}`)
    }
    if (state.upToDate) {
      console.log('up to date: vendored files and upstream.json match upstream HEAD')
      return 0
    }
    if (state.versionChanged) console.log(`version: ${state.manifest.version} -> ${state.remoteVersion}`)
    for (const file of state.changedFiles) console.log(`changed: ${file}`)
    if (!apply) return 1

    const commit = await fetchUpstreamCommit()
    const next = applyUpstream(state, { commit })
    console.log(`applied: upstream v${next.version} @ ${String(next.commit).slice(0, 8)}`)
    console.log('next: npm test, review the diff, update CHANGELOG.md, then release (docs/RELEASING.md)')
    return 0
  } catch (error) {
    console.error(`sync-upstream: ${error?.message ?? error}`)
    return 2
  }
}

const invokedPath = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : ''
if (invokedPath === import.meta.url) {
  process.exitCode = await main()
}
