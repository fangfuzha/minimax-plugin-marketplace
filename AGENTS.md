# AGENTS.md

本文件供 coding agent 在本仓库工作时参考。先读代码与 [docs/engineering.md](docs/engineering.md)、[docs/api-and-security.md](docs/api-and-security.md)，再动手改。

## 项目身份与不可变约定

- 项目：MCode 第三方插件市场 Mini App（Mini App + 本地 Node 后端），纯 Node 内置模块实现。
- 唯一可发布的插件包：`minimax-plugin-marketplace/`（仓库根是 GitHub 仓库，另含 `.github/workflows/`、`scripts/`、`docs/`、`tests/`、`examples/`、`AGENTS.md` 与根订阅清单）。
- pluginId / manifest name：`minimax-plugin-marketplace`；显示名：插件市场；作者：fangfuzha；版本：1.4.0；surface：`/marketplace`。
- 源索引文件名：`minimax-plugin-bazaar.json`（`schema_version: "1"`）；仓库清单订阅源为任意 `.txt`。
- 根 `minimax-plugin-repo-list.txt` 是内置订阅源 `builtin-repo-list`（`kind: 'list'`、`builtin: true`）：本地清单与官方仓库 `https://github.com/fangfuzha/minimax-plugin-marketplace` 的同名清单合并，可刷新/启停、不可删除；当前含 `https://github.com/fangfuzha/minimax-code-plugins`。
- 插件包结构：`.minimax-plugin/plugin.json`、`miniapp/`、`icon.png`/`icon-dark.png`、`package.json`（`private: true`，`scripts.test` = `node ../tests/server.test.mjs`）。
- 仓库根 `.gitignore` 是放行策略：默认忽略 `*`，显式放行 `.github/`、`scripts/`、`minimax-plugin-marketplace/`、`tests/`、`docs/`、`examples/`、根 `README.md`、`AGENTS.md`、根 `minimax-plugin-repo-list.txt`，并兜底忽略 `/dist/`、插件包内 `dist/` 与 `node_modules/`；新增顶层文件必须同步放行。
- 除非用户明确要求，不要改动 pluginId、manifest name、surface 路径或 `minimax-plugin-bazaar.json` 约定。

## 常用命令

在仓库根运行：

```bash
node tests/server.test.mjs          # 138 项测试（42 个套件文件），必须全过
node scripts/check-version.mjs      # 清单/package/health 版本一致性
for f in $(find minimax-plugin-marketplace/miniapp/node tests scripts -name '*.mjs'); do node --check "$f"; done
for f in $(find minimax-plugin-marketplace/miniapp/client/js -name '*.js'); do node --input-type=module --check < "$f"; done
node scripts/sync-local.mjs         # 同步插件包到本地安装目录（--dry-run 仅预览）
node scripts/release.mjs pack       # 生成 dist/ ZIP 与 .zip.sha256（--check-tag vX.Y.Z 校验 tag）
git tag -a vX.Y.Z -m "Release vX.Y.Z" && git push origin vX.Y.Z  # 发布：推送 annotated tag 才触发 Release
```

**改动加载到本地插件（既定流程）**：任何对 `minimax-plugin-marketplace/` 的代码/样式/清单改动完成后，自动运行 `node scripts/sync-local.mjs`，再调用 `miniapp` 工具的 `restart`（`pluginId: minimax-plugin-marketplace`），无需等待用户再次要求；`--version 0.9.0` 仅用于自更新流程测试。

## 发布约定

- 发布以推送 annotated tag `v<version>` 为准：`release.yml` 由 `v*` tag 触发（测试 → `release.mjs pack --check-tag "$GITHUB_REF_NAME"` → `gh release create` 上传 `minimax-plugin-marketplace-<version>.zip` 与 `.zip.sha256`）。仅改版本号、commit 或 push main 不算发布，不会创建 GitHub Release。
- 发布前校验：版本与文档同步后运行 `check-version`、测试、语法检查与 `release.mjs pack --check-tag v<version>`。
- 在 main HEAD 打 tag 并推送，等待 Release 工作流成功；核验 latest release 非 draft/prerelease，且 ZIP 资产 digest 与本地 pack 的 `.zip.sha256` 一致。

## 模块地图（详见 docs/engineering.md）

- 后端 `minimax-plugin-marketplace/miniapp/node/server.mjs` + `lib/`：`http`/`router`/`routes/*`（含 `routes/backups.mjs`）、`sources` 门面（source-url/index-format/repo-list/source-store/source-conflicts/catalog）、`packages` 门面、`net`、`download`、`git-download`、`gh-download`、`zip`、`installed`、`markers`、`ownership`、`backups`、`swap-journal`、`coordination`、`install-previews`、`pending-actions`、`miniapp-permissions`、`index-permissions`、`settings-store`、`log-service`、`storage`、`self-update`、`sync-service`、`plugins-dir`、`plugin-data`、`inbox`、`reveal`。
- 前端 `minimax-plugin-marketplace/miniapp/client/index.html` + `css/`（tokens/base/layout/components/views）+ `js/`（main/state/api/request-queue/dom/icons/models/audit/feedback/theme/color-picker/slider/scrollbar/picker/dialogs/markdown/shell/refresh-button/update-indicator + `i18n/` + `views/`（market/installed/backups/sources/drawer/settings/logs））。
- `tests/`（仓库根，不随插件发布）：`server.test.mjs`、`helpers.mjs`、`real-state.mjs`、`fixtures/` 与 `suites/`（42 套件 138 项）。
- `examples/`：示例源索引与仓库清单。

## 硬性红线

- 后端纯 Node 内置模块，不引入任何 npm 第三方依赖。
- 前端为原生 ES Modules：无打包器、无第三方库、无循环依赖；不得引用任何 http(s) 外部资源（CDN、字体、图片、脚本），图标全部内联 SVG（详见 [docs/engineering.md](docs/engineering.md)）。
- `zh.js` 与 `en.js` 键集合必须一致；渲染路径不得硬编码中文；后端错误码必须在前端 `errors.<code>` 提供中英映射。
- 安全边界不得放宽：请求信任校验（Host/Origin/X-Requested-With）、`safeFetch` SSRF 防护、下载/ZIP/路径校验、安装标识、拒绝带凭据的 URL（详见 [docs/api-and-security.md](docs/api-and-security.md)）。
- 日志绝不记录 Token、Authorization 头或设置请求体（设置只记字段名）（详见 [docs/api-and-security.md](docs/api-and-security.md)）。
- managed/external 边界：只有带合法安装标识（marker + 归属见证）的插件可更新/卸载，外部安装插件不得覆写；直接安装必须先预览并使用一次性 `previewToken`；插件包不得自带保留的归属见证文件；自我更新固定使用官方仓库（详见 [docs/usage.md](docs/usage.md)、[docs/development.md](docs/development.md)）。
- 设置页不放说明性 hint，不用原生 `<input type="color">`，消息提示无常驻状态栏；保留 `success`/`warning`/`danger` 语义色（详见 [docs/ui-and-settings.md](docs/ui-and-settings.md)、[docs/settings.md](docs/settings.md)）。
- 版本同步：修改版本号时同步 manifest、`package.json`、health `VERSION`、README、docs 与测试断言，并运行 `node scripts/check-version.mjs`。
- 测试不得写真实 MiniMax Code 数据目录或访问真实网络，使用临时目录与本地 fixture。
- 文件读写使用内置 read/write/edit 工具；删除用单条顶层 `rm` 字面量路径。
- 只修改与任务相关的工作区内容，不为完成任务擅自扩大范围。

## 环境（已核实）

- `pluginsDir` 解析：`MARKETPLACE_PLUGINS_DIR` 非空优先；否则从 `context.dataDir` 的 `<数据根>/v2/plugin-data/...` 推导 `<数据根>/plugins`；无法推导才回退 `path.dirname(context.pluginRoot)`。`pluginRoot` 是宿主临时运行副本，不能作为安装位置。
- `MARKETPLACE_ALLOW_FILE=1` 仅在本地测试时允许 `file://` 源。

## 文档规则

- 单个 Markdown 文档 ≤160 行，并尽量 ≤12KB；超出按主题拆分到 `docs/`。
- 一份文档只讲一个主题，不重复其他文档的大段内容，改用相对链接互相引用。
- 不写逐版本历史流水账、已移除功能的变更史或过时的临时流程/分工。
- 功能、源格式、API/错误码、设置/界面、工程结构、版本或测试入口变化时，同步更新对应文档。
- 历史调研与归档内容放入 `docs/feasibility/` 并标注「归档」，不再随实现更新。
- `docs/README.md` 是唯一文档索引；新增文档前先查索引，优先更新现有主题文件。

## 文档导航

- [README.md](README.md)：顶层简介、核心能力、快速使用与接入生态。
- [docs/README.md](docs/README.md)：文档索引。
- [docs/usage.md](docs/usage.md)：用户使用指南（添加源、安装模式、设置、发布源、已知限制）。
- [docs/source-index-format.md](docs/source-index-format.md)：源索引格式、`download_url`、仓库清单订阅源。
- [docs/api-and-security.md](docs/api-and-security.md)：后端 API、日志脱敏、安全边界与错误码。
- [docs/settings.md](docs/settings.md)：设置页分区与服务端 `settings.json`。
- [docs/ui-and-settings.md](docs/ui-and-settings.md)：界面、双语 i18n、颜色三维度与 localStorage 键。
- [docs/engineering.md](docs/engineering.md)：前后端模块树、包结构、测试结构与命令。
- [docs/development.md](docs/development.md)：插件身份、仓库结构、开发测试、打包发布与本地存储。
- [docs/acceptance.md](docs/acceptance.md)：当前验收要点清单。
- [docs/feasibility/README.md](docs/feasibility/README.md)：前期可行性调研归档（不再随实现更新）。
