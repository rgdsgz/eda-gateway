import { BRIDGE_HOST_FIX_VERSION } from './bridge-runtime.js'

export const BRIDGE_PATCH_MARKER = `/* dsh-eda-gateway host compatibility fixes v${BRIDGE_HOST_FIX_VERSION} */`
const UPSTREAM_CALL_TOOL = 'async function callTool(name, toolArgs, ctx) {'
const PATCHED_CALL_TOOL = 'async function __edagwUpstreamCallTool(name, toolArgs, ctx) {'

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
  const patched = text.replace(UPSTREAM_CALL_TOOL, PATCHED_CALL_TOOL)
  return `${patched}

${BRIDGE_PATCH_MARKER}
import { createBridgeHostFixes } from './bridge-runtime.mjs';
const __edagwHostFixes = createBridgeHostFixes({ fs, path, os, stateDir: DIRS.app, uid });
async function callTool(name, toolArgs, ctx) {
	return __edagwHostFixes.callTool(name, toolArgs, ctx, __edagwUpstreamCallTool);
}
`
}
