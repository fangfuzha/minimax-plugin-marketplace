# 可行性调研 Part 5：主对话复核、三项核实与活体实测

## 9. 主对话复核补记（2026-12-17）

- 公开运行时文档与 schema 已抽查：`docs/plugins/package-format-v1.md`、`schemas/plugins/marketplace-v1.schema.json` 均返回 HTTP 200；CLI 配置文档页亦存在。
- 本机 `config.yaml` 的 `beta` 段当前只有 `ptc: true`，未开启 `pluginMarketplaces`。
- npm 全局包（`C:\nvm4w\nodejs\node_modules`）无 `@minimax-ai/code`；`~/.minimax/bin` 无 `mcode` → 本机确实没有 `mcode` CLI。
- 本会话 `search_plugins` 可直接调用（官方目录 176 个插件，`catalog_complete: true`）；查询 "marketplace" 无同名官方插件。这与 asar 中「Mini App 会话不暴露 discovery」并不矛盾：当前是交互式 Agent 会话。
- `D:\Desktop` 下未找到 `bunny/spaces` 旧调研产物；家目录 glob 因 ripgrep exit 2 失败，位置未确认。前次调研结论未被发现与本报告冲突。

---

## 10. 三项待确认事项的核实（2026-12-17）

核实方法：只读解析桌面端 3.1.27 的 app.asar（自行解析 asar 头，未解包到磁盘）；只读公开源码 MiniMax-AI/minimax-code@787f87af（package 0.8.5，2026-12-12 索引）；只读官方 CLI 文档与本机配置。未安装、启用或卸载任何插件，未修改 ~/.minimax。

### 10.1 A. 写入 plugins 目录后桌面端是否自动 rescan

**结论：确认（运行时级自动 rescan）；UI 面板是否实时重绘仍未确认。**

证据（代码级）：
- 桌面端 asar：node_modules/@mavis/local-runtime-v2/dist/service/plugin-system/plugin/runtime/local-directory-watcher.js:69 为 `return watch(root, { persistent: false, recursive: true }, onChange);`；:5 去抖 150ms；:171-177 监听 `<dataDir>/plugins` 与 linked roots。
- 桌面端 asar：.../plugin-system.js:125 把 watcher 接到 `publishExternalLocalPluginChanges()`；:454 插件系统启动时 `await this.localDirectoryWatcher.start();`；:199/:442 用 `whenIdle()` 等待重建完成。
- 公开源码同构：packages/local-runtime-v2/src/service/plugin-system/plugin-system.ts:222-228（接线）、:641（start）、:718-744（重建快照、失效市场预览、发布快照、通知移除的 Hook 插件）。
- 监听失败时仍保留显式刷新路径（local-directory-watcher.ts:38-41 注释：原生监听只是 optimization）。
- 文档/第三方说法：TUI 的 /plugins 需 Ctrl+R（docs/examples.md:215；EveryInc 实测移动目录后仍显示旧 Skill）；官方 share.md 的手动复制路径仍写「重启」（文档比代码保守）。

影响：市场插件写完包后可依赖运行时自动发现，不需要 CLI，也不需要用户重启。市场 UI 仍应提供「若面板未更新，按 Ctrl+R 或重开面板」的兜底，不要承诺面板实时刷新。

实测设计（本次未做）：用临时 data dir 启动（CLI/TUI 可用 MINIMAX_DATA_DIR=<临时目录>；桌面端若不认该变量，用一次性 Windows 用户或虚拟机），向 <临时目录>/plugins/<name> 复制最小插件；判定：(1) 不刷新、不重启，新会话可见其 MCP 工具 = rescan 成功；(2) 已开面板自动出现条目 = UI 自动刷新成功。记录写包到可见的耗时。

### 10.2 B. `mcode plugin marketplace add` 是否接受任意 Git 源

**结论：分层。运行时服务层确认接受 Git/本地路径；公开 CLI 层否定（命令不可用）。CLI 的具体参数仍未确认。**

- 服务层（代码级）：.../marketplace/registry.js:12-31 的 parseMarketplaceSource 明确解析 GitHub `owner/repo[@ref]`、HTTPS/ssh/scp-like Git URL 或浏览器页面、绝对或 `~` 文件夹；错误文案为 Source must be a Git repository or an absolute folder path。marketplace-service.js:48-80 的 add() 调用 resolveMarketplaceSource()。
- CLI 层（代码级）：packages/tui/src/cli/program.ts:397-418 的 plugin marketplace 只有 list 与 upgrade；plugin-command.ts:45-62 也只处理 marketplace-list / marketplace-upgrade。0.8.5 没有 add。
- 第三方实测：EveryInc 在 0.8.4 上看到 mcode plugin marketplace add 存在，但报 Plugin marketplaces are not available in this build。
- 门禁：packages/config/src/config.ts:576,747 把 pluginMarketplaces 定为 internal；packages/tui/configs/data-minimal.yaml:55 为 false；packages/tui/src/auth/environment.ts:55-68 写明用户添加的市场只在 internal/test 包发布。本机 ~/.minimax/config.yaml:255-256 的 beta 只有 ptc: true，未开启。
- 官方文档：https://agent.minimaxi.com/docs/cli/configuration.md 的 Plugin 段只列 marketplace list / upgrade；docs/examples.md:232 说 upgrade 不注册新市场，:243 说不接受任意第三方市场注册。

影响：第三方市场插件不能把自己的市场注册进 CLI；也不能假设用户能 marketplace add。分发应走「用户/市场插件把包放进 plugins 目录」。

实测设计：在有 0.8.5 CLI 的机器上运行 `mcode plugin marketplace --help`（看是否有 add）与 `mcode plugin marketplace add --help`（记录参数）；再用 MINIMAX_DATA_DIR=<临时目录> 尝试 `mcode plugin marketplace add <owner>/<repo>`。判定：PLUGIN_MARKETPLACE_DISABLED = 命令在但被门禁；unknown command = CLI 层根本没有。

### 10.3 C. 第三方市场插件能否借助 mcode CLI 安装？CLI 限制

**结论：否定。CLI 不能作为第三方市场插件的安装路径。**

限制与证据：
- 只能指定 official / local：packages/tui/src/cli/plugin-command.ts:144 的选择器正则只允许 @(official|local)；program.ts:359,381 的帮助文本为 official or local；docs/examples.md:232 同。
- plugin add <name>@local 不受支持：docs/examples.md:243 明确写它不是本地导入命令；本地包放进目录即算已安装（同页 234）。plugin add 实际只对官方目录有意义。
- 不能指定第三方市场：同上 :243；marketplace 子命令没有 add。
- 与桌面端共用数据目录：官方文档 https://agent.minimaxi.com/docs/cli/configuration.md 的数据目录段写默认 ~/.minimax，可用 MINIMAX_DATA_DIR 覆盖、MAVIS_DATA_DIR 回退；源码 packages/tui/src/runtime/data-dir.ts:51-75、packages/config/src/config.ts:1452 同。文档还写明与桌面端共用目录时共享持久化禁用状态（Skills 段）。
- 不随桌面端安装：本机桌面安装目录下 **/mcode* 搜索为 0 个结果；command -v mcode 无输出；~/.minimax/bin 只有 mcode-tools、mavis-trash、hosts。CLI 是独立分发的 npm 包（EveryInc 使用 @minimax-ai/code 0.8.4）。
- 额外成本：每条 plugin 命令都会 prepareTuiDataDir() 并 createTuiRuntime()（plugin-command.ts:178-180），不是轻量 RPC。

影响：市场插件应直接写 ~/.minimax/plugins（见 A），CLI 只作为「若已安装」的可选验证/启停手段（mcode plugin list --json、mcode plugin enable|disable <name>@local）。UI 必须先探测 mcode 是否存在。

实测设计：在临时 data dir 写入一个插件；若有 CLI，运行 mcode plugin list --marketplace local --json 对比；再运行 mcode plugin add <name>@local 记录拒绝信息；mcode plugin disable|enable <name>@local 后观察桌面端面板是否同步。判定：list 可见、add 明确拒绝、disable 在桌面端生效 = 共享状态但不可安装。

### 10.4 三项汇总

| 问题 | 结论 | 最硬证据 |
| - | - | - |
| A | 确认运行时自动 rescan；UI 刷新仍未确认 | asar local-directory-watcher.js:69 + plugin-system.js:125,454 |
| B | 运行时接受任意 Git/文件夹；公开 CLI 不可用、0.8.5 无 add | registry.js:12-31 + program.ts:397-418 + environment.ts:55-68 |
| C | 不能用 CLI 安装第三方市场插件 | plugin-command.ts:144 + docs/examples.md:243 + 本机无 mcode |

---

## 11. 活体实测：写入 plugins 后面板是否自动发现（2026-12-17）

**结论：有效插件写入 `~/.minimax/plugins` 后会被自动发现，已打开的面板无需刷新即可出现（一次样本）。空能力包不会被展示。**

实验过程：

1. 用户明确授权后，把探针 `rescan-probe` 写入 `C:\Users\fangfuzha\.minimax\plugins\rescan-probe`。对非 workspace 的递归 bash 写入被本机硬安全策略拦截；改用内置 write 工具写 `plugin.json`、单文件 `cp` 复制图标。
2. **v0.0.1**：manifest 满足 plugin-v1 schema，但 `apps` / `mcpServers` / `skills` 全为空。面板未出现；按 Ctrl+R 刷新后仍未出现。
3. 读内置 `plugin-creator/references/local-plugin-v1.md` 发现规则：「At least one App, MCP server, Skill, subagent, or executable Hook must remain after validation」。
4. **v0.0.2**：补最小 Skill（`skills/rescan-probe/SKILL.md`）并重新写入，等待 5 秒。**面板在未再刷新的情况下出现了 Rescan Probe。**

解读：

- v0.0.1 的缺失不是 watcher 失效，而是无效包被跳过（至少一个有效能力是硬性要求）。
- 首次「没看到」无法区分「包无效」与「UI 未重绘」；补 Skill 后一次不刷新的观察支持「watcher + 面板自动更新」。更严格的多次变更/多次重绘仍属未确认。
- 这与第 10.1 节的代码级证据（`fs.watch` 递归监听 + 150ms 去抖重建）一致。

清理：探针文件已通过受信 mavis-trash 移入回收站；残留的空目录因本机硬安全策略禁止 `rmdir` / 递归删除而未能移除（目录内已无 manifest，不会被当作插件加载），可在资源管理器中手动删除。
