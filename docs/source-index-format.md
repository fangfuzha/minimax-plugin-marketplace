# 源索引格式与订阅源

插件市场采用「索引与安装包分离」：源仓库只放 `minimax-plugin-bazaar.json` 元数据，插件 ZIP 或 GitHub 仓库由客户端下载、校验后安装。本文档说明索引字段、`download_url` 两类形式、仓库清单 `.txt` 订阅源与源地址支持形式；插件自我更新走 GitHub Releases 的插件 ZIP 资产（含 `.sha256` 校验），与本文的源索引无关。示例见 [examples/minimax-plugin-bazaar.json](../examples/minimax-plugin-bazaar.json) 与 [examples/minimax-plugin-repo-list.txt](../examples/minimax-plugin-repo-list.txt)。

## 索引格式（schema_version: "1"）

规范为借鉴 FnDepot fnpack V2 的 snake_case 格式，去掉飞牛专有字段：

```json
{
  "schema_version": "1",
  "source_info": {
    "name": "示例插件源",
    "author": "someone",
    "homepage": "https://example.com",
    "description": "源说明",
    "i18n": { "en": { "name": "Example Source", "description": "..." } }
  },
  "plugins": {
    "example-plugin": {
      "display_name": "Example Plugin",
      "desc": "插件说明",
      "categories": ["Code"],
      "icon_url": "./assets/example.png",
      "dark_icon_url": "./assets/example-dark.png",
      "preview_urls": ["./assets/preview.png"],
      "readme_url": "./plugins/example-plugin/README.md",
      "bug_report_url": "./issues",
      "maintainer": "someone",
      "maintainer_url": "./someone",
      "distributor": "someone",
      "distributor_url": "https://example.com/distributor",
      "permissions": { "device": ["notifications"] },
      "releases": {
        "1.0.0": {
          "changelog": "更新说明",
          "updated_at": "2026-12-17T00:00:00Z",
          "download_url": "https://example.com/downloads/example-plugin-1.0.0.zip",
          "sha256": "<64 位十六进制：直链 ZIP 必填；仓库链接可选>",
          "size": 12345
        },
        "1.1.0": {
          "download_url": "https://github.com/<owner>/<repo>/tree/main/plugins/example-plugin",
          "size": 13000,
          "permissions": { "host": ["navigation.read"] }
        }
      }
    }
  }
}
```

### 字段说明

| 层级 | 字段 | 必填 | 说明 |
| --- | --- | --- | --- |
| 根 | `schema_version` | 是 | 必须为字符串 `"1"` |
| 根 | `source_info` | 是 | 源信息对象 |
| 根 | `plugins` | 是 | 非空对象，键为插件名，规则 `^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$` |
| source_info | `name` / `author` | 是 | 非空字符串 |
| source_info | `homepage` / `description` | 否 | 字符串；`i18n` 可选对象（如 `en.name` / `en.description`） |
| 插件 | `display_name` / `desc` | 是 | 非空字符串 |
| 插件 | `categories` | 否 | 字符串数组 |
| 插件 | `icon_url` / `dark_icon_url` / `readme_url` / `bug_report_url` / `maintainer_url` / `distributor_url` | 否 | 非空 URL 字符串（可为相对路径）；`dark_icon_url` 为暗色主题图标，详情/卡片按当前明暗主题切换 |
| 插件 | `preview_urls` | 否 | URL 字符串数组 |
| 插件 | `maintainer` / `distributor` | 否 | 字符串 |
| 插件 | `permissions` | 否 | 版本默认权限声明（见下节） |
| 插件 | `releases` | 是 | 非空对象，键为 SemVer 版本 |
| release | `download_url` | 是 | 非空 URL：直链 ZIP 或 GitHub 仓库链接（见下节） |
| release | `changelog` / `updated_at` | 否 | 字符串 |
| release | `sha256` | 条件 | 64 位十六进制；直链 ZIP 必填；GitHub 仓库链接可选（填写则校验归档字节） |
| release | `size` | 否 | 非负整数 |
| release | `permissions` | 否 | 覆盖插件级声明的权限声明（见下节） |

### 规则与兼容

- 未知字段（包括飞牛专有字段 `platform`、`run_as`、`install_type`、`is_docker`、`service_port`、`os_min_version`、`os_max_version`、`packages`、`details_url` 等）被忽略，不报错。
- 相对 URL（`icon_url`、`dark_icon_url`、`preview_urls`、`readme_url`、`bug_report_url`、`maintainer_url`、`distributor_url`、`download_url` 等）相对源地址解析：GitHub 仓库根 → raw 根；JSON / 清单直链 → 所在目录。
- catalog / detail 对前端保持既有字段名（`name`、`displayName`、`description`、`categories`、`iconUrl`、`darkIconUrl`、`previewUrls`、`readmeUrl`、`bugReportUrl`、`maintainerUrl`、`distributorUrl`、`latestVersion`、`versions`、`installedVersion` 等），由后端映射；详情模态框用这些字段展示维护者/发行者主页、README、问题反馈、项目主页与预览图。权限可在索引中声明，市场筛选与安装校验都使用它（见下节）。
- `readme_url` 由后端按需拉取（`GET /api/plugin/:sourceId/:name/readme`），前端在详情 README 分区安全渲染 Markdown，不只作为外链；拉取受 512 KiB / 20s 上限与协议限制（见 [api-and-security.md](./api-and-security.md)）。
- 类型错误、缺必填、非法插件名 / 版本 / URL 时，整个源标记为解析失败（`source-parse-failed`），源卡片显示原因。
- **旧 camelCase 兼容**：存在 `schema_version` 或 `source_info` 即按当前格式解析，否则按旧格式解析（`schemaVersion: 1`、`sourceInfo`、`plugins.*.displayName|description|iconUrl|homepage|repoUrl`、`releases.*.package.downloadUrl|sha256|size|fileCount`、`minAppVersion` 等，旧格式 `package.sha256` 必填）。新格式为规范，新源只应使用新格式。

### 权限声明（permissions）

- 插件级 `permissions` 是该插件所有版本的默认声明，release 级 `permissions` 覆盖它；两者都缺失表示**未声明**（权限未知），声明 `{}` 或某域的空数组表示**明确无额外权限**。
- 形状与现代 MiniApp `permissions` 对象一致：`agent`（仅 `run`）、`session`（仅 `read`）、`tool`（仅 `call`）、`device`（`microphone`/`camera`/`notifications`）、`host`（`navigation.read`）、`connector`（provider 匹配 `^[a-z0-9_-]{1,64}$`）；值为字符串数组，不允许重复项，允许空数组与空对象。
- 严格校验：非对象（含 `null`、数组）、未知域或未知项都会使整个源解析失败（`source-parse-failed`，错误信息给出字段路径与原因），不会静默丢弃。
- 市场权限筛选直接使用该声明（release 优先、插件级继承）；未声明时回退本机已安装审计。
- 检查、预览、直接安装与下载到预览目录时会比较声明与实际包权限（按 `domain:item` 集合，旧 `*Access` 等价写法视为相同）：检查只提示 `permissions-mismatch` 警告，预览/安装/下载则拒绝（400 `permissions-mismatch`）；未声明时不做该校验。

## download_url：直链 ZIP 与 GitHub 仓库链接

### 1. 直链 ZIP

- 任意 http/https 直链（非 GitHub 仓库链接），如 Release 资源或其他 HTTPS 静态地址。
- 下载上限 64 MiB、30 秒超时、只允许 http/https（拒绝 `file://` 等协议）。
- `sha256` 必填并与实际内容比对，不匹配返回 `sha256-mismatch`。

### 2. GitHub 仓库链接

仅支持 `https://github.com/<owner>/<repo>` 与 `https://www.github.com/<owner>/<repo>`（仅 https、拒绝凭据 URL、查询参数/锚点、`/blob/` 等其他形式及路径中的 `.`/`..`/`%2e` 段）：

- 仓库根（可带 `.git` 或末尾 `/`）→ 默认分支根，ref = `HEAD`；
- `/tree/<ref>` → 指定分支 / Tag / commit 哈希（单段 `[A-Za-z0-9._-]+`，不含 `/`）；
- `/tree/<ref>/<subdir...>` → 指定 ref 下的子目录，subdir 经 `checkPackagePath` 校验为可移植相对路径。

解析后的归档地址固定为：

```text
https://codeload.github.com/<owner>/<repo>/zip/<encodeURIComponent(ref)>
```

处理流程与规则：

- 下载归档同样受 64 MiB / 30 秒 / 仅 https 限制；解压沿用 ZIP 全部安全边界（见 [api-and-security.md](./api-and-security.md)）。
- 剥离单一顶层包装目录（如 `repo-HEAD/`，否则 `repo-archive-invalid`）；带子目录时下钻到该目录（不存在/非法 → `repo-subdir-invalid`）。
- 目标目录必须是合法插件包根（含 `.minimax-plugin/plugin.json` 且通过 `validateExtractedPackage`；否则 `missing-manifest` / `invalid-manifest` / `manifest-name-mismatch` 等）。
- `sha256` 可选：填写则校验归档字节，未填写则自动计算归档 SHA-256；安装标识的 `sha256` 在仓库链接时为归档 SHA-256，直链 ZIP 时为包 SHA-256。
- inspect 与安装（预览目录下载 inbox / direct / update）均支持仓库链接版本；直链 ZIP 或带 `sha256` 的仓库归档缓存为 `<sha256>.zip`，未提供 `sha256` 的仓库归档缓存为 `repo-<hash(url@version)>.zip` 并每次重新下载。
- 索引解析阶段遇到非法仓库链接错误码 `invalid-repo-url` 会包装为 `source-parse-failed`。

## 仓库清单订阅源（.txt）

来源 URL 路径以 `.txt` 结尾（忽略大小写）按仓库清单处理；`.json` 或 GitHub 仓库根按索引源处理；其他 http(s) 链接先抓取内容嗅探。语法与限制：

- UTF-8 文本，一行一个 GitHub 仓库根链接；空行忽略；`#` 开头为注释，行内 `#` 之后也视为注释；允许行首尾空白；自动去重（仓库名大小写不敏感）。
- 仅接受 `https://github.com/<owner>/<repo>`（可带 `.git` 或末尾 `/`，限定 `github.com` / `www.github.com`）；其他域名、`http`、凭据 URL 或非法行记为子项错误（`invalid-repo-url`），不中断整个清单。
- 文件大小上限 64 KiB（`repo-list-too-large`）；去重前非空行上限 500（`repo-list-too-many`）；空文件或仅注释/空行是合法空订阅源（0 子项、`error: null`），只有存在内容却没有任何合法链接时才记顶层源错误码 `repo-list-empty`。

数据模型与行为（接口细节见 [api-and-security.md](./api-and-security.md)）：

- 顶层源含 `kind: "index" | "list"`、`builtin`（内置源为 `true`，普通源为 `false`）、`name`、`enabled`、`conflictDisabled`、`lastFetchedAt`、`error`、`errorCode`、`entryCount`、`childCount`、`children`；子项 id 稳定为 `<parentId>:<8位hash>`，字段含 `repoUrl`、`name`、`author`、`homepage`、`description`、`enabled`（自身启停，默认 `true`）、`conflictDisabled`、`error`、`errorCode`、`entryCount`、`lastFetchedAt`。
- 每个子仓库按 GitHub 仓库源逻辑依次尝试 raw `HEAD`/`main`/`master` 下的 `minimax-plugin-bazaar.json`；单个子仓库失败只记录该子项错误，不影响其他子项。刷新时跳过自身已停用或被冲突禁用的子项（不发请求、保留旧字段），子项抓取有界并发（默认 4），服务停止时通过 `AbortSignal` 取消在途请求。
- 订阅源（`kind: "list"`）只用于添加/更新/管理对应的插件仓库源，本身不是插件内容来源；catalog / detail / inspect / install 只接受仓库源或子仓库 id（使用子源 id）。刷新/启用/停用/删除顶层订阅源作用于整个订阅，child 可单独启停，删除顶层源同时清理子源缓存。
- `/api/catalog` 不带 `source` 时展开子仓库条目并新增 `parentSourceId`、`parentSourceName`（非订阅子项为 `null`，仅作溯源元数据）；`source` 查询参数只接受独立仓库源 id 或子源 id，传订阅源 id 返回 200 空 `items`。
- 订阅源 id 不是内容来源：详情、README、inspect、install 对订阅源 id 返回 404 `source-not-found`；已安装扫描与更新不消费订阅源索引。
- **订阅覆盖去重**：已启用订阅源（`kind: "list"` 且未停用）的子仓库与同 URL 的独立 GitHub 仓库源规范化后相同时订阅源优先：`GET /api/sources`、目录与刷新全部源不再展示/刷新该独立源，但 `sources.json` 保留其配置作为回退；订阅源停用、移除或清单不再包含该仓库后独立源自动恢复。规范化仅针对 GitHub 仓库根（`https://github.com/<owner>/<repo>` 或 `www.github.com`，忽略大小写、`.git` 后缀与首尾 `/`；`.json` 直链等非仓库根不参与）。重复添加已被覆盖的仓库会刷新父订阅源并返回最新子项（不新建）。源页展示时子仓库以独立卡片出现在「插件仓库源」组（标注父订阅源名称），订阅源卡片仅显示子仓库数量，不嵌套子列表。

### 来源冲突校验

- **指纹**：每个来源索引里每个有发布版本的插件记为 `name@latestVersion`（最新版本取 SemVer 最大值），插件名集合与版本指纹集合用于比较。
- **指标**：`应用名称重合` = 两源共同插件名相对各自插件名数的双向覆盖率较小值（向下取整为 0–100 整数，避免 99.x 显示成 100）；`同版本重合` 同理按 `name@latestVersion` 计算。任一侧无插件、或无共同插件名时不构成冲突。
- **部分重合**：仅警告（源页冲突警告区与卡片提示），不改变启停状态，由用户结合来源信息自行判断。
- **完全重合**：两项均为 100% 且插件名/版本集合精确相等时自动禁用一方（按连通分量协调：刷新时保留 `sources` 顺序靠前者；手动启用时保留被启用者 `preferKeepId`），并持久化到 `sources.json`，可随时手动切换。**添加新源**时若与已启用可见源完全重合，新源照常加入列表末尾并原样返回，但自动禁用（`enabled: false`、`conflictDisabled: true`）并持久化，顺序靠前的已有源保持启用；同 URL 重复添加仍视为刷新旧源，不新增列表项。
- **顶层订阅源**：订阅源（`.txt` 仓库清单）之间同样参与冲突检测：冲突指纹为其全部子仓库缓存索引按插件聚合（同插件名跨子仓库合并 releases 后取最高版本；只读已缓存索引，缺失或拉取失败的子仓库忽略，与子项当前启停/冲突禁用无关）。指标与 `fullDuplicate` 判定同上：部分重合仅提示；完全重合时保留先添加的订阅源并自动禁用后添加的（手动启用切换语义与仓库源一致）。冲突对 `sourceA`/`sourceB` 的 `kind` 可为 `index`（独立仓库源）、`child`（订阅子仓库）或 `list`（顶层订阅源）。不新增订阅源与独立源/子仓库的顶层两两比较，其内容冲突仍由子仓库级检测与覆盖去重处理。
- **订阅子仓库**：顶层源含 `conflictDisabled`，每个 child 含自身的 `enabled` 与 `conflictDisabled`；有效启用状态 = 父订阅源启用 && child 启用。child 启停只影响自身，父订阅源停用时子仓库整体不参与目录聚合；被禁用的子仓库不再覆盖同 URL 的独立源。

### 内置订阅源（builtin-repo-list）

插件随包内置 `minimax-plugin-repo-list.txt`（仓库根唯一清单，发布 ZIP 写入插件根目录），启动时自动注入一个订阅源：`id: "builtin-repo-list"`、`kind: "list"`、`builtin: true`、`url`/`name` 均为 `minimax-plugin-repo-list.txt`，位于源列表首位。刷新时读取包内该文件，并尝试拉取官方仓库 `https://github.com/fangfuzha/minimax-plugin-marketplace` 根目录的同名清单（raw `main` → `HEAD` → `master`，404 继续下一分支、其它失败停止，沿用超时/64 KiB/加速源与 Token/取消策略）：本地条目（含非法行）在前，远程仅追加合法且未重复（规范化 `repoUrl` 小写去重）的条目；合并超过 500 条时降级为仅本地。远程失败、非法或超限完全静默，不写源错误、不影响本地与子仓库刷新；远程成功解析后原文原子写入 `<dataDir>/builtin-repo-list.remote.txt` 作为 last-known-good，之后远程失败时用「本地 + 缓存远程」合并（无缓存仅本地；合法空清单会把缓存更新为空）。官方仓库远程清单不可用（如三个候选地址均 404）时等同仅本地。空文件或仅注释/空行是合法空源（0 子项、`error: null`、更新 `lastFetchedAt`），仅含非法行才报 `repo-list-empty`。可启用/停用/刷新，但不可删除：`DELETE /api/sources/builtin-repo-list` 返回 400 `builtin-source-readonly`。当前清单包含 `https://github.com/fangfuzha/minimax-code-plugins`。

## 源地址支持形式

- `https://.../minimax-plugin-bazaar.json` 或任意 `.json` 直链（index 源）；
- `https://github.com/<owner>/<repo>`（依次尝试 raw `HEAD`、`main`、`master` 下的 `minimax-plugin-bazaar.json`，index 源）；
- `.txt` 结尾的 URL → 仓库清单订阅源（`kind: "list"`）；
- 其他 http(s) 链接 → 抓取后嗅探：trim 后以 `{` 开头按索引解析，否则按仓库清单解析；
- 仅本地测试：设置 `MARKETPLACE_ALLOW_FILE=1` 时允许 `file://`；输入漏写协议时前端自动补全为 HTTPS；重复添加同一 URL 返回已有源并触发重新抓取刷新。
- http(s) 地址不得内嵌用户名/密码（400 `invalid-source-url`）；源索引、README 与下载目标会做 SSRF 校验（拒绝私网/环回地址，手动逐跳重定向），详见 [api-and-security.md](./api-and-security.md)。
