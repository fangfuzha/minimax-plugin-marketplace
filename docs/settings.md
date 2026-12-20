# 设置页：网络、同步、数据与关于

v1.14 起设置在原有「前景色 / 背景色 / 主题色 / 语言」（v1.23 拆分前景色与主题色）之外新增四个分区；v1.19 起设置改为侧边栏「设置」入口对应的主内容页面（非弹窗）；v1.22 起设置入口固定在侧栏左下角，主标题栏隐藏并改为设置页顶部导航栏切换「外观 / 网络 / 同步与更新 / 数据与缓存 / 关于」五个分区（默认外观，当前分区保存在 `ui.settingsSection`，语言切换/重渲染与再次进入均保留当前分区；各分区面板始终在 DOM 中，非激活面板加 `hidden`）。本文档说明这些分区的数据来源、交互与持久化；视觉与 i18n 总则见 [ui-and-settings.md](./ui-and-settings.md)，接口与安全边界见 [api-and-security.md](./api-and-security.md)。

## 数据加载与渲染

- 切换到「设置」标签页（`switchTab('settings')` → `enterSettings()`）时并行请求 `GET /api/settings`（含 `sync` 状态）、`GET /api/storage` 与 `GET /api/about`，各区域独立维护加载中、错误与数据状态；先渲染骨架/占位，失败区域显示本地化错误与「重试」按钮，不阻塞其他分区；离开再进入会刷新并保留已有数据。
- 所有修改通过 `POST /api/settings` 部分更新；成功后以响应中的 `settings` 与 `sync` 更新本地状态并重渲染，保留当前焦点、滚动位置与输入错误状态。
- 错误统一以 `{ code, message }` 存入状态，按 `errors.<code>` 本地化，未知 code 回退服务端 `message`；表单输入失焦或回车提交（多行加速源文本域失焦或 Ctrl/Cmd+Enter 提交，普通 Enter 换行），成功清除错误，失败内联显示并保留用户输入（Token 输入框除外，始终清空）。
- 设置页重渲染（包括切换语言）保留当前标签（设置页保持激活）、当前分区（`ui.settingsSection`）与焦点，所有新控件带 `data-focus-key`；新分区不新增说明性 hint 段落。

## GitHub 与网络

- **GitHub 加速源（v1.24 多加速源）**：`textarea#settings-github-proxies`（`.settings-textarea`，3 行、可纵向缩放），每行一个 URL，初始值为 `settings.githubProxyUrls` 数组按行拼接；输入时以原始文本保存在 `ui.settingsDrafts.githubProxyUrls`，失焦或 Ctrl/Cmd+Enter 提交 `{ githubProxyUrls }`（按行拆分、trim、去空行、保序去重；全部清空保存 `[]`）。placeholder 由 `SCHEME_PREFIX`（`state.js`）动态拼接协议前缀（「每行一个加速源地址，例如 {scheme}gh-proxy.com/」），client 源码不写死 `http(s)://` 字面量。最多 16 个，每项沿用 http/https、无凭据、无查询/锚点、≤2048、尾部 `/` 规范化；错误码 `invalid-github-proxy` 内联显示并保留草稿。请求时按配置顺序依次尝试各加速源（代理请求绝不带 Token），全部失败后回退直连（直连可带 Token）。
- **默认加速源与迁移**：默认值为 `https://gh-proxy.com/`（第三方中转，原始 GitHub URL 会经过该服务）。新安装、历史设置未自定义或旧值为空数组/空串/缺失/全部非法时自动生效；历史非空合法自定义值（含旧单值 `githubProxyUrl`）保留并视为已自定义；用户一旦通过 API 显式保存过加速源（包括清空保存 `[]`），之后始终尊重用户配置，清空即禁用代理（仅直连）。内部标记 `githubProxyUrlsCustomized` 只存于 `settings.json` 与服务端，不通过 `/api/settings` 返回。
- **GitHub Token**：`type="password"`，输入框值始终为空且永不回显；状态徽章显示「已配置 / 未配置」。未配置时 placeholder 为「输入 GitHub Token」，已配置时为「留空保持不变」；仅当输入非空时失焦/回车提交 `{ githubToken }`，成功后清空输入并显示「Token 已保存」。
- **清除 Token**：仅当 `githubTokenConfigured === true` 时按钮可用，点击提交 `{ githubTokenClear: true }` 并显示「Token 已清除」；失败显示 `invalid-github-token` 等本地化错误。Token 不写入 DOM 输入值、不存入前端状态、不打印日志；后端不回显 Token，不将 Token 发给非 GitHub 主机或加速源（见 [api-and-security.md](./api-and-security.md)）。
- 返回后端的规范化值（如加速源补全尾部 `/`、去重）会更新文本域并按行显示。

## 同步与更新

- **自动同步间隔**：统一自绘下拉选择器（`.picker-trigger` + `role="listbox"` 菜单，`data-setting-picker="syncInterval"`）选项为关闭（0）、每 15 分钟（15）、每 30 分钟（30）、每 1 小时（60）、每 6 小时（360）、每 24 小时（1440）；后端若存有其他整数，动态追加「每 N 分钟」选项。选择选项即调用 `setSyncInterval` 提交 `{ autoSyncIntervalMinutes }`，错误码 `invalid-sync-interval` 内联显示。默认为每 15 分钟；旧设置文件中无内部标记的 0/缺失/非法值迁移为 15，显式保存的 0 表示关闭。后端据此重排定时器，触发自动同步（刷新源、按 `autoUpdateInstalled` 更新已安装插件；不再执行自我更新）。
- **上次同步状态**：显示 `sync.lastSyncAt` 的本地化时间与 `lastResult` 摘要（刷新源数、更新插件数、错误数）；无记录显示「尚未同步」；同步进行中显示「同步进行中…」。
- **立即同步**：`POST /api/sync`；请求中禁用按钮并显示「同步中…」。成功后更新 `sync` 状态、在分区内以 `role="status"` 报告摘要（刷新源数/更新插件数/错误数及首条错误），并刷新已安装、市场、源列表与存储/关于信息；`409 sync-busy` 显示「同步正在进行中」。
- **自动更新已安装插件**：`role="switch"` 开关绑定 `autoUpdateInstalled`，`change` 即提交并禁用至响应返回；失败回滚显示并内联报错。仅更新带合法标识的 managed 插件。
- **自动自我更新**：`role="switch"` 开关绑定 `selfUpdateEnabled`，提交即保存；开启后立即检查一次，之后每次后台/手动检查更新在检测到新版本时自动应用。成功显示「已更新到 vX，需重启或重新加载后生效」并刷新关于/同步信息，失败保留更新可用提示与「立即更新」重试。同步流程不再执行自我更新。
- **自我更新源地址**：固定为官方仓库，只读展示为链接按钮 `.settings-fixed-url`（`data-action="open-self-update-url"`，`settings.sync.selfUpdateUrlLabel` 为标签、`settings.sync.selfUpdateUrlOpen` 为 title），点击 `POST /api/open-repo` 在浏览器打开；请求中按钮禁用并显示「正在打开…」，成功/失败以 `role="status"` 行内提示（`selfUpdateUrlOpened`/`selfUpdateUrlOpenFailed`）。无输入框、无草稿与占位符，地址不可编辑。
- **检查更新**：`POST /api/self-update/check`，请求中按钮禁用；显示当前版本号、最新版本号与状态（已是最新 / 有可用更新 / 检查失败并显示本地化来源错误，未知 code 回退服务端 message）。
- **更新红点（v1.27）**：后台静默检查（`refreshMarketUpdateStatus`）成功且 `updateAvailable === true` 时，侧栏设置入口与设置页「同步与更新」标签显示红点；除首屏/聚焦/可见恢复/网络恢复外，每 15 分钟（页面可见时）也会检查一次。从其他页进入设置会自动定位到本分区。「检查更新」会同步该状态；「立即更新」成功（`updated` 或 `upToDate`）后清除红点，失败保留。开启自动自我更新时，检查检测到新版本会自动应用并清除红点（失败保留红点与重试）。检查失败不显示错误、不影响启动。仅后台状态时（`ui.selfUpdateCheck` 为空）本分区仍显示可用更新文案与「立即更新」按钮。
- **立即更新**：仅当 `updateAvailable === true` 且尚未成功更新时显示；`POST /api/self-update/apply`，请求中禁用。成功替换后显示「已更新到 vX，需重启或重新加载后生效」，并刷新关于/同步信息；已是最新显示对应状态；失败显示本地化原因且保留重试入口。后端在 staging 校验后原子替换安装目录 `pluginsDir/<PACKAGE_ID>`（运行副本不动），失败回滚并清理临时目录。

## 数据与缓存

- **自动删除安装包**：`role="switch"` 开关绑定 `autoCleanDownloads`，提交即保存；安装/更新/自我更新成功后自动清空 `downloads/`。
- **目录列表**：来自 `GET /api/storage` 的 `dirs[]`，顺序为 `data`（数据目录）、`downloads`（安装包下载）、`cache`（缓存）、`logs`（日志）、`inbox`（预览目录）、`tmp`（临时文件）、`trash`（回收站）、`plugins`（插件目录）。每行展示标签、完整路径（单行省略，`title` 为完整路径）与格式化大小（KB/MB；目录不存在或未知显示 `—`）；分区顶部显示 `totalSizeBytes` 总计与「刷新」按钮。
- **打开目录**：所有 key 均可点击「打开」，`POST /api/storage/open { target }`（预览目录行另可带 `entry` 打开具体的已下载条目目录；`entry` 必须是预览目录内已存在的普通目录，否则 400 `invalid-storage-target`）；成功/失败都在分区内以 `role="status"` 提示（失败带原因）。后端使用 `directoryOpener`：仅宿主显式提供 `context.openDirectory` 时调用它，否则调用本地 `openDirectory`（Windows 使用 `explorer.exe` + `windowsHide:false`，macOS `open`，Linux `xdg-open`），绝不把目录路径交给宿主 URL 外部打开函数 `context.openExternal`。每行操作区 `.storage-row-actions` 为固定两列网格（`repeat(2, 84px)`，按钮 `width:100%`），使仅有「打开」按钮的行与含「清理」按钮的行在同一列垂直对齐。
- **清理目录**：`cache`、`downloads`、`trash`、`tmp`、预览目录（`inbox`）与日志（`logs`）提供「清理」按钮，复用现有 Alert 确认框二次确认（标题/说明/取消/确认清理，Esc 取消并还原焦点；预览目录的确认文案使用「预览目录」，日志使用「日志」）。确认后 `POST /api/storage/clear { target }`，期间按钮禁用，完成后重新请求 `GET /api/storage` 刷新大小并报告删除文件数与释放空间；清理预览目录会保留空目录并清除详情中的已下载识别状态；清理日志会同步清空日志页记录（内存与活动/归档文件）并保留一条 `storage cleared` 审计条目，行标签由 `settings.storage.target.logs` 提供。
- 目录数据加载失败显示错误占位与重试，不阻塞自动删除安装包开关及其他分区。

## 关于

- 从 `GET /api/about` 渲染显示名、版本号（复用 `common.version`）、本地化插件说明文字与源仓库地址文本；`repoUrl` 只从接口读取，client 源码不写死 `http(s)://` 地址。
- 「打开源仓库」按钮调用 `POST /api/open-repo`（后端固定打开插件源仓库，不接受前端传入 URL），成功或失败（含原因）在分区内以 `role="status"` 提示。

## 服务端持久化与键值

- 新设置保存在数据目录的 `<dataDir>/settings.json`（`schemaVersion: 1`）：`githubProxyUrls`（数组，保序去重；新安装或未自定义时默认 `['https://gh-proxy.com/']`，历史非空自定义保留，显式保存含 `[]`）、内部 `githubProxyUrlsCustomized`（是否由用户显式保存过，仅存于 settings.json 与 store.get()，不经 API 返回）、`githubToken`（仅服务端保存，GET /api/settings 只返回 `githubTokenConfigured`）、`autoCleanDownloads`、`autoSyncIntervalMinutes`（默认 15）、内部 `autoSyncIntervalCustomized`（是否显式保存过间隔，含显式 0；仅存于 settings.json 与 store.get()，不经 API 返回）、`autoUpdateInstalled`、`selfUpdateEnabled`、`selfUpdateUrl`（只读固定为官方仓库地址，旧自定义/非法值加载时归一，POST 修改被忽略）。损坏或非法字段加载时回退默认值；旧文件中无内部标记的 0/缺失/非法间隔迁移为 15，旧正整数保留并视为已自定义；旧文件中的单值 `githubProxyUrl` 读取时迁移为 `[url]`（非法值静默忽略）；无内部标记且候选值为空数组/空串/缺失/全部非法时改用默认加速源，非空合法值视为已自定义。下次保存写回数组字段与内部标记。
- 同步状态保存在 `<dataDir>/sync-state.json`（`lastSyncAt`、`lastResult`），由 `GET /api/settings` 的 `sync` 返回。
- 新增设置不占用 localStorage；浏览器 localStorage 仍只保存界面偏好（`view/cache/lang/foreground/foreground-color/appearance/background/accent`，见 [ui-and-settings.md](./ui-and-settings.md)）。

## 无障碍与窄屏

- 表单控件均有关联 `<label for>` 或 `aria-labelledby`；开关使用原生按钮 `role="switch"` + `aria-checked`，支持 Enter/Space；错误用 `role="alert"`，结果/状态用 `role="status"`，不单独依赖颜色表达。
- 设置页渲染在 `#panel-settings`（占满 `.content` 可用宽度，随页面纵向滚动；宽屏 ≥1024px 时设置导航条贴合内容、外观分区四组两列网格）；顶部导航 `#settings-nav` 为 `role="tablist"`，标签支持点击与方向键/Home/End 切换并还焦，窄屏可横向滚动不溢出；≤480px 行内控件折行、存储行纵向排布且操作区保持两列右对齐、路径省略，无横向溢出。
- 新文案键集中在 `js/i18n/zh.js` / `en.js`（`settings.navLabel`、`settings.tabAppearance`、`settings.tabNetwork`、`settings.tabSync`、`settings.tabStorage`、`settings.tabAbout`、`settings.network.*`、`settings.sync.*`、`settings.storage.*`、`settings.about.*` 及对应 `errors.*`），两套字典键集合一致。
