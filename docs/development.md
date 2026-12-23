# 开发与发布

仓库结构、开发测试、打包发布与本地存储说明。模块树见 [engineering.md](engineering.md)，验收要点见 [acceptance.md](acceptance.md)。

## 插件身份

| 项 | 值 |
| --- | --- |
| pluginId / manifest name | `minimax-plugin-marketplace` |
| 显示名 | 插件市场 |
| 包路径 | `minimax-plugin-marketplace/`（`.minimax-plugin/` + `miniapp/` + `package.json` + 图标；不含 README 与订阅清单） |
| surface 路径 | `/marketplace` |
| 源索引文件名 | `minimax-plugin-bazaar.json`（新格式 `schema_version: "1"`） |
| 仓库清单订阅源 | 任意 `.txt`（示例 `minimax-plugin-repo-list.txt`） |
| 内置订阅源 | 仓库根 `minimax-plugin-repo-list.txt`（id `builtin-repo-list`）+ 官方仓库 `https://github.com/fangfuzha/minimax-plugin-marketplace` 同名清单远程合并（优先 `main` 分支顶层；远程不可用时仅本地） |
| 作者 / 版本 | fangfuzha / 1.4.0 |

## 仓库结构

```text
<仓库根>/
├── README.md                        # 顶层简要介绍、使用与接入生态
├── AGENTS.md                        # coding agent 操作规则与文档约束
├── minimax-plugin-repo-list.txt     # 内置订阅源本地清单（打包时写入 ZIP 根）
├── docs/                            # 文档（索引见 docs/README.md）
├── examples/                        # 示例源索引与仓库清单
├── tests/                           # server.test.mjs + helpers/fixtures/suites（不随插件发布）
├── scripts/release.mjs              # 确定性 ZIP 打包
├── scripts/sync-local.mjs           # 同步插件包到本地 MiniMax Code 安装目录
├── .github/workflows/               # ci.yml 与 release.yml
├── .gitignore                       # 放行策略：默认忽略全部，仅放行需要版本控制的内容
└── minimax-plugin-marketplace/      # 插件运行包（发布产物；不含 README 与订阅清单）
    ├── .minimax-plugin/plugin.json  # 插件清单（V1，版本 1.4.0，author fangfuzha，icon + darkIcon）
    ├── package.json                 # 包元数据（版本 1.4.0，private，scripts.test）
    ├── icon.png / icon-dark.png     # 256×256 亮/暗 RGBA 图标
    └── miniapp/
        ├── miniapp.json             # Mini App 清单（surface /marketplace）
        ├── node/                    # server.mjs + lib/ 模块化后端
        └── client/                  # index.html + css/ + js/ 原生 ESM 前端
```

## 开发与测试

- CI 使用 Node 22（见 `.github/workflows/`）；完整测试套件需 Node ≥22.5（`installed-scan` 使用 `node:sqlite`，`client-toast` 使用 `mock.timers`）。后端只用 Node 内置模块，前端为原生 ES Modules，无第三方依赖、无打包器。
- 在仓库根运行 `node tests/server.test.mjs`；在插件包目录 `minimax-plugin-marketplace/` 运行 `npm test`（等价 `node ../tests/server.test.mjs`）。

```bash
node tests/server.test.mjs          # 138 项测试（42 个套件文件），必须全过
node scripts/check-version.mjs      # 校验清单/package/health 版本一致（bump 或发布前运行）
for f in $(find minimax-plugin-marketplace/miniapp/node tests scripts -name '*.mjs'); do node --check "$f"; done
for f in $(find minimax-plugin-marketplace/miniapp/client/js -name '*.js'); do node --input-type=module --check < "$f"; done
```

## 打包与发布

```bash
node scripts/release.mjs pack                    # 生成 dist/minimax-plugin-marketplace-<version>.zip 与 .zip.sha256
node scripts/release.mjs pack --check-tag v1.4.0  # 校验 tag 与清单版本一致
```

本地开发同步到本地 MiniMax Code 安装目录 `~/.minimax/plugins/minimax-plugin-marketplace`（镜像插件包与根订阅清单，仅写差异并删除多余文件；`--version` 覆盖安装版本，`--dry-run` 仅预览）：

```bash
node scripts/sync-local.mjs                   # 同步到默认安装目录
node scripts/sync-local.mjs --version 0.9.0   # 覆盖安装目录版本（自更新测试）
node scripts/sync-local.mjs --dest <dir>      # 指定安装目录（或 --plugins-dir / MARKETPLACE_PLUGINS_DIR）
```

发布 ZIP 为扁平根目录：插件包内容 + 仓库根 `minimax-plugin-repo-list.txt`（不含 README）。`ci.yml` 在 push main / PR / 手动触发时运行 `check-version`、测试、语法检查与打包冒烟；`release.yml` 在推送 tag `v<version>` 时校验 tag、跑测试、打包并用 `gh release create` 上传 `minimax-plugin-marketplace-<version>.zip` 与 `.zip.sha256`（插件自我更新即读取该 Release 资产，不提供源索引 `minimax-plugin-bazaar.json`）。

**发布以 tag 为准**：`release.yml` 只由推送匹配 `v*` 的 tag 触发，仅修改版本号、commit 或 push main 不会创建 GitHub Release。发布顺序：版本/文档同步 → 校验（`check-version`、测试、语法、`release.mjs pack --check-tag v<version>`）→ 提交并 push main → 在 main HEAD 创建 annotated tag `v<version>` 并 `git push origin v<version>` → 等待 Release 工作流成功 → 核验 latest release 非 draft/prerelease 且 ZIP 资产 digest 与本地 pack 的 `.zip.sha256` 一致。

```bash
git tag -a vX.Y.Z -m "Release vX.Y.Z" && git push origin vX.Y.Z
```

## 安装标识与本地存储

- managed 标识由两部分组成：插件包根的明文标识 `.minimax-plugin-marketplace.json`（`schemaVersion: 1`、`installedBy`、`name`、`version`、`installMode`、`installedAt`、`sha256`、可选 `sourceCommit`、`source`）与签名见证 `.minimax-plugin-marketplace.attestation`（`摘要.签名`，HMAC-SHA256 绑定真实目标路径、插件名与目录内容摘要；密钥为数据目录内 `marketplace-ownership.key`，32 字节、权限 0600）。只有标识合法且 `name` 一致的包视为 managed；见证存在但校验失败（篡改、被复制到别处）、无标识/标识非法的插件永远视为外部安装，不得覆写、更新或卸载。旧版本安装只有明文标识：启动时对合法旧标识一次性补写见证（TOFU），之后任何变更前都要求完整校验。`pluginsDir` 默认从宿主 `dataDir` 的 `<数据根>/v2/plugin-data/...` 推导为 `<数据根>/plugins`（`MARKETPLACE_PLUGINS_DIR` 非空时优先覆盖）。
- 前端 localStorage 键：`minimax-plugin-marketplace.view.v1`、`minimax-plugin-marketplace.cache.v1`、`minimax-plugin-marketplace.lang.v1`、`minimax-plugin-marketplace.foreground.v1`、`minimax-plugin-marketplace.foreground-color.v1`、`minimax-plugin-marketplace.appearance.v1`、`minimax-plugin-marketplace.background.v1`、`minimax-plugin-marketplace.accent.v1`。服务端设置存 `<dataDir>/settings.json`（Token 仅服务端保存、不回显），同步状态在 `sync-state.json`，日志在 `<dataDir>/logs/`（活动 `logs.jsonl` + 归档 `logs-NNNNNN.jsonl`）；插件备份在 `<dataDir>/backups/`，待重启记录在 `pending-actions.json`，归属密钥在 `marketplace-ownership.key`（详见 [api-and-security.md](api-and-security.md)）。

## 安全提示与已知范围

- 本地服务只接受环回请求并校验 Origin/写请求头；抓取源、README 与下载时拒绝私网/环回目标（SSRF 防护）。详见 [api-and-security.md](api-and-security.md)。
- 第三方插件等同于本机执行代码，不做人工审核、无签名；只添加信任的源，先「检查包」，优先下载到预览目录人工检查。
- 仓库链接仅支持 `github.com` / `www.github.com` 的仓库根与 `/tree/<ref>[/<subdir>]`；仓库清单限 64 KiB / 500 行；不从 Git 仓库直接导入插件，不注册进官方市场。完整限制见 [usage.md](usage.md)。
