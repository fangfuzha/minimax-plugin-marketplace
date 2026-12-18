# 可行性调研 Part 2：关键动作可行性与可借鉴的公开实现

## 3. 关键动作是否可行

### 3.1 插件安装目录与启用状态由谁管理

【本机 + 文档】

- 安装目录：`<dataDir>/plugins/<plugin-id>/`，默认 `C:\Users\fangfuzha\.minimax\plugins\`。三个样例都在这里。
- 运行时状态数据库：`C:\Users\fangfuzha\.minimax\v2\sqlite\runtime-state.sqlite`。其中与插件相关的表：
  - `local_runtime_plugin_local_disabled(canonical_root PRIMARY KEY, updated_at_ms)` —— 本地插件禁用名单，当前为空（即三个本地插件都未禁用）。
  - `local_runtime_plugin_official_state(principal_id, deployment, state_json, updated_at_ms)` —— 官方插件安装状态 JSON。
  - `local_runtime_plugin_miniapp_grant` / `local_runtime_plugin_miniapp_permission` —— Mini App 权限授权，当前为空。
- 官方插件缓存：`C:\Users\fangfuzha\.minimax\v2\plugin-cache\official\sha256-tree-v1-<digest>\`。本机有 4 个缓存包（word 1.0.6、excel 1.0.5、browser-use 1.0.22、computer-use 1.1.6）。
- 官方插件状态（`state_json` 摘要）：9 个已安装（browser-use、canvas、computer-use、excel、image-generation、pdf、ppt、video-creater、word），只有 `computer-use` 为 `enabled: true`；每项含 `version`、`archiveSha256`、`contentDigest: "sha256-tree-v1:..."`、`installationPolicy`。
- 第三方市场注册表：`~/.minimax/v2/plugin-marketplaces/registry.json`（asar 中 `MarketplaceRegistry` 的 `stateDir`）。**【本机】该目录不存在**，说明没有注册过第三方市场。

结论：**目录归文件系统，启用状态归运行时 SQLite 与市场状态 JSON；Mini App 没有写这些状态的 API。**

### 3.2 Mini App 的 Node 进程能否写 plugins 目录、能否触发重载

**能否写：技术上能。**【文档：`https://agent.minimaxi.com/docs/miniapp/host/security.md`】

> “Mini App 的 Node 代码以当前用户身份在本机运行，和本地插件、MCP 服务器一样，可以读写用户有权限访问的文件、启动程序、发起网络请求。”
>
> “宿主没有使用 seccomp、seatbelt 等操作系统沙箱……这些权限限制只约束受宿主管理的页面，Node 进程仍未受到操作系统沙箱隔离。”

即 `~/.minimax/plugins` 对 Node 进程没有额外保护，只要有当前用户的 NTFS 权限就能写。

**能否触发重载：没有受支持的接口。** 现有材料互相有出入：

| 来源 | 说法 | 类型 |
| - | - | - |
| `https://agent.minimaxi.com/docs/miniapp/authors/share.md` | 手动复制插件到 `<dataDir>/plugins/<plugin-id>/` 后“重启 MiniMax Code，确认插件已识别并启用” | 【文档】 |
| 同上（Git 仓库导入路径） | 从插件市场「创建 → 轻应用 → 从 Git 仓库导入」，导入完成后“无需重启 MiniMax Code” | 【文档】 |
| `plugin-creator\SKILL.md` | “allow MiniMax Code's automatic local Plugin rescan to finish… A newly discovered local Plugin is enabled by default… Do not ask the user to refresh or restart unless automatic recognition actually fails.” | 【本机内置文档】 |
| `MiniMax-AI/minimax-code` 的 `docs/examples.md` §4 | 本地插件放进目录后刷新 `/plugins`（`Ctrl+R`）；TUI 中移动插件目录后，`/plugins` 刷新前仍显示旧 Skill | 【公开仓库】 |

**综合判断**：桌面端可能有自动 rescan；TUI 需要 `Ctrl+R`；手动复制路径在官方文档里仍写“重启”。**从 Mini App 内部没有任何 API 能主动刷新或重启宿主**，只能提示用户操作，或通过外部命令 / 深链间接影响。

### 3.3 是否有官方 CLI / 命令 / MCP 工具可用于安装

**有 CLI，但本机没装。**

- 官方 CLI 命令【文档：`https://agent.minimaxi.com/docs/cli/configuration.md`】：
  ```bash
  mcode plugin marketplace list
  mcode plugin list
  mcode plugin list --available
  mcode plugin marketplace upgrade
  mcode plugin add <plugin>@official
  mcode plugin enable <plugin>@official
  mcode plugin disable <plugin>@official
  mcode plugin remove <plugin>@official
  ```
  同名插件用 `@official` / `@local` 或 `-m, --marketplace official|local` 区分；支持 `--json`。
- 【公开仓库：`docs/examples.md` §4】明确说：`mcode plugin add <name>@local` 不是本地导入命令；`plugin add` 和 `/plugins` 当前都不接受 GitHub URL、本地路径或任意第三方市场注册；运行时里虽然有 GitHub importer，但 CLI/TUI 没有暴露。
- 【本机】`command -v mcode` 无输出；PATH 中的 `~/.minimax/bin` 只有 `mcode-tools`、`mavis-trash`。`~/.local` 下也没有 `mcode`。**所以在这台机器上，Mini App 无法直接调用 `mcode` CLI。**
- 官方市场搜索工具 `search_plugins` / `request_plugin` 是 **Agent 会话工具**，不是 Mini App 工具。asar 中 `createPluginRecommendation` 的 `exposesDiscovery` 明确排除 Mini App 会话：`profile?.surface === "interactive" && !context.sessionOrigin?.miniApp`。【本机 asar】
- 本会话 `tool_search("plugin marketplace install search_plugins")` 返回 0 个工具【本机】，说明当前会话也没有暴露 `search_plugins`。
- Mini App 的 `context.tool` 只能调用宿主已挂载的 MCP / Connector 工具，不能借此安装插件。

**第三方市场注册**：运行时 `MarketplaceService` 支持 Git / 文件夹市场，但受 `beta.pluginMarketplaces === true` 控制【本机 asar：`dist/main/modules/local-runtime/utility/bundle/dist-FOTQ7EFX.mjs` 第 509975 行】。本机 `config.yaml` 与 `local_runtime_preferences` 中都没有该键，因此**当前为关闭**。社区 README【公开仓库：`MiniMax-AI/mcode-stack`】说桌面端「插件 → 添加市场」正在逐步开放，你的版本可能还没有。

### 3.4 能否做到「安装后立刻可用」

**分级回答：**

1. **下载、校验、展示、生成导入地址**：可以立刻做到。
2. **让宿主识别**：
   - 通过官方 Git 导入 UI（仅 Mini App）：官方文档称“无需重启”，但 Mini App 无法直接打开该 UI。
   - 直接写 `plugins` 目录：宿主会扫描；是否自动刷新**未实测确认**。稳妥做法是用户 `Ctrl+R` 刷新 `/plugins` 或重启。
   - 通过 `mcode plugin ...`：本机无 CLI；且 `add` 不接受本地路径。
3. **启用**：新发现的本地插件默认启用；如果同一目录之前被禁用，会保留禁用状态（`local_runtime_plugin_local_disabled`）。启用/禁用可在 `/plugins` 面板按空格，或 CLI。

因此**不能承诺“点一下立刻可用”**；可以承诺“下载并校验完成后，给出一步式导入指引，最坏情况下重启一次”。

### 3.5 深链与导入入口

【本机 asar：`dist/main/modules/deeplink/index.js` 注释】

```text
minimax://plugin/try?name=xxx          试用指定插件
minimax://plugin/details?name=xxx      打开该本地插件的详情页（插件设置区）
minimax://plugin/boot?name=xxx         把该插件的开机页面设为开机画面
minimax://plugin/marketplace?name=xxx  打开该官方插件的市场详情（Web 端「在桌面端打开」）
```

- 本机实际的 scheme 是 `minimax-cn`：`MCODE_APP_SCHEME=minimax-cn`，注册表 `HKCU\Software\Classes\minimax-cn` 标记为 `URL Protocol`【本机】。因此实际链接是 `minimax-cn://plugin/details?name=<name>`。
- `plugin/try` 的渲染层实现【本机 asar，`out/_next/.../archon/page-*.js`】：先在本地插件列表中查找该名字；若是已安装的 Mini App 且运行时可用，则直接打开；否则跳到首页并在输入框预填插件引用；未启用时提示警告。**它不会安装插件。**
- `plugin/marketplace` 只打开官方市场详情；`plugin/details` 打开本地插件详情。
- `host.navigation.open` 只接受 home / plugins / schedule / settings / session 等固定入口，不接受任意 URL【文档：`security.md`】。

---

## 4. 可借鉴的公开实现

| 项目 | 链接 | 可借鉴内容 |
| - | - | - |
| MiniMax Code 运行时（开源） | https://github.com/MiniMax-AI/minimax-code | `docs/plugins/package-format-v1.md`（包格式、digest、上限）、`schemas/plugins/marketplace-v1.schema.json`、`schemas/plugins/plugin-v1.schema.json`、`tools/validate_marketplace.py`、`tools/publish_marketplace.py`；`docs/examples.md` §4 的 `/plugins` 操作表 |
| 社区插件仓库 | https://github.com/MiniMax-AI/MiniMax-Code-Plugins | `plugins/<owner>/<name>/` 单目录即发布；`npm run create`、`npm run check`；无 catalog JSON；支持 `--extension`；README 明确“不是 MiniMax 背书，也不是完整安全审计” |
| 社区 Mini App 仓库 | https://github.com/MiniMax-AI/MiniMax-Code-MiniApps | `examples/hello-miniapp/`、`plugins/<owner>/<plugin-id>/`、`docs/`、`npm run check`；官方文档将其作为个人开发者分发渠道 |
| MCode Stack 市场 | https://github.com/MiniMax-AI/mcode-stack | 仓库本身即 marketplace；桌面端「添加市场」填 `MiniMax-AI/mcode-stack`；stack 既是插件包也是技能集合 |
| 第三方实测规范 | https://github.com/EveryInc/compound-engineering-plugin/blob/main/docs/specs/minimax-code.md | 对 `@minimax-ai/code` 0.8.4 的实测：本地插件扫描、manifest 优先级、`mcode plugin marketplace add` 在 build 中不可用、安装后需刷新面板 |

桌面端 UI 本身**未开源**（`minimax-code` README 明确“不包含桌面客户端界面源码”），但桌面端的本地运行时与市场服务打包在 `app.asar` 中，可只读分析【本机】。

---
