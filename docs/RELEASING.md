# 维护、上游同步与发版

插件通过 npm 公共注册表发布，包名 `dsh-eda-gateway`。用户从 DSH 插件页按包名安装后，可以在该插件的 **版本** 区块里更新到后续版本。

## 两类版本

| 版本 | 位置 | 用途 |
| --- | --- | --- |
| 插件版本 | `package.json` 的 `version` | SemVer；DSH 的更新检查比较它 |
| 内置上游版本 | `upstream.json` 的 `version` / `commit` | 记录 `assets/bridge.mjs`、`assets/AGENT-SKILL.md` 来自哪个上游提交 |

二者互不相等也没问题。`engines.dsh` 是 DSH 版本范围（目前 `^0.3.0-rc.5 || ^0.4.0-rc.2`，同时支持 0.3.x 与 0.4.x，0.4 分支自 0.4.0-rc.2 起），`engines.node` 是 `>=20`。

## 上游有更新时

上游是 [easyeda/eext-run-api-gateway](https://github.com/easyeda/eext-run-api-gateway)。它没有可依赖的发布 feed：GitHub Releases 曾落后于 `package.json` 的版本，`/v1/health` 的 `version` 是桥接协议版本（`1.0.0`）。所以这里直接比较上游 `HEAD` 的 `package.json` 版本与两个 vendored 文件的 SHA-256。

```powershell
node scripts/sync-upstream.mjs --check
node scripts/sync-upstream.mjs --apply
npm test
```

- `--check`：只读。`exit 0` 表示一致，`exit 1` 表示有更新，`exit 2` 表示出错（网络、JSON、清单等）。
- `--apply`：把有变化的文件写回 `assets/`，更新 `upstream.json`（版本、commit、SHA-256）。它不会自动提交、发版或安装依赖。如果本地 vendored 文件被手改过（与 `upstream.json` 的 SHA 不符），会拒绝覆盖，先 `git restore` 或确认改动后再手工处理。
- SHA-256 按上游的原始字节（LF 换行）计算；Windows 上不要让 git 的 `core.autocrlf` 把这些文件检出成 CRLF，否则 `--check` 会误报 `changed`。这种情况重新 `--apply` 即可恢复成上游字节。
- `--apply` 只同步 `assets/` 下的两个文件。**同步后必须读上游的 diff / CHANGELOG**，判断适配代码是否需要跟着改：例如 `src/skill.js` 的 `EDA_TOOL_NAMES`（`test/skill.test.mjs` 会检查它与 `assets/AGENT-SKILL.md` 中出现的 `eda_*` 工具名一致）、技能 preface、`src/gateway.js` / `src/plugin.js` 里依赖的接口。只看 `npm test` 不够。
- 同步后的提交建议单独一个 commit（例如 `chore: sync upstream bridge 2.0.5`），与插件发版分开，便于审阅。

## 发版步骤

前置：`git status` 干净、`npm test` 全过、已经 `npm login --registry https://registry.npmjs.org`（本机 npm 默认可能指向镜像，`publishConfig.registry` 会把发布指向 npmjs）。

1. 更新 `CHANGELOG.md`；把新版本写到 `## [Unreleased]` 或新建版本小节。
2. 改 `package.json` 的 `version`（也可 `npm version patch --no-git-tag-version`；项目目前是 0.x，破坏性变更也可以按 `minor` 处理）。
3. 复查：
   ```powershell
   npm test
   npm pack --dry-run
   git diff
   ```
   `npm pack --dry-run` 的清单应包含 `assets/`、`CHANGELOG.md`、`cordis.patch.yml`、`docs/`、`icon.svg`、`index.js`、`LICENSE`、`LICENSES/`、`locale/`、`NOTICE`、`README.md`、`src/`、`upstream.json`；不应包含 `test/`、`node_modules/`、`.git/`。
4. 提交并打标签：
   ```powershell
   git add -A
   git commit -m "release: v0.2.0"
   git tag v0.2.0
   git push origin main
   git push origin v0.2.0
   ```
   这里使用 lightweight tag；`git push --follow-tags` 不会推送它，所以 tag 需要单独推送。
5. 发布（`prepublishOnly` 会再跑一遍 `npm test`）：
   ```powershell
   npm publish
   npm view dsh-eda-gateway version
   ```
   若发布失败，先查明原因；不要用 `--ignore-scripts` 绕过测试。发布成功后以同一 tag 创建 GitHub Release（把对应版本的 CHANGELOG 小节作为说明）：
   ```powershell
   gh release create v0.2.0 --title "v0.2.0" --notes-file release-notes.md
   ```

CI：`.github/workflows/ci.yml` 在 push / PR 到 `main` 时用 `windows-latest` 跑 `npm test`（Node 20 / 22 / 24），与 `engines.node` 的 `>=20` 对应。发布前本地至少手动跑一次 `npm test`。

> 发布到 npm 后不能重复使用同一个版本号；发布前确认 `npm view dsh-eda-gateway version` 与本地版本。

## 用户如何更新

- 首次：DSH **插件** 页的添加框输入 `dsh-eda-gateway`（或让 DSH agent 调用 `plugin_manager` 的 `install_bundle`，`target: "dsh-eda-gateway"`）。
- 后续：**插件 → 已安装 → dsh-eda-gateway → 版本**。DSH 会在打开页面时检查一次注册表，显示可更新的版本；点「重新检查」可再次检查，点「更新」由 DSH 安装精确的新版本并在需要时提示重载。
- 只有从注册表以包名安装的组合包才有「版本」区块。本地路径、link、Git、tarball 安装和官方内置组合包没有。本地 path 安装改代码后用 `plugin_manager` 的 `set_plugin`（`enabled: true`）触发重载；Git 安装走「发现」（需要配置插件索引），或卸载后改按包名安装。
- 从本地路径 / link 切换到 npm 安装：先卸载旧 bundle，再按包名安装。若重装报 `EPERM`（`rename ...node_modules\dsh-eda-gateway`），先确认 `node_modules\dsh-eda-gateway` 是否是旧 link 留下的 junction；删掉该 junction 后再重试（详见 README 的「更新」）。
- 本插件不自己检查更新、不访问 GitHub，也不会替换上游；更新只由 DSH 的插件管理器和 npm 完成。

## 发布后验证清单

1. `npm view dsh-eda-gateway version dist.tarball` 返回刚发布的版本与 tarball。
2. 在一个 DSH profile 里按包名安装（不要用本地路径）；打开插件详情页应看到 **版本** 区块与「已是最新」摘要，页面头部版本为刚发布的版本。
3. 发布一个更高的版本（例如 `0.2.1`）后，在旧版本的详情页点「重新检查」，应看到可更新版本和「更新」按钮；确认后查看 DSH 的更新进度与结果提示。
4. 更新后调用 `eda_gateway_status`：`phase: ready`、`mcp` 应为已连接、`upstream.version` 应与新包的 `upstream.json` 一致。`eda_context` 仍可调用即说明 MCP 工具与技能注册正常。
