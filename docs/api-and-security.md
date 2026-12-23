# 后端 API 与安全边界

面向实现者与维护者的接口、存储与校验规格。源格式见 [source-index-format.md](./source-index-format.md)，用户说明见 [usage.md](./usage.md)，设置页交互见 [settings.md](./settings.md)。

## 入口、路径与数据目录

- 入口 `minimax-plugin-marketplace/miniapp/node/server.mjs` 导出 `start(context)`：用 `node:http` 监听 `context.listen.port`，从 `context.pluginRoot`（宿主临时运行副本）提供 client 静态文件，数据存 `context.dataDir`，`context.signal` 触发时 `dispose()`。只用 Node 内置模块，无第三方依赖、无鉴权，安全依赖本机请求信任校验。
- `pluginsDir`（`lib/plugins-dir.mjs` 的 `resolvePluginsDir`）：`MARKETPLACE_PLUGINS_DIR` 非空时优先；否则从 `context.dataDir` 的 `<数据根>/v2/plugin-data/...` 推导 `<数据根>/plugins`（`v2` 紧跟 `plugin-data`，段名大小写不敏感）；无法推导时回退 `path.dirname(context.pluginRoot)`。`context.pluginRoot` 是临时运行副本，不能作为安装位置。
- 数据目录（均在 `context.dataDir` 下）：`settings.json`（服务端设置，`schemaVersion: 1`，字段见 [settings.md](./settings.md)）；`sync-state.json`（`lastSyncAt`、`lastResult`）；`sources.json`（源列表与清单子项状态，被已启用订阅源子仓库覆盖的独立源也保留作回退）；`cache/`（顶层源 `<id>.json`、子源 `c_<hash>.json`）；`downloads/`（`<sha256>.zip` 或 `repo-<hash>.zip`）；`inbox/`（预览目录，内部路径名仍为 `inbox`，详情接口的已下载识别基于此）；`tmp/`；`trash/`；`logs/`（事件日志目录，见下文）；`builtin-repo-list.remote.txt`（内置订阅源远程清单的 last-known-good 缓存，位于 dataDir 根，不参与存储清理）。
- 静态服务：`GET /marketplace` → `client/index.html`；`GET /marketplace/*` → client 目录文件与 content-type，防路径穿越。
- 统一错误：`{ ok: false, error: { code, message } }`，HTTP 状态 400/403/404/409/502/503，未预期异常统一 500（`internal-error`，message「服务器内部错误」）；403 为请求信任校验失败，503 为服务已停止。`MarketplaceError` 与 `errorPayload` 在 `lib/errors.mjs`。
- 请求信任校验（所有请求，含静态资源）：`assertTrustedRequest` 要求 Host 为环回地址（`127.0.0.1`/`localhost`/`[::1]`）；带 Origin 时必须为 http/https 且 host+port 与 Host 一致（`null` 或非法 Origin 拒绝）；POST/PUT/PATCH/DELETE 必须携带 `x-requested-with: minimax-plugin-marketplace`（前端 `apiFetch` 统一携带）。违规返回 403 `forbidden-request`。非空请求体必须为 `application/json`（允许 `; charset=...`），否则 400 `invalid-request`；非法 JSON 为 400 `invalid-json`，超限为 400 `payload-too-large`。

## HTTP API

- `GET /api/health` → `{ ok, version, pluginsDir, dataDir }`。
- `GET /api/sources` → 源列表：`id`、`url`、`kind: "index"|"list"`、`builtin`、`enabled`、`lastFetchedAt`、`error`、`errorCode`、`entryCount`、`conflictDisabled`；清单源另含 `name`、`childCount`、`children`（子项含自身 `enabled`、`conflictDisabled`）；响应另含 `conflicts` 数组。启动时注入内置订阅源 `builtin-repo-list`（`kind: "list"`、`builtin: true`、`url`/`name` 为 `minimax-plugin-repo-list.txt`，位于列表首位）。已启用订阅源子仓库覆盖的同 URL 独立索引源不在此返回（配置仍留在 `sources.json`，订阅源停用/移除后恢复）；`children` 为嵌套结构，前端把子仓库扁平展示在「插件仓库源」分组。
- 内置订阅源刷新：合并安装目录自带清单与官方仓库 `https://github.com/fangfuzha/minimax-plugin-marketplace` 根目录同名清单；raw 候选 `main`→`HEAD`→`master`，404 继续下一分支、其它失败停止；本地条目优先，按 `repoUrl` 小写去重；超过 500 条降级仅本地；远程失败/非法/超限静默且不写源错误，成功后缓存供失败时回退；空清单合法。
- `conflicts` 每项含 `id`（`<sourceAId>::<sourceBId>`）、`sourceA`/`sourceB`（`id`、`name`、`url`、`kind: "source"|"child"`、`enabled`、`conflictDisabled`、`parentSourceId`、`parentSourceName`、`parentBuiltin`、`author`、`homepage`）、`nameOverlap`/`versionOverlap`（0–100 整数）、`sharedNameCount`/`sharedVersionCount`、`fullDuplicate`、`active`（双方当前均启用）、`autoDisabledSourceId`（完全重合时被自动禁用的一方；已解决对 `active: false`）。列表同时包含仍启用的部分重合对与已自动禁用的完全重合对；指标定义见 [source-index-format.md](./source-index-format.md)。
- `POST /api/sources` `{ url }` → 添加并立即拉取；重复 URL 返回已有源并重新抓取刷新；若 URL 为已被已启用订阅源子仓库覆盖的 GitHub 仓库根，先刷新父订阅源并持久化，再返回刷新后的子源（`isChild: true`、含 `parentSourceId`、`lastFetchedAt`/`error` 为刷新后值），不新建顶层源；嗅探源首次抓取后确定 kind。新源与已启用可见源完全重合（插件名集合与各插件最新版本集合精确相等，与 URL 无关）时仍加入列表末尾并返回，但自动禁用（`enabled: false`、`conflictDisabled: true`），顺序靠前的已有源保持启用；`conflicts` 含该对（`fullDuplicate: true`、`autoDisabledSourceId` 为新源 id、`active: false`）。
- `DELETE /api/sources/:id` → 仅顶层源；清单源同时删除子项与子源缓存；子源 id 返回 404；内置源返回 400 `builtin-source-readonly`（可刷新/启停，不可删除）。
- `POST /api/sources/:id/refresh` → 重新拉取（清单源刷新清单与全部子仓库，子项 id 稳定；子源 id 刷新所属顶层源并返回该子源）。
- `POST /api/sources/refresh` → 依次刷新所有启用顶层源（禁用源跳过；仓库清单源重新拉取 `.txt` 并对账子源；单源失败不影响其他源）；返回 `{ ok: true, refreshed, failed, errors: [{ sourceId, name, code, message }], sources, conflicts }`；记录 `source` 类别 `sources refreshed all` 日志（`refreshed`、`failed`）。
- `POST /api/sources/:id/enable` `{ enabled: boolean }` → 启用/停用；`id` 可为顶层源或订阅子仓库（child id 只切换自身 `enabled`，不影响父订阅源）。有效启用状态 = 父订阅源启用 && child 启用：禁用时子项不参与 catalog，inspect/install 解析到禁用来源返回 `source-disabled`。启用一个与现有源完全重合的源时保留被启用者并自动禁用对方（对方 `conflictDisabled: true`），结果持久化到 `sources.json`。
- `GET /api/catalog?q=&category=&source=` → 聚合条目（每源最新版本；不带 `source` 时展开启用订阅源的启用子仓库条目，跳过禁用的子仓库），字段：`sourceId`、`sourceName`、`parentSourceId`、`parentSourceName`（非订阅子项为 `null`）、`name`、`displayName`、`description`、`categories`、`iconUrl`、`darkIconUrl`、`latestVersion`、`versions`、`installedVersion`。`source` 只接受独立索引源 id 或订阅子仓库 id：订阅清单源自身的 id 返回 200 且 `items: []`（不展开子项），未知 id 同样为空。
- 插件/包相关接口的 `sourceId` 仅接受独立索引源 id 或订阅子仓库 id；订阅清单源返回 404 `source-not-found`。
- `GET /api/plugin/:sourceId/:name` → 完整条目 + releases + 源信息（`source` 含 `id/url/name/author/homepage/description/enabled/kind/parentSourceId/parentSourceName`）；另含 `inbox`（`{ versions: string[], entries: [{ version, entry }] }`，由 `lib/inbox.mjs` 的 `inboxForPlugin` 扫描 `<dataDir>/inbox/` 直接子目录：仅含合法标识（`schemaVersion: 1`、`installedBy: "minimax-plugin-marketplace"`、`name`、非空 `version`、`installMode: "inbox"`）的普通目录计入，忽略符号链接、无标识/损坏/外来标识与 direct 安装；`versions` 为 SemVer 降序去重；缺失预览目录返回空数组；`/api/catalog` 不含该字段）、`previewUrls`、`readmeUrl`、`bugReportUrl`、`maintainerUrl`、`distributor`、`distributorUrl`、`homepage`、`repoUrl` 等元数据（缺失为 `[]`/`null`）。
- `GET /api/plugin/:sourceId/:name/readme` → `{ ok: true, url, content, fetchedAt }`：后端拉取 `readme_url` 指向的 README（已去 BOM），供详情抽屉 README 分区渲染。先按源/插件解析（另有 `source-unavailable`、`plugin-not-found`），无 `readmeUrl` 返回 404 `readme-not-found`。仅允许无凭据的 http/https；`file:` 仅在测试环境（`MARKETPLACE_ALLOW_FILE=1`）且源地址本身为 `file:` 时允许，否则 502 `readme-fetch-failed`（远端索引不能借 file:// 读取本机文件），其他协议同样拒绝。抓取复用 `fetchText`：20s 超时、512 KiB 上限（超限仍为 `readme-fetch-failed`），GitHub raw 自动绕过缓存，沿用加速源/Token 策略（代理不带 Token，直连可带 Token）；任何失败统一为 502 `readme-fetch-failed`。成功不记日志（高频读取），失败记 warn `catalog`/`readme fetch failed`（含 sourceId、name、错误码与脱敏 `reason`）；不记录 README 全文、Token 或带查询串的 URL。
- `GET /api/installed` → 扫描 `pluginsDir`：`name`、`version`、`displayName`、`path`、`disabled`（`node:sqlite` 可用时只读查询，失败为 `null`），另含：
  - `managed: boolean`（存在合法标识）、`marker: { schemaVersion, installedBy, name, version, installMode, installedAt, sha256, source } | null`；
  - `latestVersion: string | null`（managed 且按 `marker.source.sourceId` + `entryName` 在生效源缓存找到条目时的最高版本，否则 `null`；`sourceId` 不存在时按 `marker.source.sourceUrl` 的仓库身份回退；源被停用、冲突禁用或父订阅停用时为 `null`，不给更新提示；`sourceId` 指向订阅清单源时仅按 `sourceUrl` 回退，解析不到不读旧缓存）；
  - `updateAvailable: boolean | null`（能找到 `latestVersion` 时为 `latestVersion > version`，否则 `null`）；
  - `iconUrl`/`darkIconUrl: string | null`（插件清单 `icon`/`darkIcon` 合法且文件存在时分别为 `/api/installed/icon?name=<name>&variant=light|dark&v=<version>`；`darkIcon` 缺失或与 `icon` 同路径时 `darkIconUrl` 为 `null`，客户端复用亮色图标）。
- `GET /api/installed/icon?name=<插件名>&variant=light|dark` → 图标原始字节（`content-type` 按扩展名 png/jpeg/webp，`cache-control: private, max-age=3600`、`x-content-type-options: nosniff`）。在 `pluginsDir` 的非隐藏目录中按清单 `name` 匹配第一个插件；`variant` 省略或为 `light` 用 `icon`，`dark` 优先 `darkIcon`、无效时回退 `icon`。安全限制：图标必须是字符串，去除首尾空白与前导 `./` 后经 `checkPackagePath`（拒绝 `..`、绝对路径、反斜杠、NUL 等），扩展名仅 PNG/JPEG/WebP，`realpath` 必须位于插件目录内（防符号链接逃逸），必须是 1 字节–5 MiB 的普通文件；每次请求重新校验。缺失/非法/读取失败一律 404 `not-found`；缺 `name` 或 `variant` 非 light/dark 为 400 `invalid-request`，`name` 不匹配插件命名规则为 400 `invalid-name`。
- `POST /api/uninstall` `{ name }`：仅 managed 允许；把 `<pluginsDir>/<name>` rename 到 `<dataDir>/trash/<name>-<时间戳>`（可恢复，不直接删除）；返回 `{ ok: true, name, trashedTo }`；非 managed 返回 409 `not-managed`。
- `POST /api/update` `{ name }`：仅 managed 允许（否则 409 `not-managed`）。按生效来源取最高版本（被订阅子仓库覆盖的独立源映射到子源；marker `sourceId` 不存在或指向订阅清单源时按 `marker.source.sourceUrl` 回退，禁用命中返回 400 `source-disabled`；都匹配不到按源/条目缺失处理）；不高于已装版本返回 `{ ok: true, name, upToDate: true, version }`；源或条目缺失返回 409 `source-unavailable`。需要更新时：下载校验到临时目录 → 在 `<pluginsDir>/.marketplace-staging-<随机>` 解包并写新标识（`installMode: "direct"`、新版本、新 `installedAt`/`sha256`/`source.version`）→ 旧目录 rename 到 trash → staging rename 为目标目录；任一步失败回滚旧目录并清理 staging。返回 `{ ok: true, name, updated: true, fromVersion, toVersion, marker }`。
- `POST /api/package/inspect` `{ sourceId, name, version }` → 下载 + 校验 + 解包到临时目录（支持直链 ZIP 与 GitHub 仓库链接版本），不安装；返回 `{ ok, archiveSha256, size, fileCount, manifest, permissions: { mcp: [{name,type,url|command}], hooks: [command], apps: [provider], skills: n, agents: n, miniApp: boolean }, warnings: [] }`；仓库链接的 `archiveSha256` 为归档 SHA-256。
- `POST /api/install` `{ sourceId, name, version, mode: "inbox"|"direct", confirm? }`：
  - inbox（默认，即「下载到预览目录」，API mode 值仍为 `"inbox"` 以兼容）：解包到 `<dataDir>/inbox/<name>-<version>/`，结果含 `inboxEntry`（条目目录名；direct 无此字段）与 `instructions`（已下载路径与后续指引）。
  - direct：必须 `confirm === name`；同卷 staging + 原子 rename 写入 `pluginsDir/<name>`；目标已存在则 409 `already-installed`（返回已装版本）。
  - 响应追加 `marker`；仓库链接版本的标识 `sha256` 为归档 SHA-256。
- `POST /api/reveal` `{ name }` → 打开 `<MCODE_APP_SCHEME 或 minimax-cn>://plugin/details?name=<name>`（Windows 用 `rundll32.exe url.dll,FileProtocolHandler <url>`，URL 作为单个参数、不经 cmd，避免命令注入；darwin `open`、linux `xdg-open`）；失败返回 `{ ok: false, reason }`。

## 设置、同步、自我更新、存储与关于 API

- `GET /api/settings` → `{ ok, settings, sync }`：`settings` 含 `githubProxyUrls`（按配置顺序、已去重与尾部 `/` 规范化；未自定义时默认 `https://gh-proxy.com/`）、`githubTokenConfigured`（仅布尔值，**不返回 Token 明文**）、`autoCleanDownloads`、`autoSyncIntervalMinutes`（默认 15）、`autoUpdateInstalled`、`selfUpdateEnabled`、`selfUpdateUrl`；`sync` 为 `{ lastSyncAt, lastResult, running }`；内部自定义标记不返回。
- `POST /api/settings`（部分更新，字段同上另含 `githubProxyUrl?`、`githubTokenClear?`）→ 同 GET 形状并重排自动同步定时器；`selfUpdateUrl` 传入即忽略（固定官方仓库）。`githubProxyUrls` 必须为字符串数组、最多 16 项，按顺序去重（空条目忽略，尾部补 `/`），每项仅允许无凭据、无查询/锚点的 http/https 且 ≤2048，否则 400 `invalid-github-proxy`；旧单值 `githubProxyUrl` 兼容（空串 → `[]`），两者同时出现以数组为准，响应只返回数组字段；显式提交（含 `[]`）即标记为用户自定义，不再回落默认。Token 不得含空白且 ≤512 字符，空串/null 不清除，仅 `githubTokenClear: true` 清除；`autoSyncIntervalMinutes` 为 `0..10080` 整数，显式提交（含 0）置内部自定义标记并原样保留。错误码：`invalid-github-proxy`、`invalid-github-token`、`invalid-settings`、`invalid-sync-interval`。
- `GET /api/about` → `{ ok, name, displayName, version, description, repoUrl }`；`POST /api/open-repo` → `{ ok: true, url }` 或 `{ ok: false, reason }`，只打开固定源仓库，忽略请求体。
- `POST /api/open-url` `{ url }` → `{ ok: true, url }` 或 `{ ok: false, reason }`：用于 README、维护者/发行者主页、问题反馈、项目主页、仓库与预览图链接。`url` 必须为字符串、trim 后非空且 ≤2048，仅允许 http/https，拒绝凭据或非法地址，否则 400 `invalid-request`；通过后调用 `options.opener(url)`，成功记 `app`/`url opened`（仅 host），失败返回 `reason` 并记 warn。
- `POST /api/sync`（空请求体）→ 同步所有启用源、按 `autoUpdateInstalled` 更新 managed 插件；**不执行自我更新**。返回 `{ ok: true, triggeredBy: "manual", syncedAt, sourcesRefreshed, sourcesFailed, updatedPlugins: [{ name, fromVersion, toVersion }], errors: [{ name?, code, message, parentSourceId? }] }`，与 `sync-state.json` 的 `lastResult` 相同且均不含 `selfUpdate`。并发返回 409 `sync-busy`，服务已停止返回 503 `sync-disposed`。成功后持久化；`autoCleanDownloads` 为真且 `updatedPlugins` 非空时清空 `downloads/`。
- 自我更新固定使用官方仓库地址 `DEFAULT_SELF_UPDATE_URL`（= `REPO_URL` = `https://github.com/fangfuzha/minimax-plugin-marketplace`），不读设置；仅内部测试可通过 `start({ resolveSelfUpdateUrl })`（函数）或 `start({ selfUpdateUrl })`（字符串）注入，不经设置 API 暴露。
- Releases 来源：固定仓库解析为 `https://api.github.com/repos/fangfuzha/minimax-plugin-marketplace/releases/latest`（测试注入的普通 http/https URL 视为 Releases API JSON 端点；非 http/https 或含凭据 → `invalid-self-update-url`）。`draft`/`prerelease` 或无 ZIP 资产 → `self-plugin-not-found`；ZIP 资产优先名以 `minimax-plugin-marketplace-` 开头的 `*.zip`，否则首个 `.zip`（排除 `.sha256`）；校验值优先同名 `<zip>.sha256`，其次 `SHA256SUMS.txt`/`checksums.txt`，最后资产自身 `digest: sha256:<hex>`，都没有 → `self-update-failed`。ZIP 缓存到 `<dataDir>/downloads/<sha256>.zip` 并校验（不匹配 `sha256-mismatch`）；只读 ZIP 根 `.minimax-plugin/plugin.json` 得到 `latestVersion`（忽略 Release tag），缺失 `missing-manifest`、非法 `invalid-manifest`、名称不符 `manifest-name-mismatch`。官方 Release 不提供 `minimax-plugin-bazaar.json` 资产（自我更新与源索引无关）。
- `POST /api/self-update/check` → `{ ok: true, currentVersion, latestVersion, updateAvailable, error }`，`currentVersion` 读 `pluginsDir/<PACKAGE_ID>/.minimax-plugin/plugin.json`（不读 `context.pluginRoot`）；抓取/解析失败时 `latestVersion: null` 且 `error: { code, message }`（仍 HTTP 200）。`selfUpdateEnabled === true` 且 `updateAvailable === true` 时自动应用并追加 `autoUpdate`（`applySelfUpdate` 结果）：成功/已最新（`autoUpdate.ok && (autoUpdate.updated || autoUpdate.upToDate)`）时顶层 `currentVersion` 更新、`updateAvailable: false`、`error: null`；失败/忙碌时顶层保持检查原结果（`ok: true, error: null, updateAvailable: true`），调用方通过 `autoUpdate.ok === false` 与 `autoUpdate.error` 获知失败。未开启自动更新或无更新时不含 `autoUpdate`；`check` 不加单飞锁（并发 apply 由 `self-update-busy` 拒绝）。
- `POST /api/self-update/apply` → 已更新 `{ ok: true, updated: true, fromVersion, toVersion, restartRequired: true }`；已最新 `{ ok: true, updated: false, upToDate: true, currentVersion, latestVersion }`；失败 `{ ok: false, updated: false, currentVersion, latestVersion, error }`。实现复用下载缓存并校验（SHA-256、ZIP 边界、Plugin V1 manifest、`name === minimax-plugin-marketplace`、staging 清单版本与 Release 一致），在 `pluginsDir`（或 `<dataDir>/tmp`）staging 解包校验，随后把旧安装目录移入 `<dataDir>/trash/marketplace-self-<时间戳>`，再把 staging 原子 rename 到 `pluginsDir/<PACKAGE_ID>`，不替换 `context.pluginRoot` 运行副本（重启/重新加载后生效）；rename 失败回滚并清理 staging，旧目录不直接删除。并发 apply 为单飞：第二个请求立即返回 `{ ok: false, updated: false, upToDate: false, currentVersion: null, latestVersion: null, error: { code: "self-update-busy", message } }`，不发起网络请求、不写 staging、不替换安装目录。
- `GET /api/storage` → `{ ok, dirs: [{ key, path, exists, fileCount, sizeBytes }], totalSizeBytes }`，key 固定为 `data/downloads/cache/logs/inbox/tmp/trash/plugins`；测量不跟随符号链接（最多 20,000 条目/深度 32），缺失目录 `exists: false`。
- `POST /api/storage/open` `{ target, entry? }` → `{ ok: true, target }`（提供 entry 时回显）或 `{ ok: false, target, reason }`；仅允许上述 8 个 key（含 `logs` → `<dataDir>/logs`，否则 400 `invalid-storage-target`），目标不存在时先创建。`entry` 仅当 `target === "inbox"` 时允许（否则 400）：非空字符串、单个路径段（不含 `/`、`\`、NUL、`:`，非绝对路径，非 `.`/`..`），resolve 后仍在预览目录内，且 `lstat` 为已存在的普通目录（非符号链接），否则 400；合法时用 `options.directoryOpener(该条目目录)` 打开，缺省 entry 打开预览目录根。打开使用 `options.directoryOpener`：仅当宿主显式提供 `context.openDirectory` 时使用它，否则用本地 `openDirectory`（Windows `explorer.exe` 且 `windowsHide:false`，macOS `open`，Linux `xdg-open`），**绝不回退到宿主的 `context.openExternal`**（后者仅用于 URL 深链/仓库链接，不会打开本地文件夹）；`spawnDetached` 继续清理 `ELECTRON_RUN_AS_NODE`。
- `POST /api/storage/clear` `{ target }` → `{ ok: true, target, removedFiles, freedBytes }`；仅 `cache/downloads/trash/tmp/inbox`（预览目录）与 `logs`（日志目录）可清理（其他 key 返回 400 `storage-target-not-clearable`），清理后保留空目录，符号链接按链接删除不跟随，`plugins` 永不清理；`logs` 由 `LogService.clear()` 执行，同时清空内存条目与活动/归档文件，随后写入一条 `storage cleared` 审计条目（`removedFiles`/`freedBytes` 为清理前测量值）；`builtin-repo-list.remote.txt` 不在白名单内，不会被清理。

## 日志 API 与脱敏

- 日志服务 `lib/log-service.mjs`：内存保留 + `<dataDir>/logs/` 追加持久化（活动 `logs.jsonl`，写入串行、重启可读回；单文件超 1MB 轮转为 `logs-NNNNNN.jsonl`，目录总大小超 5MB 删除最旧归档，正常追加只追加/重命名、不重写旧文件；加载时修剪过大文件、忽略损坏行）；条目结构 `{ ts, level: "info"|"warn"|"error", category, message, meta? }`。
- `GET /api/logs?limit=&offset=&level=&category=&q=` → `{ ok: true, entries, total, storeTotal, categories }`：entries 最新在前、为过滤后 `[offset, offset+limit)` 切片；默认 `limit=200`、上限 500；`offset` 为 0..100000 整数；`level` 仅 `info/warn/error`；`category` 精确匹配（≤64 字符）；`q` trim 后 ≤128 字符，匹配 message/category/meta（meta 递归展平）；`total` 为过滤后匹配条数（忽略 offset/limit），`storeTotal` 为未过滤总数，`categories` 为 `[{ name, count }]` 按名称升序；非法/越界参数返回 400 `invalid-log-query`。
- `POST /api/logs/clear` → `{ ok: true, cleared }`：清空后追加审计条目 `{ level: "info", category: "logs", message: "logs cleared", meta: { cleared } }`，故随后 `GET /api/logs` 的 `total` 为 1。
- 记录事件：应用启动（`app`/`started`，含 `port`、`version`）；源添加/刷新/全部源刷新/启停/删除成功与失败；包检查/安装（成功摘要，失败含 `code`，含 `already-installed`/`confirm-required` 等）；插件更新/卸载（`updated`/`up to date`/失败 `code`）；设置保存（**仅记录发生变化的字段名 `fields`，不记录字段值与请求体**）与失败 `code`；存储打开/清理（`target`、`entry`、`removedFiles`、`freedBytes` 或失败 `code`）；同步开始（`sync started`，meta 仅 `triggeredBy`）与完成（`sync completed`，meta 为 `triggeredBy`、`sourcesRefreshed`、`sourcesFailed`、`updatedPlugins`（数量）、`errors`（数量）、`firstErrorCode`；有错误时为 warn）；自我更新检查（发现更新仅在状态变化时记一条，已是最新不记，失败始终 warn）/应用（版本号与错误 `code`）；reveal 失败；未预期 5xx 兜底（message 为 `request failed`，仅 `method`、`pathname`、`status`、`code`；失败原因写入 `meta.reason`，由 `logErrorReason` 对 URL 去凭据/查询/锚点并脱敏 Token/Bearer，最多 300 字符）。日志写入失败被吞掉，不影响业务响应。
- 脱敏：绝不记录 `githubToken` 原文、`Authorization` 头、请求体中的 Token/密码；meta 敏感键（`token/password/secret/authorization/cookie/credential/apiKey` 等）强制替换为 `[redacted]`，消息中的 `gh*_`/`github_pat_`/`Bearer ...`/`*token=...` 模式也会替换；日志中 URL 仅保留 origin + pathname（去除凭据、查询串与锚点）。

## 网络、Token 与缓存

- `lib/net.mjs` 仅对 GitHub 主机（`github.com`、`www.github.com`、`raw.githubusercontent.com`、`codeload.github.com`、`api.github.com` 及 `*.githubusercontent.com`）应用加速源与 `Authorization: Bearer` Token。`buildFetchPlans` 读取 `githubProxyUrls`（空/缺失时兼容旧 `githubProxyUrl`），按配置顺序为每个合法代理生成 `viaProxy: true` 计划（代理 URL = 加速源 + 原始 URL，请求头一律去掉 Authorization；非法代理跳过），最后追加直连计划（GitHub 主机且有 Token 时带 Bearer）。`fetchText` 与 `downloadArchive` 按计划顺序尝试：代理网络错误或 403/429/5xx 时继续下一个代理，全部失败后回退直连；任一成功即停止；404 等非回退状态直接失败。非 GitHub 主机永不代理且永不发送 Token。默认加速源 `https://gh-proxy.com/` 为第三方中转（原始 GitHub URL 会经过该服务，存在隐私/可用性风险），可在设置中清空 `[]` 禁用，之后仅直连。日志与 API 响应不包含 Token 明文。
- 所有源索引、仓库清单、README 与下载请求经 `net.safeFetch`：请求前解析 DNS 并拒绝私网、环回、链路本地等地址，重定向手动逐跳（最多 5 跳）且每跳重新校验；`start({ allowPrivateNetwork: true })` 仅供测试或宿主显式放开。源地址本身拒绝内嵌用户名/密码（400 `invalid-source-url`）。
- GitHub raw 缓存绕过：`lib/source-url.mjs` 的 `fetchText` 在目标主机为 `raw.githubusercontent.com` 时，向请求 URL 追加一次性 `_=<时间戳-随机>` 查询参数（已有 query 以 `&` 追加；启用加速源时每个代理计划同样携带），并附加 `Cache-Control: no-cache` 与 `Pragma: no-cache`（保留 `accept`/`user-agent`，代理仍不带 Token）；返回给调用方的 `url` 仍为原始地址，不污染 `baseUrl`。其他主机不追加参数、不附加 no-cache 头。

## 错误码

后端以 `MarketplaceError` 抛出错误码（`lib/errors.mjs`），前端 `js/i18n/zh.js` / `en.js` 的 `errors.<code>` 覆盖全部后端错误码且两套字典键集合一致；新增后端错误码必须同步补中英映射。前端另合成 `TIMEOUT`、`ABORTED`、`NETWORK`、`INVALID_RESPONSE` 与 `HTTP_<status>`（HTTP 状态消息使用 `errors.HTTP_STATUS`），同样经 `errors.<code>` 本地化。按领域：

- 请求与通用：`forbidden-request`（403）、`invalid-request`、`invalid-json`、`payload-too-large`、`invalid-path`、`not-found`（404 接口不存在）、`internal-error`（500 未预期异常）。
- 源管理：`invalid-source-url`、`source-parse-failed`、`source-not-found`、`source-unavailable`、`source-disabled`、`builtin-source-readonly`、`fetch-failed`。
- 仓库与仓库清单：`invalid-repo-url`、`repo-archive-invalid`、`repo-subdir-invalid`、`repo-list-too-large`、`repo-list-too-many`、`repo-list-empty`。
- 下载：`download-failed`、`download-timeout`、`download-cancelled`、`download-too-large`、`unsupported-url-scheme`、`sha256-mismatch`。
- 包校验：`invalid-zip`、`zip64-unsupported`、`encrypted-archive`、`data-descriptor-unsupported`、`unsupported-compression`、`entry-limit`、`file-limit`、`file-too-large`、`total-too-large`、`crc-mismatch`、`duplicate-path`、`symlink-entry`、`invalid-entry-type`、`invalid-entry-path`、`missing-manifest`、`invalid-manifest`、`manifest-name-mismatch`、`invalid-icon`、`missing-icon`、`invalid-package-json`、`no-capabilities`。
- 插件解析、安装与管理：`plugin-not-found`、`version-not-found`、`not-installed`、`already-installed`、`confirm-required`、`invalid-mode`、`install-failed`、`not-managed`、`uninstall-failed`、`update-failed`、`invalid-name`。
- README：`readme-not-found`（插件未提供 README）、`readme-fetch-failed`（协议不允许、超限或网络/读取失败）。
- 设置与同步：`invalid-github-proxy`、`invalid-github-token`、`invalid-settings`、`invalid-sync-interval`、`sync-busy`、`sync-disposed`。
- 存储与日志：`invalid-storage-target`（存储 key 非法；或预览目录 `entry` 非法、不存在、为符号链接、在预览目录之外、或对非 inbox 目标传了 entry）、`storage-target-not-clearable`、`invalid-log-query`。
- 自我更新：`invalid-self-update-url`（地址固定为官方仓库，常规生产不触发，仅内部注入非法地址时出现）、`self-plugin-not-found`、`self-update-failed`、`self-update-busy`（并发 apply 被拒绝时作为响应内错误码返回）。

## 安装标识（.minimax-plugin-marketplace.json）

```json
{
  "schemaVersion": 1,
  "installedBy": "minimax-plugin-marketplace",
  "name": "example-plugin",
  "version": "1.0.0",
  "installMode": "direct",
  "installedAt": "2026-12-17T04:20:00.000Z",
  "sha256": "<直链 ZIP 为包 sha256；仓库链接为归档 sha256>",
  "source": {
    "type": "source",
    "sourceId": "<仓库源 id（独立索引源或订阅子仓库）>",
    "sourceName": "示例源",
    "sourceUrl": "https://github.com/owner/repo",
    "entryName": "example-plugin",
    "version": "1.0.0"
  }
}
```

- 安装/更新须在 staging 目录先写入标识再原子 rename（下载到预览目录的 inbox 模式也写入，`installMode: "inbox"` 为兼容值），保证安装与标识同生共死；预览目录扫描以此标识识别条目。
- 合法标识判定：`schemaVersion === 1`、`installedBy === "minimax-plugin-marketplace"`、`name` 与扫描到的插件名一致。
- 仅带合法标识且 `name` 一致的插件视为 managed，才允许更新/卸载；无标识或标识非法的外部安装插件不得覆写、更新或卸载，前端只提供查看。
- 更新/卸载只能把旧目录移入 `<dataDir>/trash/`，不得直接删除。

## ZIP 与 Plugin V1 校验安全边界

- **下载**：上限 64 MiB、30 秒超时、只允许 http/https；直链 ZIP 内容 SHA-256 必须等于索引值；GitHub 仓库链接若提供 `sha256` 则校验归档，未提供则记录实际归档 SHA-256。
- **ZIP 解析**：只支持普通 ZIP（store 与 deflate，method 0/8，8 用 `zlib.inflateRawSync`）；拒绝加密、zip64（`zip64-unsupported`）、不支持的数据描述符格式；结构畸形或越界（中央目录/本地头/条目数据被截断、签名非法）统一返回 400 `invalid-zip`，不冒泡为 500。
- **路径**：相对、`/` 分隔、无 `..`、无绝对路径/盘符/反斜杠；每段 `^[A-Za-z0-9._-]+$`、非空、非 `.`/`..`、不以 `.` 结尾；大小写不敏感去重（同名条目一律冲突）；合法的显式目录条目允许存在（已有目录可作为祖先或后代），但文件不能作目录祖先、文件也不能与同名目录/后代共存（均返回 `duplicate-path`）；拒绝 Windows 保留名。
- **范围上限**：条目 2048、普通文件 1024、单文件 16 MiB、总解压 64 MiB、路径 512 字节、单段 128 字节、层级 16。
- **符号链接**：拒绝 ZIP external attrs 中 Unix 模式的 symlink。
- **包根与清单**：包根必须有 `.minimax-plugin/plugin.json`；manifest 过 plugin-v1 校验（必填字段、`name` 与目录名一致、SemVer、category 枚举、icon 引用的文件存在且扩展名 png/jpe?g/webp）。
- **能力要求**：至少一个能力（`apps`/`mcpServers`/`skills`/`agents`/`hooks` 非空）或在 `package.json` 声明 `mcode.miniApp`，否则 `no-capabilities`。
- **临时目录**：所有解包写在临时目录，校验通过后才允许安装，失败清理临时目录。
- **GitHub 仓库链接**：仅允许 `https://github.com|www.github.com/<owner>/<repo>`（可带 `/tree/<ref>[/<subdir>]`，拒绝 http/凭据/查询锚点/dot-segment/其他主机）；归档只从 `https://codeload.github.com/<owner>/<repo>/zip/<encodeURIComponent(ref)>` 下载，剥离单一顶层目录、按需下钻子目录后仍沿用以上全部边界。

## 测试隔离要求

任何测试都不得写真实 MCode 数据目录或访问真实网络；测试代码不出现真实数据目录字面量，使用临时目录与本地 fixture（`file://` 源或本地 HTTP 服务）。`MARKETPLACE_ALLOW_FILE=1` 仅用于本地测试允许 `file://` 源；`start({ allowPrivateNetwork: true })` 仅用于测试放开 SSRF 私网校验，不得在真实运行中开启。
