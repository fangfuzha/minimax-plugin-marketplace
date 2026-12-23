# 工程结构、命令与验收

纯 Node 内置模块后端 + 浏览器原生 ES Modules 前端，无打包器、无第三方依赖、无外部资源。界面规则见 [ui-and-settings.md](./ui-and-settings.md)，接口与安全边界见 [api-and-security.md](./api-and-security.md)。

## 前端模块树（minimax-plugin-marketplace/miniapp/client/）

```text
minimax-plugin-marketplace/miniapp/client/
├── index.html              # HTML 骨架：语义化结构、id/data-i18n/aria；按顺序 link CSS 并加载 js/main.js
├── css/
│   ├── tokens.css          # 明暗主题变量、data-accent 预设覆盖（system 默认无覆盖 + 紫/粉/橙/绿）、字体栈
│   ├── base.css            # reset、排版、工具类
│   ├── layout.css          # 外壳、侧边栏、工具栏、内容区、响应式断点
│   ├── components.css      # 通知/Toast、表单、按钮、徽章、加载/空状态、Alert、设置页、取色窗口、日志页
│   └── views.css           # 市场卡片、来源卡片、已安装列表、Inspector 详情抽屉
└── js/
    ├── main.js             # 启动初始化、hooks 注入、事件绑定总装（含 open-inbox 动作分发）
    ├── state.js            # localStorage 键、state/data/ui/env/hooks、视图/缓存读写、格式化、刷新按钮宽度锁定（refreshWidths）、可清理存储目标（含 inbox 预览目录与 logs 日志目录）
    ├── api.js              # fetch 封装与统一错误
    ├── dom.js              # $ 选择器、escapeHtml、空/错误状态框（stateBoxHtml）、图标 HTML、焦点辅助
    ├── icons.js            # 全部内联 SVG 图标（currentColor；含分段控件/下拉共用的 chevron）
    ├── refresh-button.js   # 共享刷新按钮模板（disabled/aria-busy/aria-label/宽度锁定/旋转图标；面板、日志、源卡片与存储共用）
    ├── models.js           # 源/条目/详情/安装结果归一化与选择器（`flattenRepositorySources` 展开独立源 + 订阅子仓库，`sourceById` 兼容 child id；`normalizeDetail` 解析 `plugin.inbox` 为 `{ versions, entries }`，缺失/非法回退空数组，`normalizeInstallResult` 保留 `inboxEntry`）
    ├── feedback.js         # 离线横幅与右上角自动消失 Toast
    ├── theme.js            # 宿主 ui 订阅、主题色（accent）预设/自定义派生、背景色四模式与自定义背景派生、前景色文字模式（auto/dark/light/custom）与自定义前景色派生
    ├── color-picker.js     # 自绘 macOS 风格二级取色窗口（前景色/背景色/主题色共用；2D 色域/色相 range/HEX 校验/焦点陷阱）
    ├── picker.js           # 统一自绘圆角下拉（button 触发器 + `role="listbox"` 菜单；市场筛选就地同步、设置页与抽屉版本选择器动态渲染；`ui.openPicker`、方向键/Home/End/Esc/点击外部关闭并还原焦点；`positionPickerMenu` 按视口设置 `data-align="end"`/`data-flip="up"` 防溢出）
    ├── dialogs.js          # Alert 风格确认框（卸载/删除源/清理目录/清空日志）、焦点管理/inert
    ├── markdown.js         # 无依赖 Markdown → 安全 HTML（原始 HTML 转义、仅 http/https 链接与图片、相对地址按 README 基址解析）
    ├── shell.js            # 侧边栏五页签导航（市场/已安装/源/日志 + 左下角设置）、标题栏（设置页隐藏）、面板刷新按钮（源页先调用 POST /api/sources/refresh 刷新全部启用源）、整页重渲染调度；有可用更新时进入设置自动定位同步分区
    ├── update-indicator.js # 市场自身更新红点渲染（侧栏设置入口 + 设置同步标签、无障碍提示与 title）
    ├── i18n/               # zh.js、en.js 字典与 index.js（语言模式、t()、applyLanguage、错误码本地化）
    └── views/              # market.js / installed.js / sources.js（market 来源筛选只列仓库源并在失效时 `pruneSourceFilter` 清理；订阅子仓库扁平渲染为仓库卡片并可独立启停；源页内部水平导航 `sources-nav`、`ui.sourcesSection` 与 `#sources-conflicts` 冲突警告/卡片冲突徽章）/ drawer.js（安装分区按 `plugin.inbox` 识别已下载版本，显示「已下载到预览目录（vX）」徽标、重新下载与打开预览目录按钮，`openInbox(entry)` 调用 `POST /api/storage/open`） / settings.js（设置页）/ logs.js（日志页）
        └── settings/       # 设置数据层与分区子模块（单向依赖，无循环）
            ├── bits.js             # 共享设置片段（字段错误/通知、开关、状态行、加载/错误占位）
            ├── actions.js          # /api/settings、/api/sync、/api/self-update/*、/api/storage*、/api/open-repo（含 openSelfUpdateUrl）数据与动作
            ├── network-section.js  # GitHub 加速源多行文本域与 Token（密码框不回显；默认源/迁移由 settings-store 决定）
            ├── sync-section.js     # 同步间隔（默认 15）、上次同步、立即同步、自动更新开关、自我更新（地址只读链接，点击打开官方仓库）与自动更新结果
            ├── storage-section.js  # 自动删除安装包、目录列表/打开/清理（预览目录行可打开具体条目或根目录、可清理；日志目录可打开/清理）
            └── about-section.js    # 关于信息与打开源仓库
```

- 静态资源一律使用 `/marketplace/...` 绝对路径（页面 URL 为 `/marketplace`），由 Node 静态路由按扩展名返回 `text/css` / `text/javascript` 等 content-type。
- 模块依赖单向：`views` → `state/dom/i18n/api/models/feedback/dialogs`；`dialogs` 不依赖 `views`（跨模块动作通过 `state.js` 的 `hooks` 由 `main.js` 注入）；`main.js` 负责组装，无循环依赖。
- 严禁任何 http(s) 外部资源（无 CDN、远程字体、远程图片/脚本）；图标全部为内联 SVG。
- 字典拆分为 `js/i18n/zh.js` / `en.js`，键集合必须完全一致。

## 后端模块树（minimax-plugin-marketplace/miniapp/node/）

```text
minimax-plugin-marketplace/miniapp/node/
├── server.mjs                 # start(context)：初始化数据目录、解析 pluginsDir、注册路由、监听端口、dispose
└── lib/
    ├── http.mjs               # JSON 响应、请求信任校验（Host/Origin/X-Requested-With/Content-Type）、请求体解析、静态文件服务
    ├── router.mjs             # 轻量路由与 exact/regex 匹配器
    ├── routes/                # health.mjs、sources.mjs、catalog.mjs、installed.mjs、packages.mjs、reveal.mjs、settings.mjs、sync.mjs、self-update.mjs、storage.mjs（/api/storage/open 可选 inbox entry：单段、位于预览目录内、存在普通目录且非符号链接）、logs.mjs
    ├── errors.mjs             # MarketplaceError 与 errorPayload
    ├── paths.mjs              # 插件名/路径限制、包内路径边界校验
    ├── plugins-dir.mjs        # 解析 pluginsDir：环境变量 → dataDir 的 v2/plugin-data 推导 → dirname(pluginRoot) 回退
    ├── semver.mjs             # SemVer 校验/比较/排序
    ├── zip.mjs                # ZIP 解析、crc32、解包与安全边界（畸形/越界输入统一 invalid-zip 400）
    ├── manifest.mjs           # Plugin V1 manifest 校验
    ├── manifest-permissions.mjs # 权限提取
    ├── sources.mjs            # 源层门面（re-export 下列模块）
    ├── source-url.mjs         # 源 URL 规范化、目标解析、抓取校验（拒绝内嵌凭据）与 GitHub raw 缓存绕过（_ 参数 + no-cache 头）
    ├── index-format.mjs       # 新 snake_case 索引与旧 camelCase 兼容解析
    ├── repo-list.mjs          # .txt 仓库清单解析（上限/注释/去重/空清单合法）与 mergeRepoListEntries/MAX_REPO_LIST_ENTRIES（本地优先、远程合法去重、超限降级仅本地）
    ├── source-store.mjs       # 顶层源（含内置 builtin-repo-list）+ 子仓库源持久化与抓取（dispose/AbortSignal、有界并发、冲突指纹缓存、resolveEffectiveSource 按 sourceId/sourceUrl 解析生效来源，list 源直查为 null；readIndex 对 list 源返回 null；index↔list 切换 _dropIndexCache 清缓存/指纹；builtinRemoteListUrls 候选 main/HEAD/master，远程清单合并与 last-known-good `<dataDir>/builtin-repo-list.remote.txt` 缓存）
    ├── source-conflicts.mjs   # 源索引插件指纹与双向重合度比较（纯函数，指纹按索引对象缓存复用）
    ├── catalog.mjs            # 聚合目录与插件详情构建（source 过滤仅仓库/child id，list 源 id 返回空 items；详情对 list 源 404 source-not-found；详情路由追加 `plugin.inbox`）
    ├── inbox.mjs              # 扫描 `<dataDir>/inbox/`（预览目录）直接子目录的合法 inbox 标识，按插件名汇总 versions（SemVer 降序）/entries；忽略符号链接、损坏/外来/direct 标识
    ├── github.mjs             # GitHub 仓库链接解析、下载分类与归档剥离/下钻
    ├── download.mjs           # http(s) 下载（限速/超时/大小上限）与 SHA-256
    ├── packages.mjs           # 包层门面（re-export inspect/install/uninstall/update）
    ├── packages-inspect.mjs   # 包检查（resolveRelease/ensureArchive/unpackAndValidate/inspectPackage）
    ├── packages-install.mjs   # 预览目录下载（inbox，结果含 inboxEntry 与预览目录指引）/直接安装、更新与卸载
    ├── installed.mjs          # 扫描 pluginsDir、安装标识识别、禁用状态只读查询、清单图标解析（icon/darkIcon）与 readInstalledIcon（供 /api/installed/icon；路径/realpath/扩展名/大小校验）
    ├── markers.mjs            # .minimax-plugin-marketplace.json 标识读写校验
    ├── json-file.mjs          # JSON 原子读写辅助
    ├── log-service.mjs        # 事件日志（脱敏、独立 logs/ 目录持久化、单文件 1MB 轮转 + 5MB 总上限、旧 logs.jsonl 迁移、level/category/q 过滤 + offset 分页、summary 类别计数、logErrorReason 失败原因、清空）
    ├── settings-store.mjs     # settings.json 校验/持久化、Token 脱敏与公开字段；selfUpdateUrl 固定官方仓库（忽略旧值/API 修改）；autoSyncIntervalMinutes 默认 15、旧值迁移与内部 autoSyncIntervalCustomized
    ├── net.mjs                # GitHub 主机判定、多加速源按序计划、Token 作用域与 safeFetch（DNS 私网校验 + 手动逐跳重定向）
    ├── storage.mjs            # 存储目录映射、只读测量与白名单清理（CLEARABLE 含 inbox 预览目录与 logs 日志目录）
    ├── self-update.mjs        # 自我更新：固定官方仓库 → GitHub Releases latest API，选 ZIP + .sha256/SHA256SUMS/digest 校验，下载缓存并读取 ZIP 内清单版本；目标为安装目录 pluginsDir/<PACKAGE_ID>（resolveSelfInstallRoot 优先 pluginsDir，否则由 pluginRoot 推导；readInstalledVersion 读安装目录清单），不触碰 context.pluginRoot 临时运行副本；staging 校验与原子替换/回滚（仅内部注入 resolveSelfUpdateUrl/selfUpdateUrl）
    ├── sync-service.mjs       # 自动同步定时器、源刷新、managed 插件更新编排（不含自我更新）
    ├── about.mjs              # 插件元数据与源仓库地址常量
    └── reveal.mjs             # 深链打开插件详情（Windows 用 rundll32 FileProtocolHandler，不经 cmd）
```

## 包清单与结构

- 仓库布局：仓库根为 GitHub 仓库（含 `README.md`、`AGENTS.md`、`docs/`、`examples/`、`tests/`、根 `minimax-plugin-repo-list.txt`、`.github/workflows/`、`scripts/release.mjs`、`scripts/sync-local.mjs`、`.gitignore`）；插件运行包位于 `minimax-plugin-marketplace/`。包内 `.minimax-plugin/plugin.json`（版本 1.3.1，author `fangfuzha`，category `Code`，apps/mcpServers/skills 为空数组，`icon` → `icon.png`、`darkIcon` → `icon-dark.png`）与 `package.json`（版本 1.3.1）；`icon.png` / `icon-dark.png` 均为 256×256 8-bit RGBA PNG（VS Code Extensions 同款圆角方块图标：亮色蓝渐变底 + 白色图形，暗色深海军蓝渐变底 + 浅蓝白图形）。
- `minimax-plugin-marketplace/miniapp/miniapp.json`：`schemaVersion: 1`，`artifacts.client: ["./miniapp/client"]`（目录根，可含多文件）、`artifacts.node: ["./miniapp/node"]`，`runtime.kind: "process"`、`entry` 为 `./miniapp/node/server.mjs`、`lifecycle: "on-demand"`，`surface.path: "/marketplace"`，`window` 1100×760（min 640×480，可缩放），不声明 `permissions`。
- 示例：`examples/minimax-plugin-bazaar.json`（新格式索引）与 `examples/minimax-plugin-repo-list.txt`（仓库清单订阅源）。
- `minimax-plugin-marketplace/package.json`：`name: minimax-plugin-marketplace`、`version: 1.3.1`、`private: true`、`scripts.test` = `node ../tests/server.test.mjs`，保留 `mcode.miniApp` 指向 `miniapp/miniapp.json`（相对插件包）。仓库根 `.gitignore` 使用放行策略（`*` 忽略全部，再以 `!/目录/` + `!/目录/**` 放行 `.github`、`scripts`、`minimax-plugin-marketplace`、`tests`、`docs`、`examples`、根 `README.md`、`AGENTS.md` 与根订阅清单；兜底忽略 `/dist/`、插件包内 `dist/` 与 `node_modules/`；新增顶层条目必须同步放行）。
- 订阅清单：只有仓库根 `minimax-plugin-repo-list.txt` 一份（插件包内无副本）；它既是内置订阅源优先读取的官方仓库 `main` 分支顶层清单（再回退 `HEAD`/`master`），也由打包脚本写入发布 ZIP 根目录，使已安装插件根目录自带同一清单。
- CI / 发布：`.github/workflows/ci.yml` 在 push main / PR / dispatch 时跑测试、语法检查与打包冒烟；`.github/workflows/release.yml` 在 tag `v*` 时以 `contents: write` 运行 `node scripts/release.mjs pack --check-tag "$GITHUB_REF_NAME"` 并用 `gh release create` 上传 `minimax-plugin-marketplace-<version>.zip` 与 `.zip.sha256`（不提供 bazaar 索引资产）。
- 打包脚本 `scripts/release.mjs`（纯 Node）：`pack [--check-tag <tag>] [--out-dir <dir>]` 读取插件清单校验 name/SemVer、确认仓库根 `minimax-plugin-repo-list.txt` 存在、递归收集插件包文件（排除 `.git`/`node_modules`/`dist`/临时文件）并把根清单作为扁平 ZIP 根条目写入（插件包内若出现同名文件直接报错），生成确定性 ZIP（固定时间戳、deflate、排序、扁平根目录仅文件条目）与 sha256sum 格式 `.zip.sha256`；不依赖 git。
- 本地同步脚本 `scripts/sync-local.mjs`（纯 Node）：把插件包与根订阅清单镜像到本地 MiniMax Code 安装目录（默认 `~/.minimax/plugins/minimax-plugin-marketplace`，可用 `--dest`/`--plugins-dir`/`MARKETPLACE_PLUGINS_DIR` 覆盖），仅写差异、删除多余文件；`--version <semver>` 覆盖安装目录版本，`--dry-run` 仅预览，`--help` 查看用法。

## 测试结构

- 测试位于仓库根 `tests/`（不随插件包发布，运行时不会加载）：入口 `tests/server.test.mjs`（引入 `tests/fixtures/*` 与 `tests/suites/` 下 33 个套件），另含 `tests/helpers.mjs`、`tests/real-state.mjs`。
- v1.25：抽屉内部导航（概览/版本/检查/安装）、自定义版本选择器、元数据外链（`POST /api/open-url`）与亮/暗图标切换；`source-format` 断言 `dark_icon_url` 相对解析与非法值，`settings-config` 覆盖 open-url 合法/非法/opener 失败，catalog/detail 断言 `darkIconUrl` 与元数据透传；`views.css` 的 `nav.drawer-nav` 仅横向滚动（`overflow-y: hidden`）并隐藏自身滚动条、选中下划线 `bottom: 0` 不产生多余纵向溢出，`.drawer-body`/`.version-picker .picker-menu` 保持原生滚动（`.md-pre` 细滚动条）；v1.28.1 修正：此前误判为内容区 `.drawer-body`/`.version-picker .picker-menu` 并隐藏其滚动条，现已恢复，`client-i18n` 断言 `.drawer-nav` 隐藏滚动条且无 `bottom: -1px` 回归、`.drawer-body`/`.version-picker .picker-menu` 原生滚动条、`.content` 既有样式不变。
- v1.26：抽屉新增条件 README 分区，`js/markdown.js` 安全渲染（HTML 转义、仅 http/https、相对地址解析）；后端 `GET /api/plugin/:sourceId/:name/readme` 复用 `fetchText`（20s / 512 KiB、协议限制、加速源/Token 策略），`sources-catalog` 覆盖正常/缺失/拒绝/失败/超限/file 源，`client-markdown` 覆盖渲染与 XSS。
- 套件：`health-static`、`plugins-dir`、`sources-catalog`、`packages-inspect`、`packages-install`、`sources-manage`、`installed-scan`、`reveal`、`download`、`source-format`、`installed-manage`、`client-i18n`、`github-repo-install`、`repo-list-sources`、`settings-config`、`github-network`、`sync-auto-update`、`self-update`、`storage-manage`、`client-settings`、`client-logs`、`client-refresh`、`client-toast`、`client-markdown`、`sources-refresh-all`、`logs`、`real-data-guard`、`builtin-sources`、`source-conflicts`、`http-security`、`source-store-lifecycle`、`subscription-isolation`、`package-layout`；当前 **93 项测试**（v1.24 新增 `github-network` 多代理按序回退用例（代理 500/网络错误→下一代理→直连，404 不回退，`downloadArchive` 多代理，代理请求全程不带 Token），并更新 `settings-config`/`client-settings`/`client-i18n`/`storage-manage`/`reveal` 断言 `githubProxyUrls` 数组与旧单值迁移、多行加速源文本域与 Enter 行为、`/api/storage/open` 走目录 opener（`explorer.exe`/`windowsHide:false`，不回退 `context.openExternal`）、存储操作区两列网格；v1.21 新增 `client-toast` 套件：Toast 立即显示、固定时长进入离开态并隐藏清空状态、新消息覆盖重置计时、语言切换仅更新文案不重置计时；v1.21 更新 `client-i18n` 断言市场筛选位于 `#panel-market` 顶部 `#market-controls`、无 `#statusbar`/`toolbar-market`/`status.dismiss` 残留；v1.22 更新 `client-i18n`/`client-refresh`/`client-logs` 断言标题栏仅标题（当时含副标题，v1.30 已移除）并在设置页隐藏、刷新按钮位于已安装/源面板、侧栏设置入口左下角与设置页顶部导航切区（当时 59 项）；v1.22.1 更新 `client-i18n` 断言侧栏无品牌区、导航直接置顶并移除 `app.heading`/`app.brandSub` 键（当时 59 项）；v1.23 更新 `client-i18n` 断言前景色独立文字颜色四模式（`foreground.v1`/`foreground-color.v1`、`--mcode-text*` 深/浅/自定义派生）、背景色保持原四模式、原 accent 分组更名为主题色（`settings.accentTitle`=主题色 / Theme color、`colorPicker.titleAccent`=自定义主题色 / Custom Theme Color），并验证前景/背景/主题色三组自定义可同时生效、取色窗口 `kind:'foreground'` 与焦点回退 `settings-foreground-custom`（当时 59 项）；v1.20.x 新增 `plugins-dir` 套件：`MARKETPLACE_PLUGINS_DIR` 优先、从宿主 `dataDir` 的 `v2/plugin-data` 结构推导 `<数据根>/plugins`、段名大小写/平台路径、无结构或缺省回退 `dirname(pluginRoot)`；v1.20 新增 `packages-inspect` 的 ZIP 显式目录条目合法性用例与文件/目录同名、大小写及祖先冲突拒绝断言，`github-repo-install` 仓库归档 fixture 含显式嵌套目录条目，并补充 4 个 `duplicate-path` 负向夹具）。v1.26 新增 `client-markdown` 套件（标题/段落/强调/行内代码/围栏代码块/嵌套列表/引用/分隔线/链接/图片与相对地址解析，XSS 向量与危险协议降级），并在 `sources-catalog` 新增 README 接口用例（正常拉取、缺失 404、远端源拒绝 file://、抓取失败、512 KiB 上限、file:// 源允许）。v1.28 新增 `builtin-sources` 套件：内置订阅源种子/空清单合法/刷新对账子仓库/删除拒绝/启停影响目录，以及源页分组渲染 DOM 桩（订阅源在前的分组顺序、内置徽章、无删除按钮、中英标题与空组文案）。v1.28.3 追加订阅覆盖去重用例：已启用订阅源子仓库与同 URL 独立仓库源规范化相同时隐藏独立源（`sources.json` 仍保留配置）、目录不重复、重复添加返回已有子源、订阅源停用后独立源恢复、重新启用后再次隐藏。v1.28.4 调整重复添加语义为触发刷新（同一顶层源、订阅清单与已覆盖仓库均重新抓取；覆盖仓库刷新父订阅源并返回刷新后的子源），并扩充 `builtin-sources` 源页 DOM 桩：订阅子仓库扁平显示在插件仓库源组（`sources.fromSubscription` 来源说明、可刷新、子仓库可独立启停（v1.30.0 起）、无删除），子仓库 id 的 `refreshSource` 依次请求刷新接口与 `/api/sources`、`/api/catalog`、`/api/installed`。v1.29 源页新增内部水平导航（`#sources-nav`，订阅源/插件仓库源页签带数量，面板 `role="tabpanel"` 按 active 加 `hidden`，默认 `subscriptions`，`setSourcesSection` 切换并还焦，`main.js` 方向键/Home/End，语言切换与数据重载保留页签，添加源自动定位），`client-i18n` 断言 `sources.navLabel` 与相关 DOM/键盘标记。v1.30 新增 `source-conflicts` 套件（部分重合指标、完全重合自动禁用与手动切换），并扩充 `builtin-sources` 源页 DOM 桩：冲突警告区与卡片冲突 note/徽章、订阅子仓库独立启停按钮（父订阅停用时隐藏）、中英文案切换，`client-i18n` 断言新 i18n 键与 `.source-conflicts`/`.source-conflict-note` 样式。v1.30.0 仓库源卡片详情弹窗：`client-refresh` 新增卡片触发、同步/冲突内容、过期响应丢弃、重试、Esc 与语言重渲染用例，`client-i18n` 断言 20 个 `sources.detail*` 键与弹窗标记。v1.30 已安装来源回退：`installed-manage` 新增用例覆盖 marker `sourceId` 过期时按 `sourceUrl` 回退扫描/更新、禁用源与匹配不到场景。未发布再增：`builtin-sources` 追加 3 项（本地+远程清单合并去重并进入 catalog、远程非法/超限忽略且不破坏本地、last-known-good 缓存与无缓存回退）；`settings-config` 覆盖设置 API 传入任意 `selfUpdateUrl` 仍返回固定值、旧存储归一与 `update()` 忽略；`self-update` 覆盖注入 provider 的 check/apply/rollback/GitHub link/sync/dispose；`client-settings`/`client-i18n`/`client-refresh` 覆盖固定地址只读按钮、无输入框、点击 `/api/open-repo`、忙碌/成功/失败、语言切换与新 i18n 键。未发布修复新增 `subscription-isolation` 套件：订阅源 id 在 catalog（返回空 items）、详情、README、inspect、install 中被隔离为 `source-not-found`，已安装扫描与更新不消费订阅源索引、不写 marker，`resolveEffectiveSource(listId)` 为 null、`sourceUrl` 回退命中 child、残留缓存 `readIndex` 为 null、index→list 类型切换清理缓存；`client-refresh` 追加市场来源筛选只含 child/独立源、失效筛选清理并持久化、子仓库错误进入警告等断言。未发布再增：`settings-config` 覆盖默认加速源、历史迁移与显式清空（API 不暴露内部标记、清空后重新加载仍为 `[]`）；`github-network` 断言默认计划首项为 `https://gh-proxy.com/<原 URL>`（无 Authorization）、随后直连带 Bearer、非 GitHub 不代理；`tests/fixtures/marketplace-server.mjs` 与 `self-update` 启动前写入 `githubProxyUrls: [], githubProxyUrlsCustomized: true`，避免测试访问真实默认代理。本轮：`settings-config` 覆盖新建数据目录默认 15 分钟、旧 0/越界/非整数迁移 15、旧正整数视为已自定义、显式 0 保留且内部标记不通过 API 返回；`sync-auto-update` 断言同步响应与持久化的 `lastResult` 不再含 `selfUpdate`；`self-update` 覆盖 check 在开启自动更新时自动 apply 并归一响应；`client-settings`/`client-i18n` 覆盖前端 `autoUpdate` 处理、开启开关触发检查、同步不清红点、`main.js` 周期检查与同步间隔默认兜底 15（仍 33 套件 93 项）。
- **v1.0.0 安全与稳定性修复**：`http-security` 覆盖请求信任校验（Host 必须环回、Origin 与 Host 一致、写请求 `X-Requested-With`、非空 body 需 JSON Content-Type、403 `forbidden-request`）与源地址内嵌凭据拒绝；`source-store-lifecycle` 覆盖 `dispose()` 取消、订阅子项有界并发/跳过禁用、完全重合新源自动禁用与指纹缓存。`net.safeFetch` 在请求前解析 DNS 并拒绝私网/环回/链路本地等地址，手动逐跳重定向（最多 5 跳）；测试经 `start({ allowPrivateNetwork: true })` 显式放开。
- **性能与生命周期现状**：冲突指纹按索引对象缓存复用（`compareFingerprints` 为纯函数），`add`/`refresh`/`setEnabled` 合并 `persist`；catalog/detail 的 SQLite 扫描缓存未实施（外部插件目录变更难以可靠失效），保留每次只读查询；`SourceStore.dispose()` 通过 `AbortSignal` 取消订阅子仓库在途抓取，子项抓取有界并发（默认 4）。
- 静态测试 `client-i18n` 递归扫描整个 `minimax-plugin-marketplace/miniapp/client/`（`index.html` + `css/*.css` + `js/**/*.js`）：校验 zh/en 字典键集合一致、`t()` 与 `data-i18n*` 引用完整、en 字典不含中文（`lang.zh` 除外）、渲染路径无硬编码中文、`index.html` 引用的静态资源存在且无内联 `<style>`/`<script>`、无 http(s) 外链、ESM 语法有效；校验 `appearance.v1` 四值（含 `custom`）、自绘取色窗口标记（`color-picker.js` / `#color-picker-dialog` / 无原生 `<input type="color">` 残留）与背景色四选项控件；校验主题色 3 列×2 行网格、`system` 默认与旧 `blue`/`graphite` 兼容、无石墨灰残留；校验前景色独立文字颜色四选项分段控件（`data-group="foreground"`/`data-action="set-foreground"`、`foreground.v1`/`foreground-color.v1`、`FOREGROUND_MODES`、`settings.foreground.*`）、背景色四选项保留；校验设置文案（`settings.foregroundTitle` 前景色 / Foreground color、`settings.appearanceTitle` 背景色 / Background、`settings.accentTitle` 主题色 / Theme color、`settings.accent.system` 跟随宿主 / Follow host、`colorPicker.titleForeground` 自定义前景色 / Custom Foreground Color、`colorPicker.titleAccent` 自定义主题色 / Custom Theme Color）；并以 DOM/localStorage 桩验证设置与取色窗口交互（主题色系统/预设/自定义切换、前景色 auto/dark/light/custom 调色板与自定义取色、背景色四模式、三组自定义共存、选中自定义即打开、确定/取消、无效 HEX 与 Esc 顺序）；校验标题栏（v1.22：`layout.css` 中 `.toolbar` 纵向且 `.toolbar-heading` 独占整行、`.toolbar[hidden]` 隐藏、旧 `.toolbar-controls`/`.toolbar-btn` 已移除，无 `.lang-control` 语言下拉残留；`#toolbar` 仅标题（v1.30 移除副标题，`app.subtitle` 键已删），`#installed-refresh-btn`/`#sources-refresh-btn` 位于各自面板并配套 `.panel-head .panel-refresh-btn` 与窄屏紧凑规则；刷新按钮忙碌时文字替换为旋转刷新图标（`marketplace-refresh-spin`、reduced-motion 停止）并锁定宽度（`ui.refreshWidths`）；侧栏 `.sidebar-nav` 占满高度、`.nav-item-settings { margin-top: auto; }` 与窄屏 `margin-top: 0`、桌面 `.sidebar` 宽度自适应导航内容（`width: max-content`，无固定宽度）与窄屏 `.sidebar` `width: 100%`；`shell.js` 设置页隐藏工具栏；设置页 `settings-nav`/`set-settings-section`/`ui.settingsSection` 与样式）；v1.21 追加断言市场搜索/分类/来源筛选位于 `#panel-market` 顶部 `#market-controls`（`.market-controls` 宽屏自适应与窄屏折行规则、旧 `.toolbar-market` 已移除）、内容区无常驻 `#statusbar`（改为 `#toast-layer`/`#toast` 右上角自动消失 Toast 与 `.toast-leaving` 动画，`status.dismiss` 已移除）；校验 v1.13 移除工具栏语言入口（`index.html` 与整个 client 无 `lang-select`/`lang-control`、字典移除 `lang.label`），设置页语言分段控件（`data-group="lang"`、`setLangMode`、`settings.langTitle`）仍保留；v1.14 追加断言设置新分区（`data-settings-section` network/sync/storage/about、密码 Token 输入不回显、`role="switch"` 开关、存储打开/清理与确认框、关于打开源仓库）、设置数据动作模块调用全部新 API、Token 清除与不打印日志、新分区无 hint 段落、全部新增错误码与后端 `MarketplaceError` 代码均在中英 `errors.*` 映射中；v1.15 追加断言日志页签/页面结构、`logs.*` 与 `errors.invalid-log-query` 双语键、`js/views/logs.js` API 调用与转义、清空确认框复用、`main.js` 日志动作与键盘顺序及日志页样式；v1.16–v1.17 追加断言 manifest 声明 `icon`/`darkIcon`，以及 `icon.png`（亮色）与 `icon-dark.png`（暗色）PNG 头（256×256、8-bit、colorType 6）；v1.22.1 改为断言侧栏无品牌区（`index.html` 无 `.sidebar-brand`/`.brand-mark`/`.brand-text`/`.brand-title`/`.brand-sub`，侧栏顶部直接是 `nav#tablist` 且无「Plugin Marketplace」文案节点，`layout.css` 无品牌样式，`app.heading`/`app.brandSub` 已移除），插件图标断言保留；v1.18 追加断言市场页无刷新动作（`TABS.market` 无 refresh 键、移除 `refresh.market`/`status.refreshedCatalog` 与旧工具栏 `refresh-btn`/`toolbar-controls` 标识）、源页刷新先 `POST /api/sources/refresh` 与新增摘要/失败状态键；v1.19 追加断言侧栏顺序为市场/已安装/源/日志/设置（`#tab-logs`、`#tab-settings` 在 `#tab-sources` 之后）、无 `.sidebar-foot`/`foot-note`/`footerNote`、无 `settings-dialog`/`logs-dialog` 弹窗层、存在 `panel-settings`/`panel-logs`（`role="tabpanel"`）、`TABS` 含 `logs`/`settings`、manifest author 为 `fangfuzha` 且版本与 `package.json` 一致；v1.24 追加断言网络分区 `<textarea>` + `data-setting-input="githubProxyUrls"` + `settings-textarea`、`parseProxyList`/`commitGithubProxyUrls`、`main.js` textarea Enter 换行与 Ctrl/Cmd+Enter 提交、client 无旧 `githubProxyUrl` 单值字段残留、`.settings-textarea` 样式、`.storage-row-actions` 固定两列网格与按钮铺满列宽；v1.22 追加断言设置页顶部导航（`settings-nav`、五个分区标签与 `data-settings-pane`、默认外观、切换更新 `ui.settingsSection`/`aria-selected`/还焦、语言重渲染与 `enterSettings` 保留当前分区、新 i18n 键与 en 无中文）；v1.26 追加断言 README 详情分区（条件 `readme` 页签、`readmePaneHtml`/`loadReadme`/`retry-readme`、`js/markdown.js` 仅 http(s)、`main.js` 按实际渲染页签排序并分发重试、`detail.tabReadme`/`detail.viewReadme` 双语键、`.markdown-body` 样式）；v1.27 追加断言更新红点（`index.html` 的 `#settings-update-dot`/`#settings-update-note` 初始隐藏、`settings.js` 同步标签 `settings-sync-update-dot`、`update-indicator.js` 渲染逻辑、`actions.js` 静默检查、`main.js` 启动与节流、`shell.js` 自动引导同步分区、`.nav-update-dot` 使用 `--mcode-danger` 与 `[hidden]` 规则、双语键存在）。
- `client-settings` 复制前端 JS 树并以 fetch/状态桩验证：并行加载 settings/storage/about、部分更新与非法输入保留草稿、Token 只随请求体发送且不留在状态/渲染/日志并可清除、自动同步间隔与开关、立即同步摘要（不再含自我更新）与 `409 sync-busy` 本地化、检查/立即更新与自动更新结果（成功清红点、失败保留重试）、启用自动自我更新开关即检查、存储打开/清理与清理白名单、打开源仓库成功/失败。
- `client-logs` 以 DOM/fetch 桩验证日志页：通过 `switchTab('logs')` 进入页面即请求 `GET /api/logs?limit=200`、页面渲染于 `#panel-logs`（不设 `#app` `inert`、无弹窗头/关闭按钮）、文本转义、级别筛选与筛选空态、类别下拉、搜索防抖、加载更多追加去重、嵌套 meta 展平与秒级时间、筛选跨页签保留、刷新 `role="status"`、切换语言重渲染并保留当前标签、加载失败错误态与重试、清空确认框（取消后焦点还原到「清空」按钮/确认后 `POST /api/logs/clear` 与「已清空 N 条日志」）、确认框关闭后 `#app` 恢复可交互；并直接断言 `buildLogsPath` 的参数顺序/编码与缺省 URL。
- `client-refresh` 以 DOM/fetch 桩验证：市场、设置与日志标签下 `refreshCurrent` 不发请求，市场/日志显示主标题栏而设置页 `toolbar.hidden === true`；`switchTab('settings')` 并行请求 `/api/settings`/`/api/storage`/`/api/about` 并渲染 `#panel-settings`（含顶部 `settings-nav`）、`switchTab('logs')` 请求 `/api/logs?limit=200` 并渲染 `#panel-logs`、语言切换保留当前标签与标题、视图 localStorage 可保存/恢复 `settings`/`logs` 标签；已安装面板内「重新扫描」与源面板内「重新加载源」按钮存在，刷新中两按钮禁用、文字替换为旋转刷新图标并保持点击前宽度（`aria-busy`/`aria-label`）；源标签点击先 `POST /api/sources/refresh`，随后依次重新加载源/目录/已安装，部分失败与成功分别以 Toast 显示数量摘要（含对应 kind 类）、接口失败显示错误但仍重载本地数据；单源刷新先 `POST /api/sources/:id/refresh` 再重载源/目录/已安装。
- 预览目录（inbox）相关：`storage-manage` 覆盖 inbox 可清理并保留空目录与统计、打开根目录与具体 entry、非法 entry 与符号链接被拒绝且不调用 opener、非 inbox + entry 返回 400；`packages-install` 覆盖 inboxEntry、instructions 预览目录文案、按插件名隔离的 detail inbox、损坏/外来/direct 标识忽略、清空后空数组、direct 无 inboxEntry；`sources-catalog` 覆盖 detail inbox 初始空基线；`client-i18n`/`client-settings`/`client-refresh` 覆盖术语统一为预览目录、预览目录行清理按钮与标签、已下载徽标与切换版本重置、`open-inbox` 请求体（带/不带 entry）、失败 Toast、忙碌禁用、下载忙碌文案与成功后状态更新、结果框打开按钮、direct 无打开按钮。
- `client-toast` 以 DOM/fetch 桩与 `mock.timers`（仅 fake `setTimeout` 并在 finally 恢复）验证 Toast：`setStatus` 立即显示且无离开态、固定 3600ms 后进入 `toast-leaving` 并在 200ms 退出动画后隐藏且 `ui.status === null`（再次 `renderStatus` 不复现）、新消息覆盖并重置计时（旧定时器不会提前关闭新消息）、语言切换重渲染更新文案但不重置计时。
- `sources-refresh-all` 覆盖 `POST /api/sources/refresh`：刷新所有启用源（禁用源跳过、仓库清单重新拉取 `.txt` 并对账子源）、单源失败隔离并收集 `errors` 统计、响应返回最新 `sources` 及 `sources refreshed all` 事件日志。
- `logs` 覆盖后端日志：LogService 脱敏（Token/Bearer/敏感 meta 键/URL 凭据）、倒序/limit/level/category/q 过滤、重启读回、损坏行忽略、字节轮转与目录总大小裁剪、归档不被重写、旧文件迁移、clear；以及 `/api/logs` 参数校验（`invalid-log-query`）、`total`/`storeTotal`/`categories` 语义、清空审计条目、启动/设置/包检查/存储清理/同步事件落盘，并断言设置保存的 Token 与非法凭据不出现在日志 API 或日志目录文件中。
- `health-static` 覆盖 `/marketplace`、`/marketplace/css/*.css`、`/marketplace/js/main.js` 的 200 状态与 content-type。
- `plugins-dir` 单元测试 `resolvePluginsDir`：环境变量非空优先且空白回退推导、临时目录构造的宿主 `<dataRoot>/v2/plugin-data/liveboards/<pluginId>` 推导 `<dataRoot>/plugins`（不取临时 `pluginRoot` 父目录）、段名大小写与 POSIX/Windows 盘符形态、dataDir 不含该结构或缺失时回退 `dirname(pluginRoot)`；不触碰真实目录或网络。
- `real-data-guard` 要求测试不得触碰真实 MCode 数据目录或真实网络，测试代码中不出现真实数据目录字面量。

- `package-layout`：校验插件运行包位于 `minimax-plugin-marketplace/`（清单、Mini App、图标、package.json 存在，且不含 README/订阅清单）、仓库根保留 README/AGENTS/docs/examples/tests/订阅清单、清单与 package.json 名称/版本一致、仓库根无重复 `.minimax-plugin/` 或 `miniapp/`；并在临时目录运行 `scripts/release.mjs pack --out-dir`，用插件 `zip.mjs` 的 `parseZip`/`readEntryData` 断言 ZIP 根含清单、Mini App、服务端、客户端、package.json、图标与 `minimax-plugin-repo-list.txt`（内容与根文件一致）、不含 `README.md`，`.zip.sha256` 与 ZIP 摘要一致。`self-update` 使用本地 mock GitHub Releases API JSON + ZIP + `.sha256` 夹具（`tests/fixtures/http.mjs` 的 `githubApiRoutes`），覆盖 draft/prerelease、无 ZIP、校验缺失/不匹配、ZIP 内清单版本读取、apply 复用缓存与回滚；新增回归：运行副本作为子进程 cwd 被占用时仍成功替换安装目录，运行副本保持 1.0.0 不变。

## 命令

在仓库根目录运行（运行时 Node 18+；完整测试需 Node ≥22.5，因 `installed-scan` 使用 `node:sqlite`、`client-toast` 使用 Node ≥20.4 的 `mock.timers`；测试位于根 `tests/`）：

```bash
npm test                            # 等价于 node tests/server.test.mjs
node tests/server.test.mjs          # 单元/集成测试（93 项，33 个套件文件，必须全过）
node scripts/check-version.mjs      # 版本一致性（清单/package/health，CI 在测试前运行）
for f in $(find minimax-plugin-marketplace/miniapp/node tests scripts -name '*.mjs'); do node --check "$f"; done
for f in $(find minimax-plugin-marketplace/miniapp/client/js -name '*.js'); do node --input-type=module --check < "$f"; done
```

## 验收清单

- [ ] 所有后端与测试 `.mjs` 通过 `node --check`；`minimax-plugin-marketplace/miniapp/client/js/**/*.js` 全部通过 `node --input-type=module --check`（真实 ESM 语法）。
- [ ] `node tests/server.test.mjs` 全过（93 项，含 `package-layout` 布局与发布 ZIP 产物断言、`plugins-dir` 解析测试、`client-i18n` 静态扫描与 v1.14/v1.15/v1.18/v1.19/v1.21/v1.22 标题栏/面板刷新/侧栏设置入口/设置顶部导航/Toast/市场控件断言、v1.23 前景色/背景色/主题色三独立维度断言、v1.24 多 GitHub 加速源/按序回退/目录打开/按钮两列对齐断言、设置/取色 DOM 桩交互测试、`client-settings` 设置动作桩测试、`client-logs` 日志页桩测试、`client-refresh` 刷新/设置页/日志页/来源详情弹窗桩测试、`client-toast` Toast 定时回归测试、`sources-refresh-all` 刷新全部源测试、`health-static` 静态路由断言与 v1.20 ZIP 显式目录条目/文件目录冲突回归，以及 settings/sync/self-update/storage/logs/github-network 后端套件）。本轮补充：`client-logs` 追加 offset 分页断言（追加页按服务端原始条数推进、去重不改变 offset、空页对齐 total 并停止加载更多、筛选重置 offset）；`client-refresh`/`client-i18n` 断言打开的下拉菜单在视口变化与内容区滚动时重新定位（`positionPickerMenu`），picker 键盘导航复用 `nextNavIndex`；`scripts/check-version.mjs` 校验清单、package 与 health 三处版本一致。
- [ ] 前端无任何 http(s) 外部资源；静态资源一律用 `/marketplace/...` 绝对路径；图标全部为内联 SVG。
- [ ] 标题栏仅保留标题（v1.22；v1.30 移除副标题；无 `#toolbar-controls`/工具栏刷新按钮/语言下拉）：市场/已安装/源/日志显示 `header#toolbar`，设置页 `toolbar.hidden = true`（`.toolbar[hidden] { display: none !important; }`）；无 `#toolbar-subtitle`/`app.subtitle`；刷新按钮位于各自面板 `.panel-head` 右侧（`#installed-refresh-btn` 重新扫描、`#sources-refresh-btn` 重新加载源，`data-action="refresh-current"`，内联 SVG + 文案，刷新中禁用、文字替换为旋转刷新图标、锁定点击前宽度并设 `aria-busy`/`aria-label`；源页先 `POST /api/sources/refresh` 再重载本地数据，市场/日志/设置 `refreshCurrent` 不发请求），≤480px 仅图标；市场搜索/分类/来源筛选位于 `#panel-market` 顶部 `#market-controls`：>760px 搜索自适应（`flex: 1 1 220px; min-width: 180px`）、两个 picker 自然宽度、不足时左对齐折行；≤760px 搜索独占首行、两个 picker 等分次行；无横向溢出或裁切。
- [ ] 消息提示为右上角自动消失 Toast（v1.21）：操作结果写入 `#toast`/`#toast-text`（`role="status"` 区域，按 `info/success/warning/error` 着色），最新消息覆盖并重置计时，固定时长（`TOAST_HOLD_MS = 3600`）后进入 `toast-leaving` 离开动画（`TOAST_EXIT_MS = 200`）再隐藏并清空 `ui.status`；切换语言重渲染只更新文案不重置计时；无常驻 `#statusbar`/关闭按钮/`dismiss-status`/`status.dismiss` 残留。
- [ ] 界面保持 macOS HIG 风格：五页签侧边栏（v1.22.1 无品牌区、顶部直接是导航；主导航市场/已安装/源/日志，`#tab-settings` 带 `.nav-item-settings` 经 `.sidebar-nav { flex: 1 1 auto; }` + `margin-top: auto` 固定左下角、窄屏顶部紧凑导航 `margin-top: 0` 仍可达，桌面侧栏宽度随导航文本自适应（`width: max-content`）、窄屏 `width: 100%`，无底部 `.sidebar-foot` 与「仅连接本机服务」文案）+ 标题栏 + 右上角 Toast + Inspector 抽屉 + Alert 对话框 + 设置页/日志页（`#panel-settings`/`#panel-logs`，不再使用模态弹窗）；`:root[data-theme]` 与 `prefers-color-scheme` 双主题可用；前景色=文字颜色四选项（跟随宿主/深色/浅色/自定义）即时生效并持久化（`foreground.v1`/`foreground-color.v1`；`auto` 清除 inline 文字变量、`dark`/`light` 固定文字调色板、`custom` 派生 `--mcode-text*`）；背景色四选项（跟随宿主/深色/浅色/自定义）保持原有行为，手动选择不被宿主覆盖；主题色（原 accent 分组）3 列×2 行（跟随宿主动态/紫/粉/橙/绿/自定义，已移除石墨灰）在明暗主题下均生效、跟随宿主默认（动态取当前宿主明暗主题下的系统默认强调色浅 `#007aff` / 深 `#0a84ff`；`data-accent="system"` 无预设覆盖与 inline 变量，`data-accent="custom"` 使用 inline 派生变量）；点击任意自定义即选中并打开自绘取色窗口（2D 色域 + 色相 range + HEX 校验，确定应用、取消不改值；标题分别为自定义前景色/背景色/主题色），无原生 `<input type="color">`；背景色覆盖背景层并按相对亮度自适应基调，切回其它模式清除覆盖但保留 `background.v1`，并重新应用前景色覆盖；前景色、背景色与主题色互相独立可同时生效；设置页无说明性文案。
- [ ] v1.14 设置新分区（GitHub 与网络 / 同步与更新 / 数据与缓存 / 关于）：进入设置页并行加载 settings/storage/about，失败占位可重试且不阻塞其他分区；Token 输入始终为空且不回显，已配置时可清除；同步/检查更新/立即更新/清理目录期间控件禁用并有 `role="status"` 结果；目录清理仅限 cache/downloads/trash/tmp/inbox/logs 且经 Alert 确认框（logs 经 `LogService.clear()` 并保留审计条目）；窄屏可滚动不溢出；client 无 http(s) 字面量。
- [ ] 设置入口为侧栏左下角的 `#tab-settings` 页签（同一 `role="tab"` 导航页签，≤760px 紧凑顶部导航仍可达、可横向滚动不溢出）；`switchTab('settings')` 隐藏主标题栏并加载渲染设置页，无模态焦点陷阱；设置页顶部导航 `#settings-nav`（`role="tablist"`）切换外观/网络/同步与更新/数据与缓存/关于（默认外观，`ui.settingsSection` 记录当前分区，切换更新 `aria-selected`/面板 `hidden` 并还焦，语言切换与再次进入保留分区，新 i18n 键 zh/en 一致）；语言分段控件切换语言立即重渲染并保留当前标签与焦点；取色窗口打开时 `#app` 设 `inert`、焦点陷阱在取色窗口内、Esc 先关取色窗口、关闭后焦点回 `#panel-settings` 内触发选项。
- [ ] JS 引用的 `#id` 与 `index.html` / 动态模板一致；localStorage 键（view/cache/lang/foreground/foreground-color/appearance/background/accent）与 API 调用路径保持兼容；设置页无已移除键残留、client 无原生 `<input type="color">`。
- [ ] v1.15/v1.19 日志：侧栏主导航「源」之后（设置入口在左下角）`#tab-logs` 页签（窄屏可达）切换到 `#panel-logs` 页面；进入请求 `GET /api/logs?limit=200`，支持级别筛选、类别下拉、搜索（防抖）、加载更多（去重）、刷新/清空（复用 Alert 确认框并以 `role="status"` 报告，确认期间仅 `#app` `inert`、取消还焦到清空按钮），最新在前、秒级本地化时间、级别徽章、嵌套 meta 展平、空/加载/错误重试，筛选跨页签保留；页面无模态焦点陷阱，语言切换保留当前标签；`logs.*` 与 `errors.invalid-log-query` 双语一致；后端日志存于 `<dataDir>/logs/`（活动 `logs.jsonl` + 归档 `logs-NNNNNN.jsonl`，单文件 1MB 轮转、目录总大小 5MB 上限）、`limit` 上限 500、`total` 为筛选匹配数，绝不记录 Token/Authorization/设置请求体。
- [ ] v1.28.4 订阅子仓库扁平展示与重复添加刷新：源页订阅源子仓库卡片位于「插件仓库源」组并标注 `sources.fromSubscription`，可刷新、子仓库可独立启停（v1.30.0 起）、无删除；订阅源卡片只显示子仓库数量；子仓库 id 可刷新（`refreshSource`）。`POST /api/sources` 重复添加已有顶层源或被覆盖仓库时触发 `_fetchInto` 刷新并持久化，覆盖仓库刷新父订阅源并返回刷新后的子源；33 套件 93 项通过。
- [ ] v1.30.0 来源冲突校验与仓库源启停：`source-conflicts.mjs` 指纹与双向覆盖率指标、完全重合按连通分量协调并自动禁用（持久化）、`conflicts` 响应字段、child `enabled`/`conflictDisabled`、child 独立启停、catalog 跳过禁用 child、源页冲突警告/卡片 note/徽章与子仓库启停按钮、双语键；33 套件 93 项通过。
- [ ] 已安装插件图标：`installed.mjs` 读取每个插件目录清单的 `icon`/`darkIcon`（字符串、去前导 `./`、`checkPackagePath`、仅 PNG/JPEG/WebP、`realpath` 防逃逸、普通文件 1 字节–5 MiB），`/api/installed` 条目返回 `iconUrl`/`darkIconUrl`（暗色与亮色同路径或非法时为 `null`），`GET /api/installed/icon?name=&variant=light|dark` 按清单 `name` 匹配目录并在请求时重新校验后返回字节（私有缓存 1 小时）；前端 `models.normalizeInstalled` 透传、`views/installed.js` 用 `iconHtml(item.iconUrl, label, item.darkIconUrl)`，加载失败由全局 `.icon-img` 捕获回退首字母；`installed-manage` 覆盖亮/暗字节、无效暗色回退、同路径不输出、错误分支，`client-i18n` 断言静态标记；33 套件 93 项通过。
- [ ] 已安装插件来源回退匹配：`sourceIdentityKey`（GitHub 仓库根复用 `repoIdentityKey`，其他 URL 规范化）与 `resolveEffectiveSource` 在 marker `sourceId` 不存在时按 `sourceUrl` 回退到启用中的订阅子仓库/顶层仓库源，再回退禁用来源；`installed.mjs` 扫描与 `updatePackage` 均使用，禁用仍 `source-disabled`、缺失仍 `source-unavailable`；`installed-manage` 覆盖回退扫描/更新/禁用/匹配不到；33 套件 93 项通过。
- [ ] v1.29.0 源页内部水平导航：`#sources-nav` 在 `#sources-list` 内最前，订阅源/插件仓库源页签带数量，`role="tabpanel"` 面板按 active 加 `hidden`，默认订阅源，`ui.sourcesSection`/`setSourcesSection` 切换并还焦，`main.js` 支持方向键/Home/End，语言切换与刷新保留页签，添加源自动切到对应页签；33 套件 93 项通过。
- [ ] v1.28 内置订阅源与源页分组：仓库根 `minimax-plugin-repo-list.txt` 仓库清单（发布 ZIP 将其放入插件根目录；当前含 `https://github.com/fangfuzha/minimax-code-plugins`）；`builtin-repo-list`（`builtin: true`、空清单合法、不可删除 `builtin-source-readonly`）；`#sources-list` 按订阅源/插件仓库源两组渲染（订阅源在前），内置卡片有徽章无删除按钮；zh/en 新键与 `errors.builtin-source-readonly` 映射；`builtin-sources` 套件通过。
- [ ] 确认无旧命名残留（旧包名、旧索引入口、与当前模块化结构不符的描述）。
- [ ] 涉及发布时使用宿主 miniapp 工具：publish → inspect → open，pluginId `minimax-plugin-marketplace`；若 `mcp_browser` 不可用，UI 浏览器验收标记为 UNVERIFIED。
