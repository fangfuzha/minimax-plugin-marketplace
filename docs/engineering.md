# 工程结构与命令

纯 Node 内置模块后端 + 浏览器原生 ES Modules 前端，无打包器、无第三方依赖、无外部资源。界面规则见 [ui-and-settings.md](./ui-and-settings.md)，接口与安全边界见 [api-and-security.md](./api-and-security.md)，验收要点见 [acceptance.md](./acceptance.md)，命令与发布见 [development.md](./development.md)。

## 前端模块树（minimax-plugin-marketplace/miniapp/client/）

```text
minimax-plugin-marketplace/miniapp/client/
├── index.html              # HTML 骨架：结构、id/data-i18n/aria；按序 link CSS 并加载 js/main.js
├── css/
│   ├── tokens.css          # 主题变量、data-accent 预设、字体栈
│   ├── base.css            # reset、排版、工具类
│   ├── layout.css          # 外壳、侧边栏、工具栏、内容区、响应式
│   ├── components.css      # Toast、表单、按钮、徽章、状态、Alert、设置页、取色窗口、日志页
│   └── views.css           # 市场卡片、来源卡片、已安装列表、详情模态框
└── js/
    ├── main.js             # 启动初始化、hooks 注入、事件分发
    ├── state.js            # localStorage 键、state/data/ui/env/hooks、视图缓存、格式化、刷新宽度锁定、可清理存储目标
    ├── api.js              # fetch 封装、统一错误与关键响应校验
    ├── request-queue.js    # 并发受限请求队列（优先级/超时/Abort 取消）
    ├── dom.js              # 选择器、escapeHtml、空/错误状态、图标 HTML、焦点辅助
    ├── icons.js            # 全部内联 SVG 图标（currentColor）
    ├── refresh-button.js   # 共享刷新按钮模板（禁用/aria/宽度锁定/旋转图标）
    ├── models.js           # 源/条目/详情/安装结果归一化与选择器（含 child id、inbox）
    ├── audit.js            # 权限审计渲染（风险 pill、已知/未知权限、minHostVersion、sourceCommit）
    ├── feedback.js         # 离线横幅与右上角自动消失 Toast
    ├── theme.js            # 宿主主题订阅、主题色/背景色/前景色与自定义派生
    ├── color-picker.js     # 自绘取色窗口（2D 色域/色相滑动条/HEX/焦点陷阱）
    ├── slider.js           # 可复用自定义滑动条（role="slider"、指针 capture、键盘步进）
    ├── scrollbar.js        # 通用自定义滚动条（4px 无轨道悬浮滑块、自动显隐与裁剪）
    ├── picker.js           # 统一自绘下拉（市场筛选、设置页、版本选择；键盘与视口定位）
    ├── dialogs.js          # Alert 确认框、焦点管理/inert
    ├── markdown.js         # 无依赖 Markdown → 安全 HTML（转义、仅 http/https、相对地址解析）
    ├── shell.js            # 六页签导航、标题栏（设置页隐藏）、面板刷新按钮、整页重渲染
    ├── update-indicator.js # 市场自身更新红点渲染
    ├── i18n/               # zh.js、en.js 与 index.js（语言模式、t()、applyLanguage、错误码本地化）
    └── views/              # market.js / installed.js / backups.js / sources.js（筛选、子仓库扁平卡片、内部导航、冲突提示）/ drawer.js / settings.js / logs.js
        └── settings/       # 设置数据层与分区子模块（单向依赖）
            ├── bits.js             # 共享设置片段
            ├── actions.js          # settings/sync/self-update/storage/open-repo 动作
            ├── network-section.js  # 加速源文本域与 Token
            ├── sync-section.js     # 同步间隔、立即同步、自动更新、自我更新
            ├── storage-section.js  # 目录列表/打开/清理
            └── about-section.js    # 关于信息与打开源仓库
```

- 静态资源一律使用 `/marketplace/...` 绝对路径（页面 URL 为 `/marketplace`），由 Node 静态路由按扩展名返回 `text/css` / `text/javascript` 等 content-type。
- 模块依赖单向：`views` → `state/dom/i18n/api/models/feedback/dialogs`；`dialogs` 不依赖 `views`（跨模块动作经 `state.js` 的 `hooks` 由 `main.js` 注入）；`main.js` 负责组装，无循环依赖。
- 严禁任何 http(s) 外部资源（无 CDN、远程字体、远程图片/脚本）；图标全部为内联 SVG。
- 字典拆分为 `js/i18n/zh.js` / `en.js`，键集合必须完全一致。

## 后端模块树（minimax-plugin-marketplace/miniapp/node/）

```text
minimax-plugin-marketplace/miniapp/node/
├── server.mjs                 # start(context)：数据目录、pluginsDir、路由、监听、dispose
└── lib/
    ├── http.mjs               # JSON 响应、请求信任校验、body 解析、静态文件
    ├── router.mjs             # 轻量路由与 exact/regex 匹配
    ├── routes/                # health/sources/catalog/installed/backups/packages/reveal/settings/sync/self-update/storage/logs
    ├── errors.mjs             # MarketplaceError 与 errorPayload
    ├── paths.mjs              # 插件名/路径限制与包内路径边界
    ├── plugins-dir.mjs        # pluginsDir 解析：环境变量 → v2/plugin-data 推导 → dirname(pluginRoot)
    ├── plugin-data.mjs        # 插件宿主数据根解析与卸载时按插件名删除 liveboards/hooks 数据
    ├── semver.mjs             # SemVer 校验/比较/排序
    ├── zip.mjs                # ZIP 解析、crc32、解包与安全边界
    ├── manifest.mjs           # Plugin V1 manifest 校验
    ├── manifest-permissions.mjs # 权限提取
    ├── sources.mjs            # 源层门面
    ├── source-url.mjs         # 源 URL 规范化/目标解析/抓取校验、GitHub raw 缓存绕过
    ├── index-format.mjs       # 新 snake_case 索引与旧 camelCase 兼容
    ├── repo-list.mjs          # .txt 仓库清单解析与本地/远程合并
    ├── source-store.mjs       # 顶层源与子仓库持久化/抓取、冲突指纹、resolveEffectiveSource、list 源隔离、内置源远程合并与缓存
    ├── source-conflicts.mjs   # 插件指纹与双向重合度比较
    ├── catalog.mjs            # 聚合目录与详情（source/权限过滤、list 源隔离、plugin.inbox）\n    ├── index-permissions.mjs # 索引权限声明校验/解析、筛选语义与声明-审计比对
    ├── inbox.mjs              # 预览目录扫描与按插件名汇总版本
    ├── github.mjs             # GitHub 链接解析、下载分类、归档剥离/下钻
    ├── download.mjs           # http(s) 下载（加速源回退/超时/大小上限）与 SHA-256
    ├── git-download.mjs       # git 可用性探测、浅克隆/子目录 checkout、树摘要与安全复制
    ├── gh-download.mjs        # gh 可用性/登录探测、zipball 与 Release 资产流式下载、错误映射
    ├── packages.mjs           # 包层门面
    ├── packages-inspect.mjs   # 包检查
    ├── packages-install.mjs   # 预览目录下载、预览令牌直接安装、更新、卸载与回滚
    ├── installed.mjs          # 扫描、标识/见证识别、权限审计、禁用查询、图标解析与 readInstalledIcon
    ├── markers.mjs            # 安装标识读写校验
    ├── ownership.mjs          # 归属密钥 + 签名见证、目录摘要、旧标识 TOFU 迁移
    ├── backups.mjs            # 备份创建/列表/删除、保留份数、保护与恢复检查
    ├── swap-journal.mjs       # 替换日志、目录身份与崩溃恢复
    ├── coordination.mjs       # prepare/read/write 三通道、source/target 修订号
    ├── install-previews.mjs   # 单槽预览令牌（TTL/一次性）与遗留清理
    ├── pending-actions.mjs    # 待重启变更记录（最多 50 条）
    ├── miniapp-permissions.mjs # MiniApp 权限归一化/风险评估/最低宿主版本
    ├── json-file.mjs          # JSON 原子读写
    ├── log-service.mjs        # 事件日志（脱敏、轮转、上限、过滤分页、计数、清空）
    ├── settings-store.mjs     # settings.json 校验/持久化、Token 脱敏、固定更新地址、同步间隔迁移
    ├── net.mjs                # GitHub 判定、加速源计划、Token 作用域、safeFetch（SSRF/逐跳重定向）
    ├── storage.mjs            # 目录映射、测量与白名单清理
    ├── self-update.mjs        # GitHub Releases 更新、校验、缓存、staging/原子替换
    ├── sync-service.mjs       # 自动同步、源刷新、managed 插件更新编排
    ├── about.mjs              # 插件元数据与源仓库地址
    └── reveal.mjs             # 深链打开插件详情
```

## 包清单与结构

- 仓库布局：仓库根为 GitHub 仓库（`README.md`、`AGENTS.md`、`docs/`、`examples/`、`tests/`、根 `minimax-plugin-repo-list.txt`、`.github/workflows/`、`scripts/`、`.gitignore`）；插件运行包位于 `minimax-plugin-marketplace/`。
- 插件清单 `.minimax-plugin/plugin.json`（版本 1.4.0，author `fangfuzha`，category `Code`，apps/mcpServers/skills 为空数组，`icon`/`darkIcon`）与 `package.json`（版本 1.4.0，`private`，`scripts.test`）；`icon.png`/`icon-dark.png` 为 256×256 8-bit RGBA PNG（亮色蓝渐变底 + 白色图形，暗色深海军蓝底 + 浅蓝白图形）。
- `miniapp/miniapp.json`：`schemaVersion: 1`，`artifacts.client: ["./miniapp/client"]`（目录根）、`artifacts.node: ["./miniapp/node"]`，`runtime.kind: "process"`、`entry` 为 `./miniapp/node/server.mjs`、`lifecycle: "on-demand"`，`surface.path: "/marketplace"`，窗口 1100×760（min 640×480，可缩放），不声明 `permissions`。
- 示例：`examples/minimax-plugin-bazaar.json`（新格式索引）与 `examples/minimax-plugin-repo-list.txt`（仓库清单订阅源）。
- 订阅清单只有仓库根 `minimax-plugin-repo-list.txt`：既是内置订阅源优先读取的清单，也由打包脚本写入发布 ZIP 根目录。
- 打包、同步、CI 与发布脚本见 [development.md](./development.md)（`scripts/release.mjs`、`scripts/sync-local.mjs`、`.github/workflows/`）。

## 测试结构

- 测试位于仓库根 `tests/`（不随插件包发布，运行时不会加载）：入口 `tests/server.test.mjs` 引入 `tests/fixtures/*` 与 `tests/suites/` 下 42 个套件，共 138 项；另含 `tests/helpers.mjs`、`tests/real-state.mjs`。
- 套件：`health-static`、`plugins-dir`、`sources-catalog`、`packages-inspect`、`packages-install`、`sources-manage`、`installed-scan`、`reveal`、`download`、`git-download`、`gh-download`、`download-methods`、`source-format`、`installed-manage`、`client-i18n`、`github-repo-install`、`repo-list-sources`、`settings-config`、`github-network`、`sync-auto-update`、`self-update`、`storage-manage`、`client-settings`、`client-logs`、`client-refresh`、`client-toast`、`client-markdown`、`sources-refresh-all`、`logs`、`real-data-guard`、`builtin-sources`、`source-conflicts`、`http-security`、`source-store-lifecycle`、`subscription-isolation`、`package-layout`、`plugin-ownership-backups`、`coordination-previews`、`permissions-commits-catalog`、`client-request-queue`、`client-backups-pending`、`client-audit-preview`。
- `client-i18n` 静态扫描整个 `minimax-plugin-marketplace/miniapp/client/`（`index.html` + `css/*.css` + `js/**/*.js`）：zh/en 字典键集合一致、`t()` 与 `data-i18n*` 引用完整、en 字典无中文（`lang.zh` 除外）、渲染路径无硬编码中文、`index.html` 引用资源存在且无内联 `<style>`/`<script>`、无 http(s) 外链、ESM 语法有效；并断言主题/前景/背景/取色窗口、标题栏与面板刷新、侧栏与设置导航、Toast、市场控件、来源页与详情弹窗、日志页等 DOM/样式标记。
- `package-layout`：断言插件运行包位置（清单、Mini App、图标、`package.json`，不含 README/订阅清单）、仓库根保留项、名称/版本一致；在临时目录运行 `release.mjs pack`，用 `zip.mjs` 断言 ZIP 根含根订阅清单且不含 README、`.zip.sha256` 与摘要一致。
- `client-settings`/`client-logs`/`client-refresh`/`client-toast`/`client-markdown`/`client-request-queue`/`client-backups-pending`/`client-audit-preview`：DOM/fetch 桩覆盖设置动作、日志分页筛选、刷新流程、Toast 计时、Markdown 渲染、请求队列、备份页与待重启提示、权限审计与安装预览确认。
- `real-data-guard`：测试不得触碰真实数据目录或真实网络，测试代码中不出现真实数据目录字面量。

## 命令

在仓库根运行（CI 使用 Node 22，见 `.github/workflows/`；完整测试需支持 `node:sqlite` 与 `mock.timers` 的 Node ≥22.5）：

```bash
npm test                            # 等价于 node tests/server.test.mjs
node tests/server.test.mjs          # 单元/集成测试（138 项，42 个套件文件，必须全过）
node scripts/check-version.mjs      # 版本一致性（清单/package/health，CI 在测试前运行）
for f in $(find minimax-plugin-marketplace/miniapp/node tests scripts -name '*.mjs'); do node --check "$f"; done
for f in $(find minimax-plugin-marketplace/miniapp/client/js -name '*.js'); do node --input-type=module --check < "$f"; done
```
