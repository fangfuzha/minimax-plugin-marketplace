# 使用指南

面向插件市场用户的使用说明：添加源、浏览与检查、安装、已安装管理、错误提示、发布自己的源与已知限制。界面与配色见 [ui-and-settings.md](./ui-and-settings.md)，网络/同步/缓存/关于设置见 [settings.md](./settings.md)，源格式见 [source-index-format.md](./source-index-format.md)。

## 快速开始

1. 在 MCode 中打开「插件市场」（surface `/marketplace`）。
2. 在「源」标签添加源地址（GitHub 仓库根地址、`minimax-plugin-bazaar.json` 直链或仓库清单 `.txt` 订阅链接）。
3. 切到「市场」标签浏览、搜索，点击卡片打开详情并「检查包」。
4. 选择安装方式：「下载到预览目录」（推荐，先人工检查）或「直接安装」（需输入插件名确认）。
5. 切到「已安装」标签管理插件：市场安装的插件可更新或卸载，外部安装的插件仅可查看。

## 添加源

在「源」标签输入地址并点击「添加源」。支持以下形式：

- **JSON 索引直链**：如 `https://example.com/marketplace/minimax-plugin-bazaar.json`。
- **GitHub 仓库根地址**：如 `https://github.com/<owner>/<repo>`，后端依次尝试 raw 下 `HEAD`、`main`、`master` 的 `minimax-plugin-bazaar.json`。
- **仓库清单 .txt 订阅源**：如 `https://raw.githubusercontent.com/<owner>/<repo>/main/minimax-plugin-repo-list.txt`，每行一个 GitHub 仓库根地址，后端自动抓取各子仓库索引并在市场目录聚合；空文件或仅注释/空行是合法空清单，只有存在内容却无合法链接时才报 `repo-list-empty`。
- **其他 http(s) 链接**：先抓取内容嗅探（trim 后以 `{` 开头按索引，否则按仓库清单）；既不是合法索引也没有合法仓库链接则报错。

补充：

- 漏写协议会自动补全为 HTTPS；重复添加同一 URL 返回已有源并重新抓取刷新；与已启用源内容完全重合的新源会正常加入但默认自动禁用（与 URL 无关，保留顺序靠前的已有源启用），可在源页手动启用切换。http(s) 源地址不得内嵌用户名/密码。
- 相对 URL（`icon_url`、`readme_url`、`download_url` 等）按源地址解析：GitHub 仓库根 → raw 根，JSON / 清单直链 → 所在目录。
- 本地测试可设置 `MARKETPLACE_ALLOW_FILE=1` 使用 `file://` 源。
- 未知字段忽略；类型错误、缺必填、非法插件名或版本会使整个源解析失败（`source-parse-failed`）并在源卡片显示原因。
- 订阅清单的添加、刷新、启用/停用、删除均作用于顶层源；子仓库卡片可单独启用/停用（只影响自身，父订阅源停用时隐藏启停按钮）；删除顶层源同时清理子源缓存。订阅源只管理子仓库，不作为插件内容来源。
- 已启用订阅源的子仓库与同 URL 的独立 GitHub 仓库源自动去重（订阅源优先；独立源配置保留，订阅源停用/移除或清单不再包含后恢复）；重复添加已覆盖的仓库返回刷新后的订阅子源（会刷新父订阅源），不新建顶层源。源内容重合时源页显示冲突警告：应用名称重合/同版本重合为 0–100% 的双向覆盖率；部分重合仅提示，两项 100% 且内容完全一致时自动禁用一方，可手动重新启用切换（启用者优先，另一方自动禁用）。
- 内置订阅源 `builtin-repo-list` 合并安装目录自带的 `minimax-plugin-repo-list.txt`（发布 ZIP 根目录即插件根）与官方仓库 `https://github.com/fangfuzha/minimax-plugin-marketplace` 的同名清单：本地条目优先，远程仅追加合法且未重复的仓库；远程不可用、内容非法或合并超限时静默降级，不影响本地清单与子仓库刷新；远程成功过的清单会缓存在数据目录，之后失败仍沿用上次结果。可刷新/启停，但不可删除；空文件或仅注释仍是合法空清单。当前清单包含 `https://github.com/fangfuzha/minimax-code-plugins`。
- **刷新**：市场页无刷新按钮，主标题栏也无刷新按钮；「已安装」页标题行右侧为「重新扫描」，「源」页标题行右侧为「重新加载源」（点击期间按钮禁用，文字替换为旋转图标并保持原宽度）。点击「重新加载源」先调用 `POST /api/sources/refresh` 远程刷新所有启用的源（禁用源跳过，单个源失败不影响其他源），随后重新加载源列表、插件目录与已安装数据，并以 Toast 报告成功/失败数量摘要；源卡片上的「刷新」调用 `POST /api/sources/:id/refresh` 刷新该源后同样重新加载。

## 浏览、详情与检查包

- **市场**：按源聚合插件条目，搜索框与分类/来源筛选位于内容区顶部，展示图标、名称、版本、来源与已安装徽章；订阅清单来源展开各子仓库条目（来源显示子源名称并保留父订阅源信息）；订阅源本身不是内容来源，`source` 筛选只接受仓库源或子仓库 id。市场来源筛选只列独立仓库源与订阅子仓库，失效的已保存筛选会被清理并重新加载目录。
- **已安装**：扫描本机插件目录，列出版本与启用/禁用状态（未知显示 `—`）；每行显示插件自身清单里的图标（`icon` 亮色、可选 `darkIcon` 暗色，随宿主明暗主题切换），清单缺失、图标非法或文件不存在时回退首字母；市场安装显示「插件市场安装」徽章、来源与安装时间；外部安装显示「外部安装」徽章，仅可查看并通过「打开详情」在 MCode 中查看。安装标识里的 sourceId 已不存在时，按记录的 sourceUrl 匹配当前源/订阅子仓库，仍匹配不到才显示来源不可查。
- **源**：通过内部水平导航在「订阅源 / 插件仓库源」两个页签间切换（默认订阅源，空组显示空态文案）；源卡片按 `kind` 显示「索引源 / 订阅清单」徽章，内置源另有「内置」徽章且无删除按钮，展示名称、作者、条目数、上次刷新时间与失败原因；订阅清单卡片仅显示子仓库数量，子仓库以独立卡片显示在「插件仓库源」组，标注「来自订阅源」，提供刷新与自身启停（无删除）；存在冲突的来源显示警告区与卡片徽章/说明。点击仓库源卡片（含订阅子仓库）打开来源详情弹窗：无冲突时展示来源同步状态与「该来源应用」列表，有冲突时展示当前/冲突来源、应用名称重合/同版本重合指标与处理提示。
- **详情抽屉**：顶部内部分区导航切换「概览 / README / 版本 / 检查 / 安装」（README 仅在插件提供时出现），默认概览；概览展示来源信息（子源名称、父订阅源、源地址、作者）、维护者/发行者及其主页、项目主页、仓库、README、问题反馈与预览图（点击经本机 `POST /api/open-url` 打开，仅 http/https）；README 分区由后端拉取插件 README 并在抽屉内安全渲染 Markdown（原始 HTML 一律转义，链接与图片仅 http/https，相对地址基于 README 地址解析），可重试或在浏览器打开；版本分区使用自绘版本选择器（与市场筛选共享，显示当前版本与最新/已安装徽章，展开后每个版本显示更新时间，支持方向键/Home/End/Enter/Esc，菜单靠近屏幕边缘时自动右对齐或向上翻转），并展示所选版本元信息与更新说明；检查分区展示权限区块（MCP 端点、stdio 命令、Hook 命令、Apps、Mini App 运行时）与「检查包」；安装分区提供「下载到预览目录」与「直接安装」（必须输入插件名确认）：当前选中版本已下载时显示「已下载到预览目录（vX）」徽标、主按钮改为「重新下载到预览目录」，并提供「打开预览目录」快捷按钮；下载成功后结果框同样提供「打开预览目录」。切换版本会按新版本重新判断。
- **离线与状态**：离线或源拉取失败时展示缓存与错误原因；安装/检查等操作结果通过右上角自动消失的 Toast 显示；视图状态（当前标签、搜索词、筛选、打开的详情）在页面隐藏时保存到 localStorage 并恢复。

「检查包」不安装任何内容：后端下载（上限 64 MiB、30 秒超时、仅 HTTP/HTTPS；仓库链接下载 codeload 归档并剥离外层目录/下钻子目录）、按索引校验 SHA-256（如提供）、解包到临时目录并校验插件清单，返回压缩包大小、文件数、SHA-256（仓库链接为归档 SHA-256）、清单信息、权限区块与警告列表。解包拒绝路径穿越、绝对路径、大小写重复路径（含文件/目录同名与文件充当目录祖先冲突）、Windows 保留名、符号链接、加密 ZIP、zip64 以及超限条目/大小；合法的显式目录条目与其下文件允许存在；包根必须含 `.minimax-plugin/plugin.json`，且至少声明一种能力（apps / mcpServers / skills / agents / hooks）或是 Mini App 包。

## 两种安装模式

### 预览目录下载（inbox，默认）

- 将校验通过的内容解压到 `<dataDir>/inbox/<name>-<version>/`（`inbox/` 是预览目录的内部路径名，API 安装模式值仍为 `"inbox"`）；
- 不写入 MCode 插件目录，不会立即生效；
- 返回解压位置（结果含 `inboxEntry`）与后续指引，适合先人工查看包内容或稍后处理；
- 详情接口返回该插件在预览目录中的已下载版本，重新打开详情或切换版本可识别，已下载版本显示徽标与「重新下载到预览目录」，并可直接「打开预览目录」；
- 设置页「数据与缓存」的预览目录行同样可「打开」与「清理」（清理需二次确认，会清空已下载内容并清除上述识别状态）。

### 直接安装（direct）

- 必须在输入框中完整输入插件名（后端校验 `confirm === name`）才能点击「直接安装」；
- 后端通过同卷 staging + 原子 rename 写入 `pluginsDir/<name>`；
- 目标目录已存在时拒绝安装（`already-installed`，返回已安装版本），不覆盖现有插件；
- 写入后由 MCode 插件目录 watcher 发现并加载；若界面未立即更新，可重新扫描「已安装」或刷新 / 重启 MCode。

`pluginsDir` 默认从宿主 `dataDir` 的 `<数据根>/v2/plugin-data/...` 推导为 `<数据根>/plugins`（宿主临时运行副本 `context.pluginRoot` 不能作为安装位置）；`MARKETPLACE_PLUGINS_DIR` 非空时优先覆盖，无法推导时回退 `path.dirname(context.pluginRoot)`（本地测试/临时目录）。

## 安装标识与已安装管理

市场完成的安装（预览目录/直接）与更新会在插件包根写入 `.minimax-plugin-marketplace.json`，记录 `schemaVersion: 1`、`installedBy: "minimax-plugin-marketplace"`、`name`、`version`、`installMode`、`installedAt`、`sha256` 与 `source`（`type`、`sourceId`、`sourceName`、`sourceUrl`、`entryName`、`version`）。

- 只有 `schemaVersion === 1`、`installedBy === "minimax-plugin-marketplace"` 且 `name` 与插件名一致的插件才视为 managed（插件市场安装）；否则一律视为「外部安装」，插件市场不会覆盖、更新或卸载它。
- managed 插件在「已安装」显示来源与安装时间，可「更新」（仅升级到源中最高版本，已是最新时按钮禁用；来源不可查时禁用并提示无法检查更新）与「卸载」（二次确认后旧目录移入 `<dataDir>/trash/<name>-<时间戳>/`，不直接删除，可手动恢复）。
- 外部安装插件仅显示「外部安装」徽章与说明，不提供更新/卸载，仅可「打开详情」。
- 更新失败会回滚并保持旧版本不变；不支持降级、版本回滚历史或依赖解析。接口字段与流程见 [api-and-security.md](./api-and-security.md)。

## 打开插件详情（reveal）

「打开详情」调用本机后端 `POST /api/reveal`，由系统打开 `<MCODE_APP_SCHEME 或 minimax-cn>://plugin/details?name=<name>`（Windows 用 `rundll32.exe url.dll,FileProtocolHandler`，macOS `open`、Linux `xdg-open`）；失败时返回原因。

## 查看日志

侧边栏主导航按「市场 / 已安装 / 源 / 日志」排列，「设置」入口固定在左下角（窄屏顶部紧凑导航中仍可横向滚动到达）；点击「日志」切换到日志页面（主内容页面，非弹窗）：可按级别（全部 / 信息 / 警告 / 错误）、类别下拉与搜索框筛选，点击「加载更多」按需翻页，点击「刷新」重新加载最近 200 条事件（最新在前，显示精确到秒的本地化时间、级别、类别、消息与展平后的元数据），点击「清空」先弹确认框，确认后清除全部记录并提示「已清空 N 条日志」（随后列表保留 1 条清空审计记录）。日志只保存事件摘要与错误码，不包含 GitHub Token、Authorization 头或设置请求体原文；可在日志页清空，也可在设置「数据与缓存」中打开或清理日志目录（清理同样会清空日志页记录并保留一条 `storage cleared` 审计条目）。

## 设置页面

点击侧栏左下角「设置」入口切换到设置页面（主内容页面，非弹窗；隐藏主标题栏，改为页面顶部导航栏），五个页签为「外观 / 网络 / 同步与更新 / 数据与缓存 / 关于」，默认「外观」，切换标签或语言时保留当前分区：外观中可设置前景色（文字颜色）、背景色、主题色（按钮/选中强调色）、语言，其余分区分别对应 GitHub 与网络、同步与更新、数据与缓存和关于；进入页面时并行加载设置/存储/关于数据。各分区字段与交互详见 [settings.md](./settings.md)。
- **发现更新**：插件市场自身有新版本时，侧栏「设置」与设置页「同步与更新」标签出现红点；点击设置会自动定位到「同步与更新」，点「立即更新」完成后按提示重启或重新加载 MCode。后台检查失败不会打扰你，可稍后手动「检查更新」。

## 错误提示

后端统一返回 `{ ok: false, error: { code, message } }`，前端按 `code` 映射为当前语言文案，未知 `code` 回退显示服务端 `message`。仓库相关错误码：

| 错误码 | 含义 |
| --- | --- |
| `invalid-repo-url` | GitHub 仓库链接非法（非 https、带凭据、非 github.com、路径格式错误、含 `..` 等）；也作为清单子项错误出现 |
| `repo-archive-invalid` | 仓库归档没有单一顶层包装目录 |
| `repo-subdir-invalid` | 仓库链接指向的子目录不存在或非法 |
| `repo-list-too-large` | 仓库清单文件超过 64 KiB |
| `repo-list-too-many` | 仓库清单非空行超过 500 |
| `repo-list-empty` | 仓库清单有内容但没有任何合法 GitHub 仓库链接（空文件/仅注释为合法空清单） |

其余错误码如 `source-parse-failed`、`source-unavailable`、`source-disabled`、`source-not-found`、`sha256-mismatch`、`missing-manifest`、`invalid-manifest`、`download-failed`、`not-managed`、`already-installed` 等见 [api-and-security.md](./api-and-security.md) 的错误码章节。

## 如何发布自己的源

1. 在 GitHub 创建公开仓库，把 `minimax-plugin-bazaar.json` 放在仓库根（推荐默认分支 `main`）。
2. 准备插件包：
   - **方式 A（ZIP）**：按规则打包普通 ZIP（store 或 deflate，不加密、不 zip64、无符号链接、无路径穿越或大小写重复/文件目录同名冲突；允许合法的显式目录条目），包根含 `.minimax-plugin/plugin.json` 并通过 plugin-v1 校验（必填字段、`name` 与安装目录同名、SemVer、category 枚举、icon 存在且为 png/jpeg/webp），至少声明一种能力或在 `package.json` 声明 `mcode.miniApp`；上传到 GitHub Release 或其他 HTTPS 直链，得到稳定 `download_url`。
   - **方式 B（GitHub 仓库链接）**：直接把插件目录放在仓库中（如 `plugins/example-plugin/`），`download_url` 填仓库根或带 `/tree/<ref>[/<subdir>]` 的链接；归档自动剥离顶层目录并按子目录定位插件根（需清单校验通过）；可另填 `sha256` 校验归档字节。
3. 填写元数据：`display_name`、`desc` 必填；`categories`、`icon_url`、`dark_icon_url`、`preview_urls`、`readme_url`、`bug_report_url`、`maintainer(_url)`、`distributor(_url)` 可选；`releases` 键为 SemVer，每版本填 `download_url`、`changelog`、`updated_at`、`size`，直链 ZIP 必填 64 位 `sha256`（Windows 可用 `Get-FileHash -Algorithm SHA256 <file>`，Linux/macOS 用 `sha256sum <file>`）；相对 URL 可按源地址解析。
4. 在 `plugins` 写入插件条目，新版本新增 release，旧版本保留，提交并推送。
5. 在插件市场「源」标签添加仓库根地址或 `minimax-plugin-bazaar.json` 直链，点击刷新即可浏览与检查。
6. 想用一份清单聚合多个插件仓库时，可另建 `.txt` 文件（每行一个 GitHub 仓库根地址，支持 `#` 注释），把它的直链作为订阅源添加。
7. 本地调试可在本机放 `minimax-plugin-bazaar.json` 与测试 ZIP，并设置 `MARKETPLACE_ALLOW_FILE=1` 添加 `file://` 源验证格式。

完整字段表与兼容规则见 [source-index-format.md](./source-index-format.md)。

## 安全提示

- **第三方插件等同于在本机执行代码**。插件市场不做人工审核，也没有代码签名或信任根，安装来源不明的插件可能带来数据泄露、文件被修改或命令被执行的风险。
- **自担风险**：添加源、检查包、安装与启用插件均由你自行决定；只使用你信任的源和发布者。
- **优先下载到预览目录**：先解压到预览目录人工检查，再决定是否直接安装；直接安装前先检查包，查看权限区块中的 MCP 端点、stdio 命令、Hook 命令、Apps 与运行时类型。
- **SHA-256 作用有限**：只保证下载内容与源索引声明一致，不能证明作者身份；源索引被篡改时校验值也会改变；仓库链接未填 `sha256` 时不做摘要比对，只记录实际归档摘要。
- **Mini App 自身权限最小化**：插件市场不声明 agent、session、tool、device、host、connector 等权限，页面只调用本机后端 `/api` 接口；但它安装的插件可能拥有你授予它们的权限。

## 网络、同步与自我更新（摘要）

- **GitHub 与网络**：加速源每行一个地址（最多 16 个；默认预填 `https://gh-proxy.com/` 第三方中转，可清空保存禁用）；请求 GitHub 主机时按顺序尝试各加速源（代理不带 Token），全部失败后回退直连（直连可带 Token）；非 GitHub 主机既不走加速源也不带 Token。失焦或 Ctrl/Cmd+Enter 保存（普通 Enter 换行）。GitHub Token 仅保存在后端且不回显，输入框始终为空，已配置时可「清除 Token」。
- **同步与更新**：自动同步间隔默认每 15 分钟（旧配置中的默认关闭会迁移为 15，可选关闭 / 15 分钟 / 30 分钟 / 1 小时 / 6 小时 / 24 小时），可查看上次同步时间与结果摘要或「立即同步」（同一时间只允许一个同步）。同步刷新所有启用的源与订阅清单（远端增删仓库会同步到子源与目录缓存）；开启「自动更新已安装插件」时，managed 插件更新到源中最高版本（旧目录移入 `trash/`），外部安装插件不会被更新。**同步不执行自我更新。**
- **自我更新**：开启「自动自我更新」后，开启时立即检查一次，之后后台定时检查（每 15 分钟，页面可见时）或手动检查，检测到新版本时自动应用（成功提示已更新，失败保留提示与「立即更新」重试）；也可「检查更新」查看当前/最新版本，更新地址固定为官方仓库（设置页只读展示并可点击打开，无需也不能填写），有可用更新时「立即更新」。检查读取官方仓库最新 GitHub Release，选择插件 ZIP 资产并用同名 `.sha256`（或 `SHA256SUMS.txt`/资产摘要）校验，版本以 ZIP 内 `.minimax-plugin/plugin.json` 为准；更新前校验压缩包、SHA-256 与清单并原子替换安装目录 `pluginsDir/<PACKAGE_ID>`（宿主临时运行副本不动），旧版本移入 `<dataDir>/trash/marketplace-self-<时间戳>`，失败自动回滚并清理临时文件；成功后需重启或重新加载 MCode 生效。
- **自动删除安装包**：开启后，安装、更新或自我更新成功会清空 `<dataDir>/downloads/`。

细分说明见 [settings.md](./settings.md)。

## 数据、缓存与关于

- 设置页「数据与缓存」列出数据目录、安装包下载、缓存、日志、预览目录、临时文件、回收站与插件目录的路径和大小，可「打开」任意目录（调用系统文件管理器，Windows 为资源管理器）；「清理」对缓存、安装包下载、回收站、临时文件、预览目录与日志开放（需二次确认），完成后刷新大小；清理日志会清空日志页记录并保留一条 `storage cleared` 审计条目；数据目录与插件目录不会被清理。
- 「关于」显示插件名称、版本、说明与源仓库地址，「打开源仓库」可在浏览器打开项目仓库。

## 本地数据与目录

后端数据保存在 Host 注入的 `dataDir` 下：`settings.json`（服务端设置与 Token，仅服务端读取）、`sync-state.json`（上次同步时间与结果）、`sources.json`（源列表，含订阅清单 `children` 状态）、`cache/`（顶层源 `<id>.json`、子源 `c_<hash>.json`）、`downloads/`（`<sha256>.zip` 或 `repo-<hash>.zip`）、`inbox/`（预览目录，`<name>-<version>/`）、`tmp/`、`trash/`（`<name>-<时间戳>/` 或 `marketplace-self-<时间戳>/`，可手动恢复或清理）、`logs/`（事件日志目录：活动 `logs.jsonl` + 归档 `logs-NNNNNN.jsonl`，单文件 1MB 轮转、目录总大小 5MB 上限，可在日志页清空，也可在设置中清理）。语义详见 [api-and-security.md](./api-and-security.md)。

## 已知限制

- **不能注册进官方市场**：插件市场是独立的第三方源聚合与本地安装工具，不提交到 MCode 官方市场，也不修改官方市场索引。
- **直接安装依赖目录 watcher**：写入后需 MCode 插件目录 watcher 感知；未生效需手动刷新或重启；已存在的同名插件目录不会被覆盖，市场插件请在「已安装」中更新。
- **更新/卸载仅限市场安装插件**：仅带合法标识的插件可更新或卸载；更新只到源中最高版本，不降级、不回滚历史、不解析依赖；sourceId 失效时按 sourceUrl 回退匹配，源被停用/冲突禁用时仍拒绝更新；旧目录保留在 `<dataDir>/trash/`，需手动清理。
- **仓库链接范围有限**：仅支持 `https://github.com` / `https://www.github.com` 的仓库根与 `/tree/<ref>[/<subdir>]`（不支持 `/blob/`、分支名中的斜杠、其他 Git 托管）；归档固定从 `codeload.github.com` 下载且必须包含单一顶层目录；不支持私有仓库（无凭据传递）。
- **仓库清单范围有限**：仅接受 GitHub 仓库根链接（不支持其他域名、子目录或 tree 链接）；64 KiB、500 行上限；空文件/仅注释为合法空清单，子仓库失败仅影响该子项。内置订阅源不可删除；本地清单随包发布，远程部分来自官方仓库同名文件（优先 `main` 分支顶层；远程不可用时仅本地）。
- **旧 camelCase 索引仅兼容**：新源应使用新格式，旧格式仍可解析但新字段（`preview_urls`、`readme_url` 等）在旧格式中不识别。
- **仅支持 ZIP**：只支持普通 ZIP（store / deflate），不支持加密、zip64、符号链接或不支持的数据描述符；单个压缩包（含仓库归档）下载上限 64 MiB、解压总量上限 64 MiB。
- **没有代码签名与信任机制**：没有作者签名、评分、评论或官方审核。
- **仅 HTTP/HTTPS 下载**：包下载与仓库归档只允许 HTTP/HTTPS；`file://` 源仅在测试环境设置 `MARKETPLACE_ALLOW_FILE=1` 时可用。
- **仅访问公网 http(s) 目标**：源索引、仓库清单、README 与安装包下载会拒绝私网/环回地址并手动逐跳处理重定向（SSRF 防护）；本地调试请使用 `file://` 测试源。
- **离线能力有限**：离线或源拉取失败时只能展示上次缓存与错误原因；启用自动同步后由后端按设置间隔刷新源，未启用时只在打开、切换或手动刷新时请求本地后端。
- **依赖本地后端与外网**：需要 Host 注入的本地 Node 服务提供 `/api`；索引与安装包依赖外网地址。
- **宿主插件列表显示名不随语言变化**：`.minimax-plugin/plugin.json` 的 `displayName` 为单一字符串「插件市场」，页面内语言切换不影响插件列表。
