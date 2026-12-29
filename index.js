/**
 * DeepSeek Harness host entry for the dsh-eda-gateway bundle.
 *
 * Registers:
 *  - an MCP server entry (streamable-http) pointing at the local
 *    easyeda-gateway bridge, exposing the 13 mcp__<serverName>__eda_* tools;
 *  - the bundled "easyeda-gateway-dsh" skill (DSH-only, never ~/.claude/skills);
 *  - the "eda_gateway_status" diagnostic tool;
 *  - a protected same-origin HTTP route backing the in-DSH developer tools.
 */
import { createGatewayPlugin } from './src/plugin.js'

export const name = 'eda-gateway'
export const inject = ['mcpManager', 'skills', 'tools', 'webServer']

export function apply(ctx, config = {}) {
  const plugin = createGatewayPlugin(ctx, config)
  plugin.install()

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => plugin.dispose(), 'eda-gateway.connection')
  } else if (typeof ctx.on === 'function') {
    ctx.on('dispose', () => plugin.dispose())
  }

  // Discovery can take seconds (spawning the bridge, waiting for health).
  // Do not block DSH startup on it: the diagnostic tool is already registered.
  void plugin.start()
}
