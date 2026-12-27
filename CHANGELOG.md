# Changelog

All notable changes to `dsh-eda-gateway` are documented here. The format is
based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and
versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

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
