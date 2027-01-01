# EasyEDA Gateway (JLCEDA Pro)

Connect a local **Run API Gateway** to DeepSeek Harness without hand-writing MCP config or copying skill files. After installing the plugin, DSH can drive JLCEDA / EasyEDA Pro with the bundled tools and skill.

## What it does

1. **Discovers** a running gateway in the state directory (default `%LOCALAPPDATA%\easyeda-gateway`) via `endpoint.json`, then the `49800–49809` range, using `/v1/health`.
2. **Starts on demand**: `autoStart` defaults to `false`, so when nothing answers the plugin does not spawn a process; it enters the waiting-to-start state and you click **启动网关** in the **EDA 监测** panel when needed. Only when `autoStart: true` is set explicitly does plugin startup copy the bundled `bridge.mjs` into the state directory, run it with DSH's own Node runtime (no separate Node install) and wait for readiness. A gateway already started by another client is always reused.
3. **Registers MCP**: reads the agent token from `tokens.json` and registers a `streamable-http` MCP server named `easyeda-gateway` at `http://127.0.0.1:<port>/mcp`.
4. **Registers a skill**: exposes the packaged `AGENT-SKILL.md` as the DSH runtime skill `easyeda-gateway-dsh`. It stays inside DSH — `~/.claude/skills` and Claude's config are untouched.
5. **Diagnoses**: `eda_gateway_status` reports phase, gateway mode/PID, EDA connection, MCP state and hints; `{ "retry": true }` probes and registers again.
6. **Developer tools and gateway lifecycle**: registers an **EDA 监测** button in the conversation header that opens a live floating window for gateway, EDA windows, activity and bridge logs. Drag the title bar to move it, drag any edge or corner to resize it in eight directions (minimum 420 × 320), and double-click the title bar to reset it. Its rectangle is kept in localStorage and clamped to the DSH viewport with a title-bar safe area on move, resize and window resize; below 580 px it switches to a compact layout. With the default on-demand policy and no running gateway, the panel shows **网关未启动 / 等待启动** and nothing is spawned; only **启动网关** launches the bundled bridge and registers MCP, while **重试连接** only re-discovers and reuses an existing gateway. The footer can **stop the gateway** after a two-step confirmation: stopping first verifies that the process command line references the `bridge.mjs` in the configured state directory, sends `SIGTERM`, waits for exit and for the port to stop answering, then unregisters MCP and enters `stopped`. Tokens, config and logs are kept so the gateway can be started again from the panel. Data comes from a host-side, auth-protected same-origin route; no token reaches the browser. Upstream accepts only a paired panel token for `/v1/activity` and `/v1/logs`, so the host reads one from `tokens.json` for those operator calls only; the agent token stays reserved for `/v1/status` and MCP, and neither token appears in the diagnostic report, snapshot or logs. Only schedulable EDA windows (`consumer === true`) are listed and counted; operator transports such as the extension's status panel (`consumer: false`) are excluded.

## After installation

- 13 MCP tools: `mcp__easyeda-gateway__eda_context`, `eda_api`, `eda_project`, `eda_library`, `eda_call`, `eda_script`, `eda_pcb`, `eda_schematic`, `eda_check`, `eda_export`, `eda_task`, `eda_view`, `eda_order` (prefixed with `mcp__<serverName>__`).
- Skill `easyeda-gateway-dsh` (DSH lets a nearer skill scope shadow a global skill of the same name; the DSH-specific name avoids being hidden by a Claude Code / Skills Manager `easyeda-gateway` entry).
- Tool `eda_gateway_status`.
- The conversation-header **EDA 监测** button and a draggable, resizable live floating window (overview / activity / logs, 2 s polling; refresh, retry, start gateway and confirmed stop gateway; remembers its rectangle and clamps itself when the DSH window shrinks).

## Multiple windows (bundled upstream 2.1.1)

When several EDA windows are open, `/v1/status` lists them all. MCP tools accept an optional `window` target (client id, project name or project UUID); with a single window it can be omitted. While one window is running a task, new tasks queue instead of failing the whole gateway.

## Trusted EDA origin (0.5.5)

Bundled upstream 2.1.1 adds support for private or custom-domain EDA pages: put `"edaOrigin": "https://eda.example.com"` (with scheme) in `%LOCALAPPDATA%\easyeda-gateway\config.json` and pages from that origin are trusted like public cloud sites, so they can auto-pair without typing the pairing code. Upstream reads the value from the service package's own `config.json` and removes it from the merged runtime config at startup. Because this plugin deploys `bridge.mjs` directly inside the state directory, the 0.5.5 deployed copy keeps that field whenever it saves the config, so the custom origin survives restarts. With no value set, behaviour is unchanged.

Gateways started by the plugin (manually from the panel, or automatically when `autoStart: true`) default to `EASYEDA_GATEWAY_NO_CLIPBOARD=1`, so the pairing code is no longer written to the system clipboard; it remains available through `eda_gateway_status` or the local `/v1/health` endpoint. Set `EASYEDA_GATEWAY_NO_CLIPBOARD=0` before starting the plugin process to restore the upstream default.

## Host-side compatibility fixes (0.5.1)

The bundled [`assets/bridge.mjs`](../assets/bridge.mjs) stays byte-for-byte upstream. A gateway started by this plugin deploys a copy in its state directory with a short bootstrap appended and `bridge-runtime.mjs` beside it. The Node host then works around two upstream problems. A gateway already started by another agent keeps its old behaviour until it is stopped and started again from the **EDA 监测** panel.

- **Writes to workspace paths such as `D:\...`**: for `eda_export`, the screenshot/render actions of `eda_view`, and `eda_library.render_entry` with an absolute `path`, EDA writes to a host-provided staging file; the host then copies the finished file to the requested path and removes the staging file. Success keeps `saved: true` and reports the original `path`, `bytes`, `hostStaged: true` and a transfer warning. An existing destination without `overwrite: true` returns `SAVE_FAILED`; with it, the target is replaced. Calls without a path and the browser base64 contract are unchanged.
- **Manageable net labels**: `eda_schematic add_net_label` now goes through EDA's Source API `sch_SourcePrimitiveAttribute.addNetLabel` and returns a real `primitiveId` (`via: "source"`). The id, project/schematic/page identity and net are persisted in `bridge-net-labels.json` in the gateway state directory, so the label remains addressable after a gateway restart. Source placement does not snap: make the label touch the wire or pin endpoint and confirm connectivity with `get_netlist`.
- **Move and delete**: `eda_schematic move_components` accepts `{ primitiveId, x, y, rotation?, mirror? }` for tracked label ids in `items`, alone or mixed with component items. Label updates use the Source `updateNetLabel` API and return `via: "source"` with `verify: null` because they are asynchronous; wait/save and confirm with the netlist or a screenshot. The existing `delete_primitives` works with the returned id and removes its registry entry. When the Source API is unavailable on an older EDA build, the bridge falls back to the canvas API and warns that the new id is not targetable.

## Updating

Install the `dsh-eda-gateway` npm package. Its **Plugins → Installed → dsh-eda-gateway → Versions** section then offers newer releases to install; DSH's plugin manager performs the update. Copies installed from a local path, Git or a tarball do not get that section, and the plugin never checks for updates by itself. The bundled upstream assets have followed upstream since 0.3.0 (currently `eext-run-api-gateway` 2.1.1); since 0.5.1 the plugin-managed deployed copy also carries the host-side compatibility fixes above.

## Before you start

- Windows 10/11, DSH 0.3.x (≥ 0.3.0-rc.5) or 0.4.x (≥ 0.4.0-rc.2; 0.5.3 verified on 0.4.0-rc.2).
- The **Run API Gateway** extension installed in JLCEDA / EasyEDA Pro.
- Open the Run API Gateway panel in EDA and turn the bridge on. Keep the panel open: closing it disconnects the extension. Until then DSH tools return `EDA_NOT_CONNECTED`.

## Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `gatewayHome` | `%LOCALAPPDATA%\easyeda-gateway` | Gateway state directory (`endpoint.json`, `tokens.json`, `config.json`). Falls back to `EASYEDA_GATEWAY_HOME`. |
| `serverName` | `easyeda-gateway` | MCP server name; tools become `mcp__<serverName>__*`. |
| `portRange` | `[49800, 49809]` | Loopback port range used for discovery and startup. |
| `autoStart` | `false` | Start the bundled bridge during plugin startup when no gateway answers. The default `false` is on-demand: the panel shows waiting-to-start and **启动网关** starts it explicitly; set `true` to restore the old behaviour. An existing gateway is always reused. |
| `probeTimeoutMs` | `1500` | Per-probe health timeout. |
| `startupTimeoutMs` | `15000` | Wait for readiness after starting a gateway (manual on-demand start or `autoStart: true`). |
| `toolCallTimeoutMs` | `630000` | DSH MCP client timeout per tool call (max `3600000`); the upstream `eda_pcb` task limit is `600000`. |
| `toolLoading` | `eager` | `eager` or `on-demand`. |

Long-running `eda_pcb` operations (such as autorouting) can take up to 600 seconds. The DSH MCP client's default 60-second timeout produces `REQUEST_TIMEOUT` / `MCP_TIMEOUT`; while EDA is busy the next call may then show `EDA_NOT_CONNECTED`. Since 0.2.3 the plugin defaults `toolCallTimeoutMs` to 630000. After a timeout do not retry a write immediately: check the real EDA state first.

## Sharing the gateway with other agents

The default state directory is the upstream Run API Gateway default. If Claude Code or another client already runs a gateway there, DSH attaches to it (`mode: attached`) instead of starting a second one and it can be inspected or stopped from the **EDA 监测** panel. If none is running, the default on-demand policy (`autoStart: false`) does not spawn anything; click **启动网关** in the panel to start the bundled bridge explicitly (`mode: spawned`). Only `autoStart: true` restores automatic startup during DSH plugin startup. Disabling or uninstalling the plugin does not kill the gateway process. Only an explicit, twice-confirmed **终止网关** in the EDA monitoring panel stops the local gateway for the configured `gatewayHome`, after verifying its command line; confirm first if other agents share that gateway.

The EDA extension connects to only one gateway at a time. Do not run two gateways on the same range expecting both to receive EDA tasks. To use a fully separate state directory, set `gatewayHome`, stop the other gateway, and remember the extension will connect to whichever gateway it discovers first (`lastPort`, then the lowest responsive port).

## Troubleshooting

Call `eda_gateway_status` first and look at `phase`, `eda.connected`, `lastError`, `upstream` and `hints`.

- `EDA_NOT_CONNECTED` — open the Run API Gateway panel in EDA and turn the bridge on; keep the panel open.
- `EDA_GATEWAY_NO_TOKEN` / `EDA_GATEWAY_UNAUTHORIZED` — the stored token is missing or invalid; re-pair in EDA (turn the bridge on again).
- `EDA_GATEWAY_UNAVAILABLE` — a gateway had to be started but none was reusable and startup/connection failed; check the port, `gatewayHome`, and run `node bridge.mjs` manually to see its error. With the default on-demand policy and no running gateway this is not an error: `phase` stays `idle` (waiting to start).
- `EDA_GATEWAY_MCP_REGISTER_FAILED` — DSH-side registration failed; usually a server-name collision, so change `serverName`.
- `EDA_GATEWAY_NOT_MANAGED` — no trustworthy gateway endpoint exists in the state directory; nothing was stopped.
- `EDA_GATEWAY_STOP_UNVERIFIED` — the process is alive, but its command line could not be confirmed to reference `bridge.mjs` in the configured state directory, so no signal was sent. On Windows the PowerShell/CIM query gets a 15 s budget per attempt and is retried once on a timeout, spawn error or non-zero exit before giving up; a clean query with no output (process gone) is not retried.
- `EDA_GATEWAY_STOP_TIMEOUT` / `EDA_GATEWAY_STOP_FAILED` — waiting for exit timed out or the signal could not be delivered.
- `EDA_GATEWAY_STOP_PORT_BUSY` — the gateway process exited but the port still answers `/v1/health`. MCP is unregistered, the phase is `failed`, and `lastError.gatewayGone` is `true`.

With the default on-demand policy and no reusable gateway, `phase` is `idle` (waiting to start) and nothing is spawned automatically. The panel's **启动网关** / **终止网关** buttons move `phase` through `starting` / `stopping` to `ready` / `stopped`; `failed` reports the control error and hints. `eda_gateway_status({ "retry": true })` re-discovers and reuses a running gateway; only `autoStart: true` lets it spawn when none is found (so while `stopped`, `retry` starts the gateway again only in that opt-in mode; with the default on-demand policy click **启动网关**). Stopping affects only the local gateway process, not the EDA extension panel; the extension reconnects after the gateway is restarted.
