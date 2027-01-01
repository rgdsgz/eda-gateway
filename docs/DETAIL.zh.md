# EasyEDA 网关（嘉立创EDA）

这个插件把本地的 **Run API Gateway** 接到 DeepSeek Harness：不用手工配 MCP、不用复制技能文件，装好插件后在 DSH 里就能用 `eda_*` 工具操作嘉立创EDA专业版。

## 它做了什么

1. **发现网关**：在状态目录（默认 `%LOCALAPPDATA%\easyeda-gateway`）按 `endpoint.json`、再按端口段 `49800–49809` 探测 `/v1/health`。
2. **按需启动**：默认 `autoStart: false`，没发现网关时不会自动拉起进程，而是进入等待启动状态，需要时在「EDA 监测」面板点击「启动网关」。只有显式配置 `autoStart: true` 时，DSH 插件启动时才会把内置的 `bridge.mjs` 拷到状态目录，用 DSH 自带的 Node 运行时启动并等待就绪——不需要另装 Node。若已有其它客户端启动的网关，始终直接复用。
3. **注册 MCP**：读取 `tokens.json` 的 agent token，向 `http://127.0.0.1:<port>/mcp` 注册名为 `easyeda-gateway` 的 MCP 服务器。
4. **注册技能**：把打包的 `AGENT-SKILL.md` 注册为 DSH 运行时技能 `easyeda-gateway-dsh`，只存在 DSH 内（不写 `~/.claude/skills`，不改 Claude 配置）。
5. **连接诊断**：提供 `eda_gateway_status` 工具。状态不健康时会给出下一步提示，也可以 `{ "retry": true }` 重新探测。
6. **开发者工具与网关启停**：在对话页右上角注册「EDA 监测」按钮，打开悬浮窗实时查看网关、EDA 窗口、任务活动与 bridge 日志（数据经宿主侧受保护的同源路由提供，token 不下发浏览器）。悬浮窗可拖动标题栏移动、拖八条边/四个角缩放（最小 420×320），双击标题栏恢复默认；位置与大小保存在 localStorage，移动、缩放或 DSH 窗口尺寸变化时都会夹紧在 DSH 视口内并预留标题栏安全区，窄于 580px 时切换为紧凑布局。面板底部可以直接「启动网关」，或在二次确认后「终止网关」：默认没有已运行网关时面板显示「网关未启动 / 等待启动」，不会自动拉起；点击「启动网关」后才启动并注册 MCP。「重试连接」只负责重新发现/复用已有网关。终止前会核对进程命令行确实指向当前状态目录的 `bridge.mjs`，发送 `SIGTERM` 并等待进程退出、端口释放，再注销 MCP 并把状态切到 `stopped`；保留 tokens/config/日志，可随时一键重启。上游只允许已配对面板的 panel 令牌访问 `/v1/activity` 与 `/v1/logs`，宿主读取 `tokens.json` 中的一个 panel 令牌仅用于这两个运维接口，agent 令牌仍只用于 `/v1/status` 与 MCP；令牌不会进入诊断报告、快照或日志。窗口列表只保留可调度 EDA 窗口（`consumer === true`），扩展状态面板等非 consumer 运维连接不计数、不展示。

## 安装后你会得到

- 13 个 MCP 工具：`mcp__easyeda-gateway__eda_context`、`..._eda_api`、`..._eda_project`、`..._eda_library`、`..._eda_call`、`..._eda_script`、`..._eda_pcb`、`..._eda_schematic`、`..._eda_check`、`..._eda_export`、`..._eda_task`、`..._eda_view`、`..._eda_order`；
- 技能 `easyeda-gateway-dsh`（DSH 的技能按作用域层同名覆盖全局层，改用独立名字可避开 Claude Code / Skills Manager 里同名 `easyeda-gateway` 技能的遮挡）；
- 工具 `eda_gateway_status`。
- 对话页右上角「EDA 监测」按钮与可拖动、可缩放的实时监测悬浮窗（概览 / 活动 / 日志，2 秒轮询；支持刷新、重试连接、启动网关与二次确认终止网关；自动记忆位置与大小并随 DSH 窗口收缩夹紧）。

## 多窗口（内置上游 2.1.1）

EDA 扩展有多开窗口时，`/v1/status` 会列出全部窗口；MCP 工具可加 `window` 参数（clientId、工程名或工程 UUID）指定目标。只开一个窗口时无需传。某个窗口正在执行任务时，新任务会进入队列等待，而不是整体返回「EDA 忙」。

## 可信 EDA 站点（0.5.5）

内置上游 2.1.1 支持私有化 / 自定义域名的 EDA 页面：在状态目录 `%LOCALAPPDATA%\easyeda-gateway\config.json` 里写 `"edaOrigin": "https://eda.example.com"`（带协议），该来源的页面会像公有云站点一样被信任，可以自动配对，不再要求手工输入配对码。上游原本从服务包自带的 `config.json` 读取该字段并在启动时把它从合并配置中移除；本插件把 `bridge.mjs` 直接部署在状态目录里，所以 0.5.5 的部署副本在每次写回配置时会保留这个字段，重启后自定义站点仍然有效。未配置时行为与之前一致。

由插件启动的网关（面板手动启动，或配置 `autoStart: true` 时自动启动）默认设置 `EASYEDA_GATEWAY_NO_CLIPBOARD=1`，不再把配对码写入系统剪贴板；配对码仍可通过 `eda_gateway_status` 或本地 `/v1/health` 获取。需要恢复上游默认行为时，启动插件进程前设置 `EASYEDA_GATEWAY_NO_CLIPBOARD=0`。

## 主机侧兼容修复（0.5.1）

内置 [`assets/bridge.mjs`](../assets/bridge.mjs) 仍是上游原文。由本插件启动的网关会在状态目录的部署副本末尾追加引导代码并加载同目录的 `bridge-runtime.mjs`，在 Node 宿主侧修正以下问题；其它 agent 已启动的旧进程需在「EDA 监测」面板终止并重新启动后才会带补丁。

- **写入 D:\ 等工作区路径**：带绝对 `path` 的 `eda_export`、`eda_view` 的截图/渲染动作和 `eda_library.render_entry`，由 EDA 先写宿主提供的临时暂存文件，写完再由宿主复制到请求路径并清理暂存文件。成功返回 `saved: true`、原始 `path`、`bytes`、`hostStaged: true` 与传输说明警告；目标已存在且没有 `overwrite: true` 时返回 `SAVE_FAILED`，不会覆盖。无路径调用及浏览器版 base64 契约不变。
- **可操作的网络标签**：`eda_schematic add_net_label` 改走 EDA Source 层 `sch_SourcePrimitiveAttribute.addNetLabel`，返回真实 `primitiveId`（`via: "source"`）。ID、工程/原理图/图页身份与网络名持久化在网关状态目录的 `bridge-net-labels.json`，重启后仍可操作。Source 放置不会自动吸附，须让标签端点落在导线/引脚上并用 `get_netlist` 核对连接。
- **移动与删除**：`eda_schematic move_components` 的 `items` 可以直接写 `{ primitiveId, x, y, rotation?, mirror? }`，也可与元件项混排；标签项走 Source 层 `updateNetLabel`，返回 `via: "source"`、`verify: null`，稍等或保存后用网表/截图确认。原有的 `delete_primitives` 可用返回的 ID 删除标签并清理登记。旧版 EDA 无 Source API 时回退到 canvas 并提示 ID 不可用。

## 更新

从 npm 包 `dsh-eda-gateway` 安装后，在 DSH 的 **插件 → 已安装 → dsh-eda-gateway → 版本** 区块里可以检查并安装更新；更新由 DSH 的插件管理器完成，本插件不自行联网。从本地路径、Git 或 tarball 安装的副本不会显示版本区块。内置上游资产自 0.3.0 起随上游同步（当前 `eext-run-api-gateway` 2.1.1）；0.5.1 起插件管理的部署副本会附带上述宿主侧兼容修复。

## 开始之前

- 系统：Windows 10/11；DSH 0.3.x（≥ 0.3.0-rc.5）或 0.4.x（≥ 0.4.0-rc.2；0.5.3 已在 0.4.0-rc.2 验证）。
- 嘉立创EDA专业版中已安装 **Run API Gateway** 扩展。
- 在 EDA 中打开 **Run API Gateway** 面板并开启桥接，保持面板打开（关掉面板会断开连接）。面板里没收到任务时，DSH 工具会返回 `EDA_NOT_CONNECTED`。

## 配置项

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `gatewayHome` | `%LOCALAPPDATA%\easyeda-gateway` | 网关状态目录；未设置时也读取环境变量 `EASYEDA_GATEWAY_HOME` |
| `serverName` | `easyeda-gateway` | MCP 服务器名，工具前缀为 `mcp__<serverName>__*` |
| `portRange` | `[49800, 49809]` | 发现/启动网关的端口段（最多跨 200 个） |
| `autoStart` | `false` | 未发现网关时是否在插件启动时自动启动内置 bridge。默认 `false` 按需启动：面板显示等待启动，点击「启动网关」才显式启动；设为 `true` 恢复旧行为。已有网关始终复用 |
| `probeTimeoutMs` | `1500` | 单次健康探测超时 |
| `startupTimeoutMs` | `15000` | 启动网关（手动按需启动或 `autoStart: true` 自动启动）后等待就绪的超时 |
| `toolCallTimeoutMs` | `630000` | DSH MCP 客户端单次工具调用超时（最大 `3600000`）；上游 `eda_pcb` 任务上限 `600000` |
| `toolLoading` | `eager` | `eager` / `on-demand` |

长耗时的 `eda_pcb` 操作（如自动布线）最多可跑 600 秒。DSH MCP 客户端默认 60 秒就报 `REQUEST_TIMEOUT` / `MCP_TIMEOUT`，此时 EDA 还在忙，紧接着的调用可能看到 `EDA_NOT_CONNECTED`。0.2.3 起插件默认把 `toolCallTimeoutMs` 设为 630000；超时后不要马上重试写操作，先确认 EDA 界面的真实状态。

## 与其它 agent 的网关共用

默认状态目录就是上游 Run API Gateway 的默认目录：若 Claude Code 或其它客户端已经启动了一个 `easyeda-gateway`，DSH 会直接接入（`mode: attached`），不会重复启动，并可在「EDA 监测」面板中查看或终止它。若没有，默认按需启动（`autoStart: false`）不会自动拉起，需要时在面板点击「启动网关」显式启动内置 bridge（`mode: spawned`）；只有配置 `autoStart: true` 才会在 DSH 插件启动时自动拉起。停用/卸载插件不会杀掉网关进程（它可能与其它客户端共享）。只有你在「EDA 监测」面板中显式点击并二次确认「终止网关」时，插件才会校验进程命令行后终止当前 `gatewayHome` 对应的本地网关；如果它正被其它 agent 共用，请先确认再操作。

EDA 扩展同一时刻只连接一个网关，所以不要让两个网关同时监听并期待都收到任务。若希望 DSH 使用完全独立的状态目录，可改 `gatewayHome`；但要先停掉已有网关并了解扩展会重新发现到它选中的那个网关。

## 排查

先调用 `eda_gateway_status`，看 `phase`、`eda.connected`、`lastError`、`upstream` 与 `hints`。常见错误码：

- `EDA_NOT_CONNECTED`：EDA 面板没开/没开启桥接 → 打开 Run API Gateway 面板并点「开启桥接」；
- `EDA_GATEWAY_NO_TOKEN` / `EDA_GATEWAY_UNAUTHORIZED`：状态目录 token 缺失或失效 → 让 EDA 重新配对（重新开启桥接）；
- `EDA_GATEWAY_UNAVAILABLE`：需要启动但没有网关可复用且启动/连接失败 → 检查端口占用、`gatewayHome`、手工运行 `node bridge.mjs` 看错误输出；默认按需启动且没有网关时不报错，而是 `idle`（等待启动）；
- `EDA_GATEWAY_MCP_REGISTER_FAILED`：DSH 侧 MCP 注册失败，常见是服务器重名 → 改 `serverName`。
- `EDA_GATEWAY_NOT_MANAGED`：状态目录里没有可识别的 endpoint（或 `endpoint.json` 不可信），未终止任何进程；
- `EDA_GATEWAY_STOP_UNVERIFIED`：进程存活但命令行无法确认指向当前 `gatewayHome` 的 `bridge.mjs`，为防误杀拒绝发送信号；
- `EDA_GATEWAY_STOP_TIMEOUT` / `EDA_GATEWAY_STOP_FAILED`：等待退出超时或发送信号失败；
- `EDA_GATEWAY_STOP_PORT_BUSY`：网关进程已退出，但端口仍响应 `/v1/health`（可能有其它网关/服务占用）；此时 MCP 已注销、状态为 `failed`，`lastError.gatewayGone` 为 `true`。

默认没有可复用网关时，`phase` 为 `idle`（等待启动），插件不会自动拉起进程。使用面板的「终止网关」或「启动网关」后，`phase` 会先进入 `stopping` / `starting`，成功后为 `stopped` / `ready`。`eda_gateway_status({ "retry": true })` 会重新发现并复用已运行网关；只有在 `autoStart: true` 时才会在未发现网关时自动启动（因此 `stopped` 时 `retry` 也只在 `autoStart: true` 下等同重新启动，默认按需模式请点击「启动网关」）。终止只影响本机网关进程，不会关闭 EDA 扩展面板，重新启动后扩展会自动重连。
