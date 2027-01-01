# dsh-eda-gateway

[![CI](https://github.com/rgdsgz/eda-gateway/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/rgdsgz/eda-gateway/actions/workflows/ci.yml)

在 **DeepSeek Harness (DSH)** 里通过本地 Run API Gateway 操作 **嘉立创EDA专业版**：默认按需启动本地 `easyeda-gateway`（若发现已运行的网关则自动复用），把 13 个 EDA 工具注册成 DSH MCP 工具，注册一份 DSH 专属的 `easyeda-gateway-dsh` 技能，并在 DSH 内提供开发者工具实时查看网关、EDA 窗口、任务活动和日志，还可以直接启动或终止本地网关。

- 以 npm 包 `dsh-eda-gateway` 安装；之后在 DSH 的插件页里就能更新。
- 无需另装 Node：启动网关时使用 DSH 自带的 Node/Electron 运行时。
- 不写 `~/.claude/skills`，不改 Claude 的 `.claude.json`；技能用 DSH 的 `ctx.skills.register()` 只注册在 DSH 内。
- 内置的上游 `eext-run-api-gateway` 2.1.1 支持多 EDA 窗口：工具可传 `window` 选择目标工程/窗口，忙碌窗口不会再让整个网关拒绝任务；还支持用配置里的 `edaOrigin` 指定自定义 / 私有化 EDA 站点并自动配对，未授权「外部交互」时状态显示更准确。插件后台自启网关时不再覆盖剪贴板，配对码仍可经状态工具查看。
- 「EDA 监测」面板底部可以直接「启动网关」，或在**二次确认**后「终止网关」并释放端口；终止时自动注销 MCP，之后仍可一键重启，无需去任务管理器找进程。
- 「EDA 监测」是悬浮窗：拖动标题栏即可移动，拖任意边缘或角落可缩放大小，双击标题栏恢复默认；位置与大小会自动记住，并始终限制在 DSH 窗口内（缩小窗口时自动收回，不会跑到窗口外）。
- 由本插件管理的网关自带两项主机侧兼容修复：导出/渲染可以直接写入 `D:\...` 等工作区路径；语义新增的原理图网络标签会返回真实 ID，并可用 `move_components` 移动、用 `delete_primitives` 删除（详见下文）。
- 全部走本地回环（`127.0.0.1`），不需要远程服务或云账号。

## 效果展示

以下是在 DSH 中使用 `dsh-eda-gateway` 的效果图：先在「EDA 监测」面板中实时查看网关、EDA 窗口与任务状态，再查看用它操作嘉立创EDA专业版完成的飞控板示例工程（FLY-FC）设计图。

![效果展示：DSH 内的 EDA 监测面板](docs/images/preview-eda-devtools.png)

*EDA 监测悬浮窗：实时显示网关运行状态、两个在线的 EDA 窗口、进行中与排队任务、MCP/技能连接状态，并可切换到最近任务活动与 bridge 运行日志；面板底部提供刷新、重试连接、启动网关与终止网关（二次确认）。窗口可拖动、可缩放、会记住位置与大小，缩小 DSH 窗口时自动收回可见范围。*

![效果展示：飞控板原理图功能分区](docs/images/preview-schematic-function-zones.png)

*原理图功能分区：四路电机驱动、电源输入/充电与电池管理、主控最小系统、姿态传感器、无线模块、状态指示灯和电源去耦组。*

![效果展示：飞控板 PCB 布局与走线](docs/images/preview-pcb-layout.png)

*PCB 布局与走线：四臂外形、器件布局、双面走线与丝印。*

![效果展示：飞控板 3D 预览](docs/images/preview-pcb-3d.png)

*3D 预览：装配后的 PCB 立体效果。*

## 需要什么

| 项目 | 要求 |
| --- | --- |
| 系统 | Windows 10/11（由于一些限制，插件目前只做了 Windows适配） |
| DSH | 0.3.x（≥ 0.3.0-rc.5）或 0.4.x（≥ 0.4.0-rc.2；0.5.3 已在 0.4.0-rc.2 验证） |
| EDA | 嘉立创EDA专业版 4.1.x 系列（已在 4.1.148 验证） |
| EDA 扩展 | 安装 [Run API Gateway 扩展](https://github.com/easyeda/eext-run-api-gateway) |

安装扩展后，在 EDA 里打开 **Run API Gateway** 面板并点击 **开启桥接**。EDA 扩展只在状态面板打开时才执行任务；关掉面板会断开桥接（关设置页不受影响）。

## 安装

### 从 npm 安装（推荐）

在 DSH 插件页的添加框里输入包名 `dsh-eda-gateway` 并确认；或者让 DSH agent 调用 `plugin_manager` 的 `install_bundle`，`target` 填 `dsh-eda-gateway`。

### 从本地 checkout 安装（开发用）

在 DSH 里把本仓库作为本地 bundle 安装（插件管理器 → 安装本地 bundle，或 `install_bundle` 的 `target` 指向本仓库的绝对路径）。本地路径安装**不会**出现「版本」区块，也不能使用 DSH 的「更新」按钮；它只用于开发验证。

### 启用后的检查

1. 启用 `eda-gateway` 插件。启用后 DSH 里会出现：
   - MCP 服务器 `easyeda-gateway` 的 13 个工具：`mcp__easyeda-gateway__eda_context` 等（工具名前缀随 `serverName` 配置变化）；
   - 技能 `easyeda-gateway-dsh`；
   - 诊断工具 `eda_gateway_status`；
   - 对话页右上角的 **EDA 监测** 按钮和实时监测面板（开发者工具）。
2. 在 DSH 里调用 `eda_gateway_status` 确认状态（`phase: ready` 且 `eda.connected: true` 即为就绪）。
3. 之后正常让 DSH 用 `easyeda-gateway-dsh` 技能即可，例如「用 easyeda-gateway-dsh 技能看看当前工程」。

插件在启动时会：

- 在状态目录里按 `endpoint.json` → `portRange` 的顺序通过 `/v1/health` 发现已运行的 `easyeda-gateway`；
- 若已经存在可复用的网关，无论 `autoStart` 为何都直接接入（`mode: attached`），以便在「EDA 监测」面板中管理它；
- 若没有已运行的网关，默认**按需启动**（`autoStart` 默认 `false`）：不会自动拉起进程，状态进入等待启动；需要时在「EDA 监测」点击「启动网关」，或把插件配置设为 `autoStart: true` 恢复启动 DSH 时自动拉起（`mode: spawned`，等待 `/v1/health` 就绪）；
- 读取 `tokens.json` 的 agent token，向 `http://127.0.0.1:<port>/mcp` 注册 `streamable-http` MCP 服务器。
- 若宿主提供 `webServer`，注册同源、需认证的开发者工具数据路由（见下文）。

## 更新

- 从 npm 安装的 `dsh-eda-gateway`：打开 **插件 → 已安装 → dsh-eda-gateway → 版本**，点「重新检查」，再对有新版本的条目点「更新」。这是 DSH 插件管理器自带的流程，更新后按提示重载即可。
- 只有从 npm 注册表以包名安装的组合包才会显示「版本」区块。看不到它，说明当前是本地路径 / link / Git / tarball 安装：本地安装修改代码后让 `plugin_manager` 执行 `set_plugin`（`enabled: true`）重新加载；Git 安装走 DSH 的「发现」标签页，或卸载后改按包名安装。
- 从本地路径 / link 安装迁移到 npm 安装：先在插件详情页卸载旧 bundle，再按包名安装。如果卸载后安装报 `EPERM ... rename ...node_modules\dsh-eda-gateway`，通常是 link 安装的 junction 残留：关闭占用后删除 `%DSH_PROFILE_DIR%\node_modules\dsh-eda-gateway` 这个链接再重试（不要删源码目录）。
- 本插件自身不会联网检查更新，也不会下载或替换上游程序；更新只由 DSH 和 npm 完成。

## 维护与发版

`assets/bridge.mjs` 与 `assets/AGENT-SKILL.md` 保持上游原文；它们的版本、commit 与 SHA-256 记在 [`upstream.json`](upstream.json)。维护者的上游同步与发版流程见 [docs/RELEASING.md](docs/RELEASING.md)：

```powershell
node scripts/sync-upstream.mjs --check
node scripts/sync-upstream.mjs --apply
npm test
```

`package.json` 的 `version` 是本插件的版本（也是 DSH 更新时比较的版本）；`upstream.json` 的 `version` 是内置上游的版本，二者互不相等也没问题。

## 主机侧兼容修复（网关写盘与网络标签）

内置的 [`assets/bridge.mjs`](assets/bridge.mjs) 仍是上游原文。由本插件**启动或重启**的网关在状态目录部署副本时会追加一小段引导代码并带上 `bridge-runtime.mjs`，在 Node 宿主侧修正两个上游问题；不会改动上游资产，也不要求升级 EDA 扩展。若你接入的是其它 agent 早已启动的未打补丁网关，先在「EDA 监测」面板终止网关，再点「启动网关」即可让兼容修复生效。

### 导出 / 渲染写入工作区路径

适用于带绝对 `path` 的 `eda_export`（例如 `export_bom` 等文件导出）、`eda_view` 的 `take_screenshot` / `take_screenshot_3d` / `render_page`，以及 `eda_library` 的 `render_entry`。

- EDA 沙箱不能直接写 `D:\...` 等工作区路径。网关会把本次调用重定向到 Node 宿主可写的临时暂存文件（`%TEMP%\dsh-eda-gateway-handoff\eda-*.ext`），等待 EDA 真正写完后再由宿主复制到请求的路径，并清理暂存文件。
- 成功结果保留 `saved: true`，`path` 是请求的原始路径，另带 `hostStaged: true`、`bytes` 和一条说明传输过程的 `warnings`。
- 目标已存在且未传 `overwrite: true` 时返回 `SAVE_FAILED`，不会覆盖；传 `overwrite: true` 才替换目标文件。
- 不传 `path` 的调用、浏览器版返回 base64 的约定保持不变；桌面版带 `path` 时最终由宿主写入的是当前工作区可达的真实文件。

### 原理图网络标签：可查 ID、可移动、可删除

- `eda_schematic` 的 `add_net_label({ net, x, y })` 改由 EDA 的 Source 层 API `sch_SourcePrimitiveAttribute.addNetLabel` 创建，使用当前工程 / 原理图 / 图页身份，返回真实 `primitiveId`、`created: true`、`via: "source"`。不再出现「标签已创建但 ID 为 `null`」的问题。
- **不自动吸附**：坐标不落在导线或引脚端点上时只是「放在那里」，不一定让元件脚接入该网络。请用 `eda_check({ action: "get_netlist" })` 确认电气连接。
- 返回的 ID 会连同工程身份与网络名记录在网关状态目录的 `bridge-net-labels.json`，重启网关后仍可继续操作。该文件失败不会把已成功的创建/移动改判为工具错误。
- 移动：把网络标签 ID 作为 `items` 放进原有的 `eda_schematic move_components`，每个标签项需要有限数值的 `x`、`y`，可选 `rotation`、`mirror`：

  ```json
  {
    "action": "move_components",
    "items": [{ "primitiveId": "1a2aff91386add82", "x": 240, "y": 220 }]
  }
  ```

  支持只移动标签，也支持在同一个 `items` 列表里混合元件与标签。实现调用 Source 层 `updateNetLabel`，结果里 `via: "source"`、`verify: null`（Source 更新异步，保存并稍等后可用网表、截图或重新读取确认）。若同一批里前面的项已应用而某项失败，错误消息会明确提示。
- 删除：沿用 `eda_schematic delete_primitives({ primitiveIds: [id] })`；成功后该 ID 会从登记表移除，登记表只保存仍需移动/更新的标签。
- 旧版 EDA 没有 Source API 或 Source 调用失败时，会回退到上游 canvas 行为，并在 `warnings` 中明确提示这次标签没有可操作的 ID；建议升级 EDA 后重试。

## 配置

插件配置位于 `cordis.patch.yml` 中 `eda-gateway` 行的 `config`（也可以用 DSH 的配置编辑器）。全部可选：

| 字段 | 默认值 | 说明 |
| --- | --- | --- |
| `gatewayHome` | `%LOCALAPPDATA%\easyeda-gateway` | 网关状态目录（`endpoint.json` / `tokens.json` / `config.json`）。没填时也用环境变量 `EASYEDA_GATEWAY_HOME`。 |
| `serverName` | `easyeda-gateway` | 注册给 DSH 的 MCP 服务器名。工具前缀随之变化：`mcp__<serverName>__<tool>`。 |
| `portRange` | `[49800, 49809]` | 发现/启动网关时使用的本地端口段（最多跨 200 个端口）。 |
| `autoStart` | `false` | 没发现已运行网关时，是否在插件启动时自动拉起内置 bridge。默认按需启动（`false`）：进入等待启动状态，仍可在「EDA 监测」面板点击「启动网关」显式启动；设为 `true` 可恢复旧行为。已有网关始终会被发现并复用。 |
| `probeTimeoutMs` | `1500` | 单次 `/v1/health` 探测超时。 |
| `startupTimeoutMs` | `15000` | 启动（按需手动或 `autoStart: true` 自动）网关后等待就绪的超时。 |
| `toolCallTimeoutMs` | `630000` | DSH MCP 客户端等待一次工具调用的上限（毫秒，最大 `3600000`）。上游 `eda_pcb` 任务上限是 `600000`，默认值多留 30 秒余量。 |
| `toolLoading` | `eager` | 传给 DSH MCP 客户端的工具加载方式，可选 `eager` / `on-demand`。 |

`toolCallTimeoutMs` 是 0.2.3 新增的。DSH MCP 客户端默认只等 60 秒，自动布线等长耗时 `eda_pcb` 操作会在任务完成前被它判成 `REQUEST_TIMEOUT` / `MCP_TIMEOUT`，随后还可能因为 EDA 忙而显示 `EDA_NOT_CONNECTED`。超时并不等于任务失败——EDA 可能仍在执行，不要马上重复发起写操作；先看 EDA 界面与 `eda_gateway_status`。

例：

```yaml
- id: eda-gateway
  name: dsh-eda-gateway
  config:
    gatewayHome: C:\eda-gateway-state
    portRange: [49800, 49809]
```

改 `serverName` 可以绕开与已有 MCP 服务器重名的冲突；改 `gatewayHome` 可让 DSH 使用独立的网关状态目录（但 EDA 扩展同一时刻只连一个网关，见下）。

## 与其它 agent 共存，以Claude为例

默认情况下，本插件与上游 Run API Gateway 的默认状态目录相同（`%LOCALAPPDATA%\easyeda-gateway`），因此：

- 如果 Claude Code 或其它客户端已经启动并配对了一个 `easyeda-gateway`，本插件会直接**接入**同一个网关（`mode: attached`），不会另起第二个；
- 如果当前没有网关在运行，默认不会自动启动：需要时在「EDA 监测」面板点击「启动网关」显式启动（`mode: spawned`）；配置 `autoStart: true` 时才会在 DSH 插件启动时自动拉起；
- 本插件的技能只注册在 DSH 内部，不写 `~/.claude/skills`，也不改 Claude 的配置；
- 停用/卸载本插件**不会**终止已运行的网关进程（它可能与其它 agent 共享）。只有你在「EDA 监测」面板中点击并二次确认「终止网关」时，插件才会先核对进程命令行确实指向当前 `gatewayHome` 的 `bridge.mjs`，再终止它；若网关正被其它 agent 共用，请先确认再操作。

> 限制：嘉立创EDA扩展的 Run API Gateway 同一时刻只连着一个网关（优先 `lastPort`，否则 `portRange` 里第一个响应的）。因此不要让两个网关同时监听、并期待它们都能收到 EDA 的任务。若想 DSH 用完全独立的状态目录，需要停掉其它网关后再让本插件启动，并注意 EDA 扩展会连到它发现的那个网关。

### 为什么技能名是 `easyeda-gateway-dsh`

DSH 合并技能时按名字覆盖：作用域层（例如 Skills Manager 从 Claude Code 读到的技能）会覆盖全局层，层内才比较优先级。如果 `~/.claude/skills` 里有同名的 `easyeda-gateway`（即使它在 Skills Manager 里已停用，技能列表里仍会生成一个禁用的占位项），它就会盖住本插件在全局层的 runtime 技能，导致 `/` 技能列表里看不到它、`skill` 工具报 `not available for model invocation`。从 0.2.2 起，DSH 技能注册名改为 `easyeda-gateway-dsh` 来避开；MCP 服务器名仍是 `easyeda-gateway`。

## 诊断

`eda_gateway_status` 会返回：

- `phase`：`idle`（等待启动，默认按需）/ `starting` / `connecting` / `ready` / `stopping` / `stopped` / `failed`；
- 网关地址、模式（attached/spawned）、PID、token 是否存在；
- `eda.connected`：EDA 扩展现阶段是否真的连着；
- `mcp` 注册状态和 DSH 侧看到的 MCP 状态；
- `upstream`：内置上游 `eext-run-api-gateway` 的版本与 commit（来自 `upstream.json`）；
- `lastError` 和 `hints`（按错误码给出下一步）。

支持 `{ "retry": true }` 重新探测并重试注册：它会复用已运行的网关并重新注册 MCP；只有 `autoStart: true` 时才会在发现不到网关时自动拉起。默认按需启动（`autoStart: false`）时，需要新启动网关请在「EDA 监测」点击「启动网关」；`stopped` 状态下再次 `retry` 在 `autoStart: true` 时等同重新启动。常见的 `EDA_NOT_CONNECTED`：在 EDA 里打开 **Run API Gateway** 面板并点 **开启桥接**，保持面板打开即可。

其它错误码：`EDA_GATEWAY_CONFIG`（配置无效）、`EDA_GATEWAY_UNAVAILABLE`（需要启动但没有网关可复用且启动/连接失败；默认按需启动且没有网关时不报错，而是 `idle` 等待启动）、`EDA_GATEWAY_NO_TOKEN` / `EDA_GATEWAY_UNAUTHORIZED`（状态目录的 token 缺失/无效）、`EDA_GATEWAY_MCP_REGISTER_FAILED`（DSH 侧注册失败，例如 MCP 服务器重名）。

终止网关相关错误码：`EDA_GATEWAY_NOT_MANAGED`（状态目录里没有可识别的网关 endpoint，未终止任何进程）、`EDA_GATEWAY_STOP_UNVERIFIED`（进程存活但命令行无法确认是当前状态目录的 `bridge.mjs`，拒绝发送信号）、`EDA_GATEWAY_STOP_TIMEOUT` / `EDA_GATEWAY_STOP_FAILED`（等待退出超时或发送信号失败）、`EDA_GATEWAY_STOP_PORT_BUSY`（网关进程已退出，但端口仍响应 `/v1/health`）。

## 开发者工具（DSH 内实时监测）

插件启用后，对话页右上角有一个带连接状态圆点的 **EDA 监测** 按钮，点击打开悬浮面板：

- **概览**：网关地址/版本/模式/PID、当前连接阶段、轮询延迟、EDA 窗口（工程名、页面、EDA 版本、可调度/执行中/离线）、进行中任务数、网关运行时间、MCP 与技能注册状态、内置上游版本、最近错误和排查提示。窗口数量与列表只统计可接收任务的 EDA 窗口（上游 `windows[].consumer === true`），扩展自身的状态面板等运维连接（`consumer: false`）不会显示成额外的「未打开工程」窗口；
- **活动**：上游 `/v1/activity` 返回的任务记录（工具名、标题、状态、耗时、发起窗口、错误信息）；
- **日志**：上游 `/v1/logs` 的 bridge 运行日志，按级别着色；
- **刷新 / 重试连接**：面板打开时每 2 秒自动轮询；「重试连接」会重新发现已运行的网关（默认按需启动下不会自动拉起新进程）、验证令牌并重注册 MCP。
- **启动网关**：按需显式启动内置 bridge 并重新注册 MCP（不受 `autoStart` 限制；`autoStart: false` 时这是启动网关的入口）；网关已运行时按钮禁用，需要重启请先终止。
- **终止网关**：第一次点击变为「确认终止」（4 秒内不确认自动还原；若有进行中的任务，悬停提示会警告会中断它们），第二次点击才真正终止。终止流程先检查 endpoint 并核对进程命令行确实包含当前状态目录的 `bridge.mjs`，然后发送 `SIGTERM`，等待进程退出并确认端口不再响应 `/v1/health`；成功后注销 MCP、清空 EDA 窗口/任务状态并进入 `stopped`。只清理 `endpoint.json` 与 `bridge.lock`，保留 `tokens.json`、`config.json` 和日志，因此之后可以直接重新启动；`stop` 是幂等的。若进程已退出，也会清理残留文件并报告 `alreadyStopped`。重复卸载插件本身仍不会终止网关。

数据由宿主侧同源路由 `/api/eda-gateway/devtools/snapshot`（GET）、`/retry`（POST）、`/start`（POST）与 `/stop`（POST）提供，带 `auth: 'required'`，由 `src/devtools.js` 处理。浏览器只拿到整理后的快照，**任何 token 都不会离开宿主**；响应为 `no-store`。上游把 agent 令牌（`/v1/status`、MCP）与已配对面板的 panel 令牌（`/v1/activity`、`/v1/logs`）分开校验，所以宿主读取 `tokens.json` 里的一个 panel 令牌仅用于这两个运维接口；令牌不会出现在诊断报告或路由响应中。`tokens.json` 里没有有效 panel 令牌时，只有「活动 / 日志」两个数据源提示不可用，概览仍正常显示。活动或日志读取失败只标记对应数据源不可用，不影响其它面板数据。若 DSH 版本不提供 `webServer` 服务，插件仍可正常连接网关，只是面板会提示数据路由不可用。

多窗口提示：同一网关连接多个 EDA 窗口时，MCP 工具可加 `window` 参数（窗口的 clientId、工程名或工程 UUID）；只有一个窗口时可不传。DSH 的技能与工具参数说明由内置上游 `AGENT-SKILL.md` 自动生成。

## 开发与测试

无需安装依赖、无需构建（纯 Node ESM，要求 Node ≥ 20）：

```powershell
node --test test/*.test.mjs
```

测试覆盖配置校验、技能生成、网关探测与 MCP 注册、诊断工具（含多窗口与旧版 `consumer` 兼容、非 consumer 运维连接不误计为 EDA 窗口）、开发者工具数据路由（不含 token 的快照、运维接口使用 panel 令牌、缺少令牌时的降级、活动/日志失败降级、重试/启动/终止、404/405）、panel 令牌读取、网关启停（进程命令行校验、拒绝未验证进程、已退出清理、超时、端口仍占用、自动核对与手动启动、终止后注销 MCP 再重启）、悬浮面板布局、上游清单与同步脚本，以及一项真实集成测试：在临时状态目录 + 临时端口上启动打包的 `bridge.mjs`，确认 token 与 `/v1/status` 可用，再执行真实的 `stopGateway` 终止并确认端口释放。另有 8 项网关宿主兼容层单测：写盘暂存 / 复制 / 覆盖 / 失败清理 / 浏览器与无路径透传、Source 层网络标签创建返回 ID、canvas 回退、标签移动与混合批量移动、登记表校验与重启恢复、删除清理及补丁部署。共 77 项。

仓库结构：

```
index.js             DSH 插件入口（apply / inject）
client.js            DSH 客户端扩展（右上角监测按钮与悬浮面板）
src/config.js        配置归一化
src/gateway.js       网关发现、探测、自启、状态查询、安全启停
src/bridge-patch.js  给部署副本追加宿主兼容引导（不改内置上游原文）
src/bridge-runtime.js 宿主兼容层：写盘转发、Source 层网络标签创建/移动
src/plugin.js        插件生命周期、MCP/skill/tool 注册、诊断报告、遥测聚合
src/devtools.js      开发者工具同源 HTTP 路由（快照 / 重试 / 启动 / 终止）
src/skill.js         AGENT-SKILL.md → DSH 技能注册
src/status-tool.js   eda_gateway_status 工具定义
src/upstream.js      upstream.json 读取（诊断显示内置上游版本）
assets/bridge.mjs    来自 easyeda/eext-run-api-gateway 的网关（未修改）
assets/AGENT-SKILL.md 来自 easyeda/eext-run-api-gateway 的技能（未修改）
upstream.json        内置上游的版本 / commit / 文件 SHA-256
scripts/             维护者脚本（sync-upstream.mjs）
cordis.patch.yml     DSH bundle 入口
locale/              中英文插件元数据
docs/                插件详情文档与 README 截图（docs/images/）
```

## 许可证

GNU General Public License v3.0（`GPL-3.0-only`，全文见 [LICENSE](LICENSE)）。

`assets/bridge.mjs` 与 `assets/AGENT-SKILL.md` 来自 [easyeda/eext-run-api-gateway](https://github.com/easyeda/eext-run-api-gateway)，保持 Apache-2.0 许可不变（当前为 2.1.1，commit `3a42dc1f`，完整记录见 [upstream.json](upstream.json)）；Apache-2.0 与 GPLv3 兼容，其许可证副本见 [LICENSES/Apache-2.0.txt](LICENSES/Apache-2.0.txt)。详见 [NOTICE](NOTICE)。
