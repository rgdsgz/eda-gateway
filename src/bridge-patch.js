import { BRIDGE_HOST_FIX_VERSION } from './bridge-runtime.js'

export const BRIDGE_PATCH_MARKER = `/* dsh-eda-gateway host compatibility fixes v${BRIDGE_HOST_FIX_VERSION} */`
const UPSTREAM_CALL_TOOL = 'async function callTool(name, toolArgs, ctx) {'
const PATCHED_CALL_TOOL = 'async function __edagwUpstreamCallTool(name, toolArgs, ctx) {'
const UPSTREAM_SAVE_CONFIG = "\tsafe(() => atomicWrite(path.join(APP_DIR, 'config.json'), JSON.stringify(config, null, 2)));"
const PATCHED_SAVE_CONFIG = [
  '\t// dsh-eda-gateway: PKG_DIR === APP_DIR here, so keep the package-level',
  '\t// edaOrigin trust setting that upstream strips from the merged config.',
  '\tconst __edagwConfig = { ...config };',
  '\tconst __edagwOrigin = readJsonFile(PKG_CONFIG_FILE, {})?.edaOrigin;',
  "\tif (typeof __edagwOrigin === 'string' && __edagwOrigin) __edagwConfig.edaOrigin = __edagwOrigin;",
  "\tsafe(() => atomicWrite(path.join(APP_DIR, 'config.json'), JSON.stringify(__edagwConfig, null, 2)));",
].join('\n')

/**
 * Turn the pristine upstream bridge source into the DSH-deployed copy.
 *
 * Only the deployed copy (gatewayHome/bridge.mjs) is patched; assets/bridge.mjs
 * stays byte-identical to upstream. The renamed upstream function remains the
 * fallback for every tool/action not explicitly intercepted by bridge-runtime.
 */
export function applyBridgePatch(source) {
  const text = String(source)
  if (text.includes(BRIDGE_PATCH_MARKER)) return text
  if (!text.includes(UPSTREAM_CALL_TOOL)) {
    throw new Error('cannot apply dsh-eda-gateway host compatibility patch: upstream callTool(name, toolArgs, ctx) signature not found')
  }
  const saveConfigOccurrences = text.split(UPSTREAM_SAVE_CONFIG).length - 1
  if (saveConfigOccurrences !== 1) {
    throw new Error(`cannot apply dsh-eda-gateway host compatibility patch: upstream saveConfig() atomicWrite(config.json) line not found (expected once, found ${saveConfigOccurrences})`)
  }
  // v2.1.1 reads `edaOrigin` from the package config (PKG_CONFIG_FILE) and
  // strips it from the merged runtime config before saveConfig() writes
  // APP_DIR/config.json. Unlike a normal service-package install, the plugin
  // deploys bridge.mjs inside gatewayHome itself, so PKG_DIR === APP_DIR and
  // every startup would erase the user's trusted EDA origin. Persist the
  // package-level value on each save to keep that trust setting stable.
  const patched = text.replace(UPSTREAM_CALL_TOOL, PATCHED_CALL_TOOL).replace(UPSTREAM_SAVE_CONFIG, PATCHED_SAVE_CONFIG)
  return `${patched}

${BRIDGE_PATCH_MARKER}
import { createBridgeHostFixes } from './bridge-runtime.mjs';
const __edagwHostFixes = createBridgeHostFixes({ fs, path, os, stateDir: DIRS.app, uid });
async function callTool(name, toolArgs, ctx) {
	return __edagwHostFixes.callTool(name, toolArgs, ctx, __edagwUpstreamCallTool);
}
`
}
