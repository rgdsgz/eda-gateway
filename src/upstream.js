/**
 * Information about the vendored upstream files (assets/bridge.mjs and
 * assets/AGENT-SKILL.md), read from upstream.json at runtime so the
 * diagnostic tool can show which upstream release this plugin bundles.
 */
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

export const UPSTREAM_FILE = fileURLToPath(new URL('../upstream.json', import.meta.url))

/**
 * Never throws: a missing/corrupt upstream.json must not stop the plugin.
 * @param {string} [file]
 * @returns {{ version: string | null, commit: string | null, repository: string | null, files: string[] } | null}
 */
export function readUpstreamInfo(file = UPSTREAM_FILE) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    return {
      version: typeof data?.version === 'string' ? data.version : null,
      commit: typeof data?.commit === 'string' ? data.commit : null,
      repository: typeof data?.repository === 'string' ? data.repository : null,
      files: data?.files && typeof data.files === 'object' ? Object.keys(data.files) : [],
    }
  } catch {
    return null
  }
}
