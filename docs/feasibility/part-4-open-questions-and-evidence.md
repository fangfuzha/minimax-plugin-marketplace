# 可行性调研 Part 4：未确认项与证据附录

## 7. 未确认项

| 问题 | 现状 | 如何确认 |
| - | - | - |
| Node 写入 `plugins` 后桌面端是否自动 rescan，还是必须重启 | 官方 `share.md` 说手动复制要重启；内置 `plugin-creator` 说自动 rescan；TUI 需 `Ctrl+R` | 在临时 profile 实测：写包 → 观察插件列表与 MCP 工具是否出现，记录耗时 |
| 当前桌面版本是否显示「添加市场」 | 运行时受 `beta.pluginMarketplaces` 控制；本机未开启；社区 README 说逐步开放 | 在有该 UI 的版本上实测，或查 `config.yaml` 的 `beta` 配置 |
| `mcode plugin marketplace add` 是否接受任意 Git URL / owner-repo | 运行时服务支持；公开文档只写 list / upgrade；实测文章说 0.8.4 报“不可用” | 在安装了 CLI 的机器上运行 `mcode plugin marketplace --help` |
| Mini App 能否打开 Git 导入 UI | 没有找到对应深链或 `host.navigation.open` 入口 | 查宿主 API 更新或实测 |
| 第三方市场是否有签名机制 | 市场服务代码中未发现签名验证 | 阅读 `minimax-code` 最新源码或询问官方 |
| `mcode` CLI 与桌面端是否共用同一运行时状态 | 文档说共用数据目录；本机未装 CLI | 安装 CLI 后对比 `mcode plugin list --json` 与桌面端面板 |

---

## 8. 证据附录

### 8.1 本机文件与片段

- `C:\Users\fangfuzha\.minimax\plugins\deepwiki\.minimax-plugin\plugin.json`：`schemaVersion: 1`，`mcpServers: ["deepwiki.mcp.json"]`，`skills: ["skills/deepwiki/SKILL.md"]`。
- `C:\Users\fangfuzha\.minimax\plugins\context7\.minimax-plugin\plugin.json`：同上结构，MCP 指向 `context7.mcp.json`。
- `C:\Users\fangfuzha\.minimax\plugins\ai-quota-dashboard\.minimax-plugin\plugin.json`：`apps: []`、`mcpServers: []`、`skills: []`；`category: "Business"`。
- `...\ai-quota-dashboard\package.json`：`{"mcode":{"schemaVersion":2,"miniApp":"./miniapp/miniapp.json"}}`。
- `...\ai-quota-dashboard\miniapp\miniapp.json`：见 2.3 全文。
- `...\ai-quota-dashboard\miniapp\node\server.mjs`：`start(context)`、`context.pluginRoot`、`context.dataDir`、`context.listen`、`context.signal`；`node:http`、`node:fs/promises`；无外部依赖。
- `C:\Users\fangfuzha\.minimax\v2\sqlite\runtime-state.sqlite`（只读查询）：
  - `local_runtime_plugin_local_disabled`：`canonical_root`、`updated_at_ms`；当前 0 行。
  - `local_runtime_plugin_official_state`：1 行；`deployment: "cn-prod"`；`state_json` 含 9 个安装项与 `contentDigest`。
  - `local_runtime_plugin_miniapp_grant` / `_permission`：当前 0 行。
- `C:\Users\fangfuzha\AppData\Local\Programs\MiniMax Code\resources\app.asar`：
  - `package.json`：`"name": "@mmx-agent/electron"`、`"version": "3.1.27"`、`"main": "dist/main/bundle/index.cjs"`。
  - `dist/main/modules/deeplink/index.js`：`minimax://plugin/try?name=xxx` 等注释。
  - `dist/main/modules/deeplink/plugin-marketplace.js`、`plugin-boot.js`、`plugin-details.js`、`plugin-try.js`。
  - `dist/main/modules/local-runtime/utility/bundle/dist-FOTQ7EFX.mjs`：
    - `MarketplaceRegistry` 的 `stateDir = path.join(dataDir, "v2", "plugin-marketplaces")`、`registryFile = registry.json`。
    - `isEnabled: () => dependencies.configGetter().beta?.pluginMarketplaces === true`。
    - `MarketplaceService` 方法：`list`、`add`、`refresh`、`setAutoUpdate`、`remove`、`listEntries`、`getEntry`、`install`、`update`、`describeInstalled`。
    - `CATALOG_FILES = [".agents/plugins/marketplace.json", ".claude-plugin/marketplace.json"]`。
    - `COMPATIBLE_PLUGIN_DIRECTORY = ".claude-plugin"`。
    - `SEARCH_TOOL = "search_plugins"`；`exposesDiscovery` 排除 `context.sessionOrigin?.miniApp`。
- `C:\Users\fangfuzha\.minimax\bin\mcode-tools.cmd`：按 `MCODE_REGION` 分发到 `mcode-tools-cn.cmd` 或 `mcode-tools-global.cmd`；本机只有 cn 版本。
- `MCODE_APP_SCHEME=minimax-cn`（环境变量）；`HKCU\Software\Classes\minimax-cn` 为 `URL Protocol`。
- PATH 上 `command -v mcode` / `minimax` / `mavis` 均无结果；`node` 为 `/c/nvm4w/nodejs/node`（v26.12.1）。

### 8.2 官方文档 URL

- 文档索引：https://code.minimax.cn/docs/llms.txt
- 插件市场：https://agent.minimaxi.com/docs/code/agents/plugins.md
- 插件开发与上架：https://agent.minimaxi.com/docs/code/agents/plugin-submission.md
- CLI 配置（Plugin 命令）：https://agent.minimaxi.com/docs/cli/configuration.md
- Mini App 安全模型：https://agent.minimaxi.com/docs/miniapp/host/security.md
- Mini App Node 运行时：https://agent.minimaxi.com/docs/miniapp/authors/node-runtime.md
- Mini App 上架与分享：https://agent.minimaxi.com/docs/miniapp/authors/share.md
- Mini App 包结构与清单：https://agent.minimaxi.com/docs/miniapp/authors/package.md
- Mini App 功能一览：https://agent.minimaxi.com/docs/miniapp/features.md
- 扩展能力：https://agent.minimaxi.com/docs/code/agents/extensions.md

### 8.3 公开仓库文件

- https://github.com/MiniMax-AI/minimax-code
  - `docs/plugins/package-format-v1.md`
  - `docs/plugins/README.md`
  - `docs/examples.md`（§4 Manage plugins）
  - `docs/plugins/host-bindings.md`
  - `schemas/plugins/marketplace-v1.schema.json`
  - `schemas/plugins/plugin-v1.schema.json`
- https://github.com/MiniMax-AI/MiniMax-Code-Plugins
  - `README.md`、`CONTRIBUTING.md`、`docs/plugin-compatibility.md`、`docs/security-model.md`、`docs/architecture.md`
  - `examples/hello-mcode`、`examples/hello-mcode-mcp`、`examples/hello-mcode-extension`
- https://github.com/MiniMax-AI/MiniMax-Code-MiniApps
  - `examples/hello-miniapp/`、`plugins/<owner>/<plugin-id>/`
- https://github.com/MiniMax-AI/mcode-stack
  - `README.md` / `README_ZH.md`、`stacks/ronny`、`stacks/jiachen`、`stacks/req-tpm`、`stacks/youfang`
- https://github.com/EveryInc/compound-engineering-plugin/blob/main/docs/specs/minimax-code.md

> 说明：公开仓库的 README 与文档是第三方/官方作者写的说明，不等于运行时行为；本报告把“文档说法”和“本机代码/状态”分开标注，冲突处保留双方并列为“未确认”。

---
