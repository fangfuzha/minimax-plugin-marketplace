# minimax-plugin-marketplace（插件市场）

面向 MiniMax Code（MCode）的第三方插件市场 Mini App：用户自行添加插件源，在同一个界面里搜索、浏览、检查并安装来自多个源的 MCode 插件。

产品思路借鉴 FnDepot（飞牛 OS 的去中心化应用商店）：多市场源、索引与安装包分离、客户端校验后安装、源作者对自己的内容负责。

## 当前插件身份

| 项 | 值 |
| --- | --- |
| pluginId / manifest name | `minimax-plugin-marketplace` |
| 显示名 | 插件市场 |
| 包路径 | `minimax-plugin-marketplace/`（仓库根下的插件运行包：`.minimax-plugin/` + `miniapp/` + `package.json` + 图标；README 与订阅清单在仓库根） |
| surface 路径 | `/marketplace` |
| 源索引文件名 | `minimax-plugin-bazaar.json`（新格式 `schema_version: "1"`） |
| 仓库清单订阅源 | 任意 `.txt`（示例 `minimax-plugin-repo-list.txt`） |
| 内置订阅源 | 仓库根 `minimax-plugin-repo-list.txt`（发布 ZIP 把它放进已安装插件根目录；当前含 `https://github.com/fangfuzha/minimax-code-plugins`）+ 官方仓库 `https://github.com/fangfuzha/minimax-plugin-marketplace` 同名清单远程合并（优先 `main` 分支顶层；仓库尚未创建时仅本地） |
| 作者 | fangfuzha |
| 版本 | 1.30.0 |

## 功能概览

- **多源接入**：支持 `minimax-plugin-bazaar.json` 直链、GitHub 仓库根地址（自动尝试 `HEAD`/`main`/`master`）、仓库清单 `.txt` 订阅源（每行一个 GitHub 仓库根地址，聚合多子仓库），以及其他 http(s) 链接的内容嗅探。源页面通过内部水平导航（`#sources-nav`，订阅源 / 插件仓库源页签）按需切换显示对应分组：订阅源的子仓库不再嵌套在订阅源卡片内，而是以独立卡片出现在「插件仓库源」组并标注「来自订阅源」，订阅源卡片只显示子仓库数量（订阅源只管理子仓库，不作为插件内容来源；市场来源筛选只列独立仓库源与订阅子仓库）；插件内置订阅源 `builtin-repo-list` 合并安装目录自带 `minimax-plugin-repo-list.txt` 与官方仓库 `https://github.com/fangfuzha/minimax-plugin-marketplace` 的同名清单（本地条目优先、远程去重、失败静默；官方仓库尚未创建时仅本地，空文件/仅注释为合法空源），可刷新、启停但不可删除，其余源可按需添加/删除。已启用订阅源的子仓库与同 URL 的独立 GitHub 仓库源自动去重（订阅源优先；独立源配置保留，订阅源停用/移除后恢复）。再次添加已有源或已被订阅源覆盖的仓库会触发实际刷新（覆盖仓库刷新父订阅源并返回刷新后的子源）。源内容重合时给出冲突校验：应用名称重合与同版本重合按插件最新版本指纹计算（0–100%，双向覆盖率较小值），部分重合仅在源页警告、完全重合（两项 100% 且集合一致）时自动禁用新添加的一方并保留顺序靠前者，可在源页手动重新启用切换；插件仓库源（含订阅子仓库）卡片支持独立禁用/启用（子仓库仅切换自身，父订阅源停用时隐藏其启停按钮）；点击仓库源卡片可打开来源详情弹窗，查看同步状态、上游仓库与该来源应用列表，冲突时显示重合指标与处理提示。
- **源格式与下载地址**：新 snake_case 索引（兼容旧 camelCase）；`download_url` 支持直链 ZIP（必须 SHA-256）与 GitHub 仓库链接（仓库根或 `/tree/<ref>[/<subdir>]`，下载 codeload 归档并沿用 ZIP 安全边界）。
- **浏览与检查**：按源聚合、搜索、分类/来源筛选；详情抽屉（v1.25；v1.26 README 分区）用内部顶部导航分为「概览 / README / 版本 / 检查 / 安装」（README 仅在插件提供时显示），概览展示来源、维护者/发行者主页、README、问题反馈、仓库与预览图等元数据（外链经 `POST /api/open-url` 安全打开），README 分区由后端拉取文本并用内置无依赖渲染器安全渲染 Markdown（原始 HTML 转义、链接/图片仅 http/https），版本分区使用自定义版本选择器（最新/已安装徽章、更新时间，支持键盘操作），插件图标按明暗主题切换亮/暗图标，详情抽屉顶部导航隐藏可见滚动条且不产生多余纵向滚动条，抽屉内容与版本菜单保持正常滚动；「检查包」执行 ZIP 安全校验、Plugin V1 manifest 校验与权限提取。
- **两种安装模式**：收件箱安装（默认，解压到 `<dataDir>/inbox/`）与直接安装（需输入插件名确认，staging + 原子 rename 写入 `pluginsDir`；`pluginsDir` 由宿主 `dataDir` 的 `<数据根>/v2/plugin-data/...` 推导为 `<数据根>/plugins`，不写入临时运行副本目录），不覆盖已有同名目录。
- **安装标识与管理**：市场安装/更新写入 `.minimax-plugin-marketplace.json`；「已安装」区分「插件市场安装」（可更新/卸载，旧目录移入 `<dataDir>/trash/`）与「外部安装」（仅可查看），支持深链打开插件详情。
- **macOS HIG 界面与双语**：侧边栏（v1.22.1 移除顶部品牌图标与标题，顶部直接开始导航；v1.26.1 桌面宽度随导航文本自适应，窄屏保持顶部紧凑导航）+ 标题栏（v1.22 仅保留标题，v1.30 移除市场页副标题；设置页隐藏主标题栏）+ 右上角自动消失 Toast（v1.21，固定时长后自动淡出，无持久状态条与关闭按钮）+ Inspector 抽屉 + Alert 对话框；中/英双语（自动跟随宿主，手动切换入口在设置页并持久化，v1.13 移除工具栏语言下拉）。侧栏主导航顺序为「市场 / 已安装 / 源 / 日志」，设置入口固定在侧栏左下角（窄屏顶部紧凑导航仍可达）；日志与设置为主内容页面（不再弹窗、无底部说明文案）；已安装「重新扫描」与源「重新加载源」按钮位于各自内容区顶部（v1.22，工具栏不再有控件行）；市场搜索/分类/来源筛选位于市场页内容区顶部 `#market-controls`（v1.21）。
- **设置（v1.11 / v1.14 / v1.19 / v1.22）**：侧边栏左下角「设置」入口对应的主内容页面（v1.19 页面化），隐藏主标题栏并改为顶部导航栏切换「外观 / 网络 / 同步与更新 / 数据与缓存 / 关于」（v1.22，默认外观，切换保留当前分区）；v1.23 将颜色拆为三个独立维度：前景色=文字颜色四选项分段控件（跟随宿主/深色/浅色/自定义）、背景色四选项（跟随宿主/深色/浅色/自定义）、主题色=按钮/选中强调色 3 列×2 行网格（跟随宿主动态/紫/粉/橙/绿/自定义，已移除石墨灰），三者可同时生效；自定义颜色通过自绘取色窗口选色（标题分别为自定义前景色/自定义背景色/自定义主题色）；无原生 `<input type="color">`；设置页仅保留分区标题与控件。v1.14 新增「GitHub 与网络」（v1.24 起加速源为多行文本域，每行一个 URL，最多 16 个，按配置顺序尝试并在失败时依次回退、全部失败后直连，代理请求不带 Token；默认加速源 `https://gh-proxy.com/`（第三方中转），未自定义时生效、显式保存含清空 `[]` 后尊重用户配置，清空即禁用；Token 密码输入/清除，Token 不回显）、「同步与更新」（自动同步间隔、立即同步、自动更新已安装插件、自动自我更新、检查/立即更新）、「数据与缓存」（目录大小/打开/清理、自动删除安装包；v1.24 修复打开目录无效并让存储行打开/清理按钮固定两列对齐）与「关于」（版本、说明、源仓库地址与打开源仓库）。
- **同步与自我更新（v1.14）**：后端按设置定时刷新源与订阅清单（清单远端变化同步到子源与缓存），按开关自动更新 managed 插件；自我更新读取官方仓库最新 GitHub Release 的插件 ZIP 资产（`minimax-plugin-marketplace-<version>.zip`）并用 `.zip.sha256` 校验，先校验 ZIP/清单/SHA-256 再 staging 原子替换，旧目录移入 `trash/`，失败回滚；数据目录/缓存管理仅允许清理 `cache/downloads/trash/tmp`。v1.27 起启动时静默检查插件市场自身更新：有可用版本时侧栏「设置」与设置页「同步与更新」标签显示红点，从其他页进入设置自动定位到更新区域，「立即更新」成功后红点消失；检查失败不提示、不影响使用。自我更新地址固定为官方仓库，设置页只读展示并可点击在浏览器打开，不再接受自定义。
- **刷新与缓存（v1.18；v1.22 按钮移入内容区）**：市场页无刷新按钮；已安装页「重新扫描」位于 `#panel-installed` 标题行右侧，源页「重新加载源」位于 `#panel-sources` 标题行右侧（工具栏不再有刷新按钮）；源页「重新加载源」先调用 `POST /api/sources/refresh` 刷新所有启用源（禁用源跳过、单个源失败隔离），再重载源/目录/已安装数据并显示数量摘要；单源刷新同样远程刷新并重载目录与已安装；GitHub raw 文本抓取自动追加一次性 `_` cache-busting 参数与 `Cache-Control: no-cache`/`Pragma: no-cache` 头（代理 URL 同样携带，返回地址不污染）。
- **事件日志（v1.15；v1.19 页面化）**：侧栏「日志」标签页（主内容页面，非模态弹窗）查看/按级别筛选/刷新/清空最近事件（最新在前、本地化时间与级别徽章、加载/空/错误重试状态），清空复用 Alert 确认框；后端持久化 `<dataDir>/logs.jsonl`（默认保留 1000 条），只记录事件摘要与错误码，不记录 Token/Authorization/设置请求体。
- **工程化**：后端纯 Node 内置模块，前端原生 ES Modules，无打包器、无第三方依赖、无外部资源。

## 安装标识与本地存储

- 市场完成的安装（收件箱/直接）与更新会在插件包根写入 `.minimax-plugin-marketplace.json`（`schemaVersion: 1`、`installedBy: "minimax-plugin-marketplace"`、`name`、`version`、`installMode`、`installedAt`、`sha256`、`source`）。只有标识合法且 `name` 与插件一致的包视为 managed，才允许更新/卸载；无标识、标识非法或被删除/篡改的插件永远视为外部安装，不会被市场覆盖、更新或卸载。`pluginsDir` 默认从宿主 `dataDir` 的 `<数据根>/v2/plugin-data/...` 推导为 `<数据根>/plugins`（`MARKETPLACE_PLUGINS_DIR` 非空时优先覆盖）。
- 前端 localStorage 键：`view.v1`（视图）、`lang.v1`（语言）、`cache.v1`（展示缓存）、`foreground.v1`/`foreground-color.v1`（前景色）、`appearance.v1`/`background.v1`（背景色）、`accent.v1`（主题色）。网络/同步/存储/关于设置保存在服务端 `<dataDir>/settings.json`（Token 仅服务端保存、不回显），同步状态在 `sync-state.json`，日志在 `<dataDir>/logs.jsonl`。

## 快速使用

1. 在 MCode 中打开「插件市场」（surface `/marketplace`）。
2. 在「源」标签添加源地址（GitHub 仓库根地址、`minimax-plugin-bazaar.json` 直链或仓库清单 `.txt` 订阅链接）；内置订阅源默认已存在。
3. 在「市场」标签浏览、搜索，打开详情并「检查包」。
4. 选择「安装到收件箱」（推荐）或「直接安装」（需输入插件名确认）。
5. 在「已安装」标签管理：市场安装插件可更新或卸载，外部安装插件仅可查看。

## 仓库结构

```text
<仓库根>/
├── README.md                        # 本文件：项目总览与文档索引
├── AGENTS.md                        # coding agent 操作规则与文档约束
├── minimax-plugin-repo-list.txt     # 内置订阅源本地清单（远程 main 顶层清单；打包时写入 ZIP 根）
├── docs/                            # 使用、格式、API、界面、设置与工程文档
├── examples/                        # 示例源索引与仓库清单
├── tests/                           # server.test.mjs + helpers/ + fixtures/ + suites/（33 套件 92 项，运行时不会加载）
├── scripts/release.mjs              # 确定性 ZIP 打包（node scripts/release.mjs pack）
├── .github/workflows/               # ci.yml 与 release.yml
├── .gitignore                       # 放行策略：默认忽略全部，仅放行需要版本控制的内容
└── minimax-plugin-marketplace/      # 插件运行包（发布产物；不含 README 与订阅清单）
    ├── .minimax-plugin/plugin.json  # 插件清单（V1，版本 1.30.0，author fangfuzha，icon + darkIcon）
    ├── package.json                 # 包元数据（版本 1.30.0，private，scripts.test；mcode.miniApp 指向 miniapp/miniapp.json）
    ├── icon.png / icon-dark.png     # 256×256 亮/暗 RGBA 图标（VS Code Extensions 同款图形）
    └── miniapp/
        ├── miniapp.json             # Mini App 清单（surface /marketplace）
        ├── node/                    # server.mjs + lib/ 模块化后端
        └── client/                  # index.html + css/ + js/ 原生 ESM 前端
```

## 开发与测试

运行时要求 Node 18+；完整测试套件需 Node ≥22.5（`installed-scan` 使用 `node:sqlite`，`client-toast` 使用 Node ≥20.4 才提供的 `mock.timers`）。后端只使用 Node 内置模块，无第三方依赖。在仓库根目录运行 `node tests/server.test.mjs`；在插件包目录 `minimax-plugin-marketplace/` 内运行 `npm test`（等价 `node ../tests/server.test.mjs`）：

```bash
node tests/server.test.mjs          # 单元/集成测试（92 项，33 个套件文件）
for f in $(find minimax-plugin-marketplace/miniapp/node tests -name '*.mjs'); do node --check "$f"; done
for f in $(find minimax-plugin-marketplace/miniapp/client/js -name '*.js'); do node --input-type=module --check < "$f"; done
```

## 打包与发布

```bash
node scripts/release.mjs pack                    # 生成 dist/minimax-plugin-marketplace-<version>.zip 与 .zip.sha256
node scripts/release.mjs pack --check-tag v1.30.0  # 校验 tag 与清单版本一致
```

发布 ZIP 为扁平根目录：插件包内容 + 仓库根 `minimax-plugin-repo-list.txt`（不含 README）。`ci.yml` 在 push main / PR / 手动触发时跑测试、语法检查与打包冒烟；`release.yml` 在推送 tag `v<version>` 时校验 tag、跑测试、打包并用 `gh release create` 上传 `minimax-plugin-marketplace-<version>.zip` 与 `.zip.sha256`（插件自我更新即读取该 Release 资产，不提供源索引 `minimax-plugin-bazaar.json`）。

## 文档索引

- [docs/usage.md](docs/usage.md)：用户使用指南——添加源、浏览/检查、收件箱与直接安装、已安装识别与更新/卸载、发布自己的源、已知限制与安全提示。
- [docs/source-index-format.md](docs/source-index-format.md)：`minimax-plugin-bazaar.json` 新格式字段与规则、旧 camelCase 兼容、`download_url` 直链 ZIP 与 GitHub 仓库链接、仓库清单与内置订阅源、源地址支持形式。
- [docs/api-and-security.md](docs/api-and-security.md)：后端 HTTP API（含 `POST /api/sources/refresh`）、日志 API 与脱敏规则、GitHub raw 缓存绕过、安装标识与更新/卸载/揭示接口、数据目录与 trash 语义、ZIP/Plugin V1 校验安全边界、错误码与测试隔离要求。
- [docs/ui-and-settings.md](docs/ui-and-settings.md)：macOS HIG 界面与视觉系统、标题栏（v1.22 仅标题、v1.30 移除副标题、设置页隐藏且改为设置顶部导航）与内容区刷新按钮（刷新中旋转图标并锁定宽度）/市场筛选（v1.21 `#market-controls` 与右上角自动消失 Toast）、侧栏无品牌区（v1.22.1）与主导航（市场/已安装/源/日志）/左下角设置入口、源页分组与内部水平导航（v1.28/v1.29）、设置页/日志页（非弹窗）、双语 i18n 规则、前景色（文字颜色）/背景色/主题色（v1.23 三独立维度）、自绘取色窗口（v1.9）、多行加速源输入与存储行两列对齐（v1.24）、localStorage 键。
- [docs/settings.md](docs/settings.md)：设置页（v1.19 页面化）与 v1.14 设置新分区（GitHub 与网络、同步与更新、数据与缓存、关于）的数据加载、交互、持久化设置文件与错误码。
- [docs/engineering.md](docs/engineering.md)：前端/后端模块树（含 `log-service`、`plugins-dir`、设置页顶部导航/日志页与 v1.22 内容区刷新流程）、包清单结构（v1.30.0，author fangfuzha）、测试套件（33 套件 92 项）与静态断言、命令与验收清单。
- [docs/feasibility/README.md](docs/feasibility/README.md)：前期可行性调研与实测记录（**历史归档**，不再随实现更新，按 5 个分册拆分）。
- [examples/minimax-plugin-bazaar.json](examples/minimax-plugin-bazaar.json)：示例源索引（新格式）。
- [examples/minimax-plugin-repo-list.txt](examples/minimax-plugin-repo-list.txt)：示例仓库清单订阅源。

## 安全提示

- **本地服务请求校验**：后端只接受环回地址请求（Host 必须为 `127.0.0.1`/`localhost`/`[::1]`，Origin 若存在须与 Host 一致，写请求需 `X-Requested-With: minimax-plugin-marketplace`）；抓取源索引、README 与下载时拒绝私网/环回目标并手动逐跳处理重定向（SSRF 防护）。
- **第三方插件等同于以你的身份在本机执行代码**。本项目不做人工审核，也没有代码签名或信任根。
- **自担风险**：只添加你信任的源和发布者；安装前先「检查包」查看权限区块。
- **优先使用收件箱安装**：先解压到收件箱人工检查，再决定是否直接安装。
- SHA-256 只保证下载内容与源索引一致，不能证明作者身份；仓库链接未填 `sha256` 时只记录实际摘要。

## 已知范围

- 仓库链接仅支持 `github.com` / `www.github.com` 的仓库根与 `/tree/<ref>[/<subdir>]` 形式（https、拒绝凭据 URL）；归档固定从 `codeload.github.com` 下载（上限 64 MiB、30s 超时）。
- 仓库清单限制 64 KiB、500 行，仅接受 GitHub 仓库根链接；空文件或仅注释/空行是合法空清单，仅含非法行（无任何合法链接）才记 `repo-list-empty`。
- 仅带合法 `.minimax-plugin-marketplace.json` 标识的插件可更新/卸载；旧目录移入 `<dataDir>/trash/`，不自动清理（可在设置「数据与缓存」中手动清理）。
- 不从 Git 仓库直接导入插件，不注册进官方市场；完整限制见 [docs/usage.md](docs/usage.md)。
