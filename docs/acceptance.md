# 验收要点

当前行为的验收清单，不含版本历史。模块结构见 [engineering.md](./engineering.md)，命令与发布流程见 [development.md](./development.md)，接口与安全细节见 [api-and-security.md](./api-and-security.md)。

## 命令与构建

- 后端、测试与脚本 `.mjs`（`minimax-plugin-marketplace/miniapp/node`、`tests`、`scripts`）通过 `node --check`。
- `minimax-plugin-marketplace/miniapp/client/js/**/*.js` 通过 `node --input-type=module --check`。
- `node tests/server.test.mjs` 全过（33 套件 93 项）。
- `node scripts/check-version.mjs` 通过（manifest、package、health `VERSION` 一致）。
- `node scripts/release.mjs pack` 冒烟成功，生成确定性 ZIP 与 `.zip.sha256`。
- `git diff --check` 无空白错误。

## 布局与发布

- 插件运行包位于 `minimax-plugin-marketplace/`（清单、Mini App、图标、`package.json`），包内不含 README 与订阅清单；仓库根保留 `README.md`、`AGENTS.md`、`docs/`、`examples/`、`tests/`、根订阅清单、`.github/workflows/`、`scripts/` 与 `.gitignore`。
- 发布 ZIP 为扁平根目录：插件包内容 + 仓库根 `minimax-plugin-repo-list.txt`，不含 `README.md`；`.zip.sha256` 与 ZIP 摘要一致。
- ZIP 确定性：固定时间戳、deflate、排序、仅文件条目；`release.mjs` 不依赖 git。
- `ci.yml`（push main / PR / dispatch，Node 22）：`check-version`、测试、后端+测试+scripts 语法、client 语法、`pack` 冒烟。
- `release.yml`（tag `v*`，`contents: write`）：测试、`pack --check-tag "$GITHUB_REF_NAME"`、`gh release create` 上传 ZIP 与 `.zip.sha256`（不提供 bazaar 索引资产）。
- 发布必须推送 annotated tag `v<version>`，由 `release.yml` 创建非 draft/prerelease 的 GitHub Release；仅提交或 push main 不算发布。
- Release 资产 ZIP 的 digest 与 `node scripts/release.mjs pack` 生成的 `.zip.sha256` 一致。
- 自我更新只读 GitHub Release 资产：优先同名 ZIP；校验顺序 `.sha256` → `SHA256SUMS.txt`/`checksums.txt` → 资产 `digest`；下载缓存到 `<dataDir>/downloads/`，staging 校验后原子替换、失败回滚、旧目录进 trash；apply 由单飞锁串行化（并发返回 `self-update-busy`），版本取 ZIP 内清单。

## 后端 / API / 安全

- 请求信任校验：Host 必须环回、Origin 与 Host 一致、写请求带 `x-requested-with: minimax-plugin-marketplace`、非空 body 为 `application/json`；违规 403 `forbidden-request`。
- `net.safeFetch`：请求前解析 DNS 并拒绝私网/环回/链路本地地址，手动逐跳重定向（最多 5 跳）；测试经 `start({ allowPrivateNetwork: true })` 显式放开。
- 下载仅 http/https，超时 30s，大小上限 64 MiB（`ZIP_LIMITS.maxArchiveBytes`），支持 SHA-256 校验。
- ZIP 安全边界：大小/条目/路径/符号链接限制；显式目录条目合法；大小写同名、文件与目录同名及祖先冲突返回 `duplicate-path`；畸形/越界输入统一 400 `invalid-zip`。
- 仓库链接仅 `https://github.com|www.github.com/<owner>/<repo>`（可带 `/tree/<ref>[/<subdir>]`），归档仅从 codeload 下载。
- 安装标识 `.minimax-plugin-marketplace.json`（`installedBy`、`schemaVersion: 1`、`name` 等）：staging 先写标识再原子 rename；只有 managed 插件可更新/卸载，外部安装不得覆写；旧目录只移入 `<dataDir>/trash/`。
- 可清理目录为六项：`cache/downloads/trash/tmp/inbox/logs`；`data`/`plugins` 永不清理；清理保留空目录、不跟随符号链接；清理 logs 先经 `LogService.clear()` 并写入审计条目。
- `GET /api/sources` 与 `POST /api/sources/refresh` 返回 `conflicts`；refresh 响应为 `{ ok, refreshed, failed, errors, sources, conflicts }`。
- `/api/sync` 只刷新源并按 `autoUpdateInstalled` 更新已安装插件，不执行或返回 `selfUpdate`。
- 自动同步默认 15 分钟：旧文件中无标记的 0/缺失/非法值迁移为 15，显式保存的 0 保持关闭，内部 `autoSyncIntervalCustomized` 不经 API 返回。
- 开启 `selfUpdateEnabled` 时，`/api/self-update/check` 检测到新版本会自动应用并返回 `autoUpdate`（成功归一 `currentVersion/updateAvailable/error`，失败保留 `updateAvailable` 并报告 `autoUpdate.error`）。
- 日志位于 `<dataDir>/logs/`（活动 `logs.jsonl` + 归档 `logs-NNNNNN.jsonl`）：单文件 1MB 轮转、目录总大小 5MB 上限并删除最旧归档；`limit` 上限 500；`total` 为筛选匹配数、`storeTotal` 为未过滤总数、`categories` 为类别计数。
- 5xx 兜底 message 为 `request failed`，失败原因写入 `meta.reason`（脱敏）；绝不记录 Token、Authorization 头、设置请求体或带凭据/查询串的 URL（设置只记字段名）。
- 所有后端错误码（含 500 `internal-error`）在前端 `errors.<code>` 提供中英映射；未知 code 回退服务端 message。

## 源 / 订阅 / 冲突

- 内置订阅源 `builtin-repo-list`：本地清单 + 官方仓库同名清单合并（raw 候选 `main` → `HEAD` → `master`；本地优先、远程去重、失败静默；远程缓存 last-known-good），可刷新/启停，不可删除（400 `builtin-source-readonly`）。
- 订阅源（`kind: 'list'`）只管理子仓库，不是内容来源：catalog/detail/README/inspect/install 对 list 源 id 返回空 items 或 404 `source-not-found`；子仓库可独立启停。
- 订阅覆盖去重：启用订阅源的子仓库与独立源为同一 GitHub 仓库根时，列表隐藏独立源；配置仍持久化，订阅停用/移除后恢复。
- 冲突校验：以 `name@latestVersion` 指纹计算「应用名称重合」「同版本重合」（双向覆盖率较小值）；部分重合仅警告，两项 100% 且集合完全相等为完全重合，按连通分量协调保留者并持久化自动禁用。
- 已安装 marker 的 `sourceId` 失效时按 `sourceUrl` 回退解析（禁用仍 `source-disabled`，匹配不到 `source-unavailable`）。
- 来源详情弹窗由仓库源卡片打开，显示同步详情或冲突详情与该来源应用列表；Esc 优先级为取色窗口 > Alert 确认框 > 来源详情弹窗 > 详情抽屉。

## 前端 / UI / i18n

- 侧栏五页签：市场/已安装/源/日志，设置入口固定左下角；≤760px 顶部紧凑导航可横向滚动到达全部入口。
- 标题栏只保留标题（`h1#view-title`），设置页隐藏；刷新按钮位于已安装/源面板标题行，刷新中禁用、旋转图标、锁定宽度并设 `aria-busy`/`aria-label`。
- 市场控件位于 `#panel-market` 顶部：搜索框 + 自绘分类/来源下拉；>760px 搜索自适应、picker 自然宽度，≤760px 搜索独占首行、picker 等分次行，无横向溢出。
- Toast 位于右上角：`#toast-layer`/`#toast`（`role="status"`），固定 3600ms 后 200ms 离开动画，新消息覆盖并重置计时，无关闭按钮、无常驻 `#statusbar`。
- 源页内部导航：订阅源/插件仓库源两个页签（带数量），非激活面板 `hidden`，默认订阅源，切换还焦并保留页签。
- 详情抽屉五页签：概览/版本/检查/安装，README 分区仅在索引提供 `readme_url` 时出现；版本选择使用共享自绘下拉；亮/暗图标随主题切换，已安装清单同样显示图标，加载失败回退首字母。
- 设置页顶部导航五分区（外观/网络/同步与更新/数据与缓存/关于），默认外观；取色窗口打开时 `#app` 为 `inert`、焦点陷阱在窗口内，Esc 先关取色窗口。
- 前景色（文字）/背景色/主题色三个独立维度可同时生效；自绘取色窗口（2D 色域 + 色相 range + HEX 校验），无原生 `<input type="color">`；设置页无说明性 hint。
- localStorage 键：view/cache/lang/foreground/foreground-color/appearance/background/accent；JS 引用的 `#id` 与 `index.html`/动态模板一致。
- 语言切换重渲染当前页并保留标签、搜索、筛选与抽屉状态；zh/en 键集合一致，en 无中文（`lang.zh` 除外）。
- 宽屏 ≥1024px 的设置/日志布局与窄屏 ≤760/≤480px 规则均不回归。

## 测试覆盖概述

- 33 套件 93 项：静态扫描（`client-i18n`、`health-static`、`real-data-guard`）、DOM/fetch 桩（`client-settings`、`client-logs`、`client-refresh`、`client-toast`、`client-markdown`）、后端套件（sources/packages/installed/settings/sync/self-update/storage/logs/github-network/http-security 等）与布局发布（`package-layout`）。
- 前端静态改动需保持 `client-i18n` 与 `health-static` 通过；新增/修改功能同步补测试。
