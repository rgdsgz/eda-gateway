# Changelog

All notable changes to `dsh-eda-gateway` are documented here. The format is
based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
versions follow [Semantic Versioning](https://semver.org/).

## [0.5.8] - 2027-01-01

### Changed

- **The EDA gateway now starts on demand by default.** `autoStart` defaults
  to `false`: plugin startup still discovers and reuses an already running
  `easyeda-gateway` (and lets the EDA monitoring panel manage it), but when
  none is running it enters a waiting `idle` state instead of spawning the
  bundled bridge. Starting is explicit via the panel's **启动网关** button;
  set `autoStart: true` in the plugin config to restore automatic startup.
  `eda_gateway_status` and the panel explain the waiting state, and retry
  only re-discovers/reuses an existing gateway under the default policy.

## [0.5.5] - 2026-12-31

### Changed

- **Synced upstream `eext-run-api-gateway` from v2.1.0 to v2.1.1**
  (`05b37ad1` → `3a42dc1f`). `assets/bridge.mjs` is updated and
  `assets/AGENT-SKILL.md` is unchanged. Upstream 2.1.1 adds a trusted
  custom EDA origin (`edaOrigin` config, auto-pair for private deployments),
  checks external-interaction permission with inline text after a failed
  connection instead of requesting the enterprise home page (which could
  trigger an SSO login), shows "not
  allowed" instead of "not connected" when external interaction is off,
  and merges PR #12 (status/settings panels no longer swallow **Esc**, so
  Alt+N measure/routing can be cancelled with Esc and Esc on the title bar
  no longer closes the panel by mistake). The browser-side parts of those
  upstream changes live in the EDA extension and reach users through the
  extension update; the plugin only bundles the bridge and agent skill.
- Gateways started in the background by the plugin now set
  `EASYEDA_GATEWAY_NO_CLIPBOARD=1`, so auto-start no longer overwrites the
  user's clipboard with the pairing code. The code is still shown by
  `eda_gateway_status`; set `EASYEDA_GATEWAY_NO_CLIPBOARD=0` in the plugin
  process environment to restore upstream behaviour. `spawnBridge()` now
  accepts an injectable `spawnImpl` for tests.

### Fixed

- **Custom `edaOrigin` is preserved across gateway restarts.** Upstream
  2.1.1 reads `edaOrigin` from the service package's `config.json` and
  strips it from the merged config before `saveConfig()` writes
  `APP_DIR/config.json`. Because the plugin deploys `bridge.mjs` directly
  in `gatewayHome` (`PKG_DIR === APP_DIR`), the first startup would erase
  the value from the same file. The deployed copy produced by
  `applyBridgePatch()` now re-applies the package-level `edaOrigin` on
  every config save; the vendored `assets/bridge.mjs` stays upstream
  pristine. The patch version marker is now 0.5.5 and patch application
  fails loudly if the upstream `saveConfig()` anchor is missing or no
  longer unique.

### Verified

- `npm test`: 73/73 passed, including a real bundled-bridge integration
  start that verifies startup rewrites `config.json` with defaults while
  keeping `edaOrigin`, the preserved trusted origin can auto-pair via
  `/v1/health`, an untrusted origin still needs the pairing code, and
  `spawnBridge()` sets `EASYEDA_GATEWAY_NO_CLIPBOARD=1` by default while
  honouring an explicit `0`.
- Live regression on Windows with DSH, EasyEDA Pro 4.1.148 and Run API
  Gateway extension 2.1.1: the gateway started from this working tree
  connected to the extension and all 13 MCP tools were exercised. A new
  test project placed a resistor, added wires and runtime-patched net
  labels, moved the part, saved the schematic, imported it into the PCB
  (both pads carried the named nets), and passed PCB DRC with 0 errors.
  BOM (CSV), pick-and-place (CSV), Protel netlist and a PCB PNG were
  written to host paths and inspected; screenshot without a path opened
  the EDA Save dialog and was cancelled. `eda_order order_pcb` returned
  an order URL without opening it. Restarting the gateway with a custom
  `edaOrigin` rewrote `config.json` but kept the field, `/v1/health`
  reported `autoPair: true` for that origin and `false` for an untrusted
  one, the extension reconnected, and a clipboard sentinel was unchanged
  across both restart tests. A final clean start removed the test
  `edaOrigin` and kept the clipboard sentinel and default config.

## [0.5.3] - 2026-12-30

### Changed

- **License changed from Apache-2.0 to GPL-3.0-only.** The repository's own
  code and documentation are now under the GNU General Public License,
  version 3; the full text is in `LICENSE`. The two bundled upstream files
  (`assets/bridge.mjs`, `assets/AGENT-SKILL.md` from
  easyeda/eext-run-api-gateway) are not relicensed: they remain Apache-2.0
  and a copy of that license is kept in `LICENSES/Apache-2.0.txt`.
  `package.json` now declares `"license": "GPL-3.0-only"`.

### Fixed

- **DSH 0.4.0-rc.2 compatibility declared.** `engines.dsh` is now
  `^0.3.0-rc.5 || ^0.4.0-rc.2`: the declared 0.4 range starts at
  0.4.0-rc.2, the latest verified release candidate (0.4.0-rc.1 is no
  longer in the declared range). DSH 0.4.0-rc.2 introduced no breaking
  change relevant to this plugin. The host APIs it uses
  (`mcpManager.register`, `skills.register`, `tools.register`,
  `webServer.register`, `ctx.effect`) and the client slots
  (`conversation.session.header.utilities`, `shell.overlay`) still match,
  and the installed DSH upgrade guide's `v0.4.0-rc.2` section only notes
  a new POSIX 0644 default mode for new text files, which does not affect
  this Windows-only plugin. No runtime code changes were needed.

### Verified

- On 2026-12-30 the runtime code now shipped as 0.5.3 was exercised on DSH
  0.4.0-rc.2 through the npm-installed 0.5.2: the plugin loaded and
  `eda_gateway_status` reported ready, MCP `easyeda-gateway` connected
  with 13 tools, the `easyeda-gateway-dsh` skill registered and the
  bundled gateway started by the plugin; `npm test` passed 71/71 locally.

## [0.5.2] - 2026-12-29

### Fixed

- **Stopping the gateway on a slow Windows host.** The PID-reuse check reads
  the process command line through Windows PowerShell and CIM. It used a
  single 5 s timeout, so on a cold or busy machine (seen on the Node 24 CI
  runner, where `test/integration.test.mjs` failed with
  `EDA_GATEWAY_STOP_UNVERIFIED` after ~6 s) the query timed out and
  `stopGateway` refused to signal a live gateway. Each query now gets a 15 s
  budget and is retried once when PowerShell times out, fails to spawn or
  exits non-zero. A clean query that returns no output (the process is gone)
  is still a single attempt, so a genuinely unavailable command line is still
  reported and never bypasses the verification. `stopGateway` forwards the
  new `commandTimeoutMs` / `commandAttempts` settings through
  `inspectBridgeProcess` to `readProcessCommandLine`; both are exported and
  keep their defaults (15000 ms, 2 attempts).

### Tests

- 71 tests: the previous 65 plus 6 gateway tests covering the retry after a
  Windows CIM timeout, the longer 15 s budget, no retry when the query
  answers with empty output, bounded attempts, retry after a non-zero exit,
  `inspectBridgeProcess` verification after a slow first query, and
  forwarding of the query settings from `stopGateway`.

### Verified

- On 2026-12-29 a real Windows run of `readProcessCommandLine(process.pid)`
  with the new defaults returned the live command line in about 1.1 s;
  `npm test` passed 71/71 locally.

## [0.5.1] - 2026-12-29

### Fixed

- **Workspace file writes on the desktop bridge.** Upstream's export, view and
  library-render tools passed the caller's absolute Windows path straight to
  EDA, whose sandboxed file system refused paths such as `D:\...` with
  `SAVE_FAILED`. A gateway copy started by this plugin now redirects those
  writes to a host-writable per-call staging file, copies the finished file to
  the requested path from the Node host and removes the staging file. The
  result keeps `saved: true`, reports the original `path` and byte size, marks
  `hostStaged: true` and appends a transfer warning. Without `overwrite: true`
  an existing destination is refused with `SAVE_FAILED`; with it, the file is
  replaced. No-path calls and the non-desktop/base64 contract are unchanged.
- **Net labels created by the semantic schematic tool can now be targeted.**
  `eda_schematic add_net_label` is intercepted on the managed bridge and sent
  through EDA's Source API with the active project/schematic/page identity, so
  it returns a real `primitiveId` (`via: "source"`) instead of `null`. The id,
  page identity and net are kept in `bridge-net-labels.json` in the gateway
  state directory and survive gateway restarts. The warning notes that Source
  placement does not snap: the label must touch a wire or pin endpoint, so
  check connectivity with `eda_check({ action: "get_netlist" })`.
- `eda_schematic move_components` now accepts those net-label ids in `items`
  alongside components (each label item needs finite `x`/`y`; optional
  `rotation`/`mirror`), uses the Source `updateNetLabel` API, and reports
  `via: "source"` with `verify: null` because the update is asynchronous.
  Existing semantic `delete_primitives` works with the returned id and its
  registry entry is removed on success. If the Source API is unavailable the
  bridge falls back to the old canvas behaviour with an explicit warning.

### Changed

- The bundled `assets/bridge.mjs` stays byte-for-byte upstream. When the
  plugin spawns or restarts the gateway it deploys a per-state-directory copy
  with a small appended bootstrap importing `bridge-runtime.mjs`. Gateways
  started by another agent are attached to unchanged, so restart through the
  EDA monitoring panel to activate these host-side compatibility fixes.
- Package metadata now advertises the gateway-side write and net-label fixes.

### Tests

- 65 tests: the previous 57 plus 8 bridge-runtime unit tests covering host
  staging/copy/overwrite/error cleanup, browser and no-path passthrough,
  Source-API net-label creation with id, canvas fallback, label move/mixed
  component movement, registry validation/restart persistence, deletion
  cleanup and patched deployment.

### Verified

- Real EDA 4.1.148 desktop regression on 2026-12-29: BOM CSV and schematic PNG
  rendered to `D:\...` with `hostStaged: true` and zero staging leftovers;
  second BOM write without `overwrite` returned `SAVE_FAILED`, while render
  with `overwrite: true` replaced the file. `add_net_label` returned id
  `1a2aff91386add82`; `move_components` moved it to `(240, 220)`; after
  `save_document`, the saved `P1.esch2` contained the label at those
  coordinates; `delete_primitives` removed it from the saved schematic and
  from the registry.

## [0.5.0] - 2026-12-29

### Added

- The **EDA 监测** panel is now a floating window that stays inside the DSH
  viewport. Drag its title bar to move it, drag any edge or corner to resize it
  (eight directions, minimum 420 × 320), and double-click the title bar to
  reset it to the default position and size. The panel remembers its rectangle
  across reloads and clamps itself automatically when the DSH window shrinks,
  keeping a safety margin for the title bar and window controls.
- A compact layout for panels narrower than 580 px, with the metrics arranged
  in two columns and the action buttons kept visible.
- Layout unit tests for default placement, viewport clamping, edge and corner
  resizing, minimum sizes, invalid stored values and unknown resize directions.

### Changed

- Replaced the fixed, viewport-pinned developer-tools panel with the resizable
  floating panel. Its header shows a drag grip and the footer exposes resize
  handles, while the overview, activity, logs, refresh, retry, start and
  confirmed stop controls keep working in every panel size.

### Tests

- 57 tests: the previous 48 plus 9 new layout tests.

## [0.4.0] - 2026-12-29

### Added

- In-DSH gateway lifecycle controls: the **EDA 监测** panel footer now has
  **启动网关** and **终止网关** buttons. Starting explicitly launches the
  bundled bridge and re-registers MCP even when `autoStart` is `false`.
  Stopping requires a second confirming click, sends `SIGTERM`, waits for the
  process to exit and for the port to stop answering, unregisters MCP, clears
  EDA state and enters `stopped`; `stop` is idempotent and tokens, config and
  logs are preserved, so the gateway can be started again from the panel.
- Host routes `POST /api/eda-gateway/devtools/start` and `/stop` behind the
  same authenticated same-origin developer-tools endpoint as `/snapshot` and
  `/retry`; responses still never contain either token.
- `stopGateway` safety checks: only a trustworthy `endpoint.json` (or a given
  PID hint) is considered, the live process command line must reference the
  `bridge.mjs` in the configured state directory before any signal is sent,
  and stale `endpoint.json` / `bridge.lock` files are cleaned without touching
  tokens, config or logs. New errors distinguish not-managed, unverified,
  timeout/failure and "process gone but port still busy" outcomes.
- Monitoring panel states for `stopping` / `stopped`, including cleared
  gateway metrics and a clear "本地网关已终止 / 端口已释放 / MCP 已注销" bar.

### Changed

- `eda_gateway_status` and panel hints now explain how to stop/start from the
  panel instead of pointing users at Task Manager. `phase` can now also be
  `stopping` or `stopped`; calling `retry: true` while stopped starts again.
- Disabling or uninstalling the plugin still never kills the gateway. Only an
  explicit confirmed stop action terminates a verified gateway process, which
  is important when other agents share the same state directory.

### Tests

- 48 tests: add command-line verification, refusal to stop unmanaged or
  unverified processes, stale-file cleanup preserving secrets/config/logs,
  successful SIGTERM stop and port release, timeout and port-still-busy
  errors, manual start with `autoStart: false`, developer-tools start/stop
  lifecycle, idempotent stop and MCP re-registration; the bundled-bridge
  integration test now also performs a real stop and verifies the port is
  released and tokens are kept.

## [0.3.0] - 2026-12-29

### Added

- Bundle upstream `eext-run-api-gateway` **v2.1.0** (`05b37ad1`). It adds
  multi-window support: MCP tools accept an optional `window` target (client
  id, project name or project UUID), `EASYEDA_GATEWAY_WINDOW` / `--window`
  set a default, ambiguous calls fail with `WINDOW_REQUIRED` and the window
  list, tasks are queued across windows instead of being rejected while one
  EDA window is busy, and `/v1/status` now reports `client`, `clients`,
  `windows` and `tasks` (the old `consumer` field is gone upstream).
- In-DSH **EDA Gateway 开发者工具**: a header status button and a live
  monitoring panel registered through DSH client slots. The panel shows
  connection phase, polling latency, online windows, task counts, gateway
  uptime, MCP/skill/upstream state, recent activity and bridge logs, with
  manual refresh and a retry button.
- A host-side, auth-protected route
  `/api/eda-gateway/devtools/{snapshot,retry}` backing the panel. It calls
  `/v1/status`, `/v1/activity` and `/v1/logs` on the gateway without ever
  sending credentials to the browser. Activity and logs are operator
  endpoints: the gateway accepts only a paired **panel token** for them, so
  the host reads one from `tokens.json` for those two calls while the agent
  token stays reserved for `/v1/status` and MCP. Neither token is reported or
  returned by the route. A missing panel token degrades only activity/logs
  with an explicit source error.
- A sanitized screenshot of the EDA monitoring panel in the README showcase as
  a project preview image, alongside the schematic and PCB examples.

### Fixed

- Read the bridge v2.1.0 status shape (`client` / `clients` / `windows`) and
  keep a fallback for 2.0.x `consumer`, so connection diagnostics and the
  developer tools still work against older gateways.
- Only count schedulable EDA windows (`windows[].consumer === true`) in the
  connection report, diagnostic hints, developer-tools snapshot and monitoring
  panel. Upstream 2.1.0 also lists operator transports such as the extension's
  own status panel with `consumer: false`; those are no longer shown as an
  extra "未打开工程" EDA window or counted in the online total.
- `eda_gateway_status` explains the multi-window hint when more than one EDA
  window is online.

### Tests

- 40 tests: add multi-window report, legacy `consumer` compatibility, the
  developer-tools route (token-free snapshot, operator endpoints use the
  panel token, missing-token degradation, log/activity failures, retry,
  404/405), non-consumer operator transport filtering, `readPanelToken`
  parsing, and update the bundled bridge integration test for the new status
  shape.

## [0.2.4] - 2026-12-27

### Fixed

- Declare DSH compatibility as `^0.3.0-rc.5 || ^0.4.0-rc.1` so both DSH 0.3.x
  and 0.4.x accept the plugin. DSH 0.4.0-rc.1 rejected `0.2.3` as
  incompatible because its `engines.dsh` only allowed 0.3.x. The DSH APIs the
  plugin uses (`mcpManager.register`, `skills.register`, `tools.register`,
  `ctx.effect`) still match in 0.4.0-rc.1; no runtime code changes were needed.

## [0.2.3] - 2026-12-25

### Fixed

- Pass `toolCallTimeoutMs` to the DSH MCP registration (default `630000` ms,
  configurable, max `3600000`). The DSH MCP client's 60 s default aborted
  long-running EDA tools such as `eda_pcb start_auto_route` with
  `REQUEST_TIMEOUT` / `MCP_TIMEOUT`; the busy EDA renderer could then miss
  heartbeats and the next call reported `EDA_NOT_CONNECTED`. `eda_gateway_status`
  now shows the configured timeout.

## [0.2.2] - 2026-12-25

### Fixed

- Rename the DSH runtime skill from `easyeda-gateway` to `easyeda-gateway-dsh`.
  DSH merges skill layers by name (a same-name skill from a nearer scope
  shadows the global runtime entry); a disabled Claude Code `easyeda-gateway`
  entry from Skills Manager could hide the plugin's skill from `/` and from the
  `skill` tool. The MCP server name stays `easyeda-gateway`.

## [0.2.1] - 2026-12-25

### Documentation

- Explain how to move an existing local-path / link install to the npm package
  (uninstall the old bundle first) and how to clear a leftover
  `node_modules\dsh-eda-gateway` junction if the reinstall fails with `EPERM`.
  No runtime code changes.

## [0.2.0] - 2026-12-25

### Added

- `upstream.json`: records the vendored upstream release (`eext-run-api-gateway`),
  its commit and the SHA-256 of `assets/bridge.mjs` and `assets/AGENT-SKILL.md`.
- `scripts/sync-upstream.mjs` with `--check` and `--apply` modes for maintainers.
- `eda_gateway_status` now reports the bundled upstream version/commit.
- `docs/RELEASING.md`: upstream sync, npm release and DSH update workflow.
- README: install from npm and update through the DSH plugin page.

### Changed

- The package is publishable: `private` removed, `publishConfig` points at
  `https://registry.npmjs.org`, `prepublishOnly` runs the test suite.
- Author/copyright use `dsh-eda-gateway contributors`; the repository no longer
  contains the maintainer's personal e-mail or machine-specific notes.
- The example `gatewayHome` is now a neutral Windows path.

## [0.1.0] - 2026-12-25

- Initial release: automatic Run API Gateway discovery/auto-start, 13 MCP tools,
  the DSH-only `easyeda-gateway` skill, `eda_gateway_status` diagnostics, and a
  23-test suite including a real bridge integration test.
