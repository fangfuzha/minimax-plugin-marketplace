# 可行性调研 Part 3：风险、结论与 MVP 建议

## 5. 风险

1. **供应链 / 任意代码执行（最大风险）**：插件可含 MCP `stdio` 命令、Hook 命令、Mini App Node 代码。Node 无 OS 沙箱，安装即等于以用户身份执行代码。Mini App 文档明确警告只安装可信来源。
2. **无代码签名**：官方包有 `archiveSha256` 与 `contentDigest`，但我在市场服务代码中没有发现签名验证逻辑；Git 目录型市场的 catalog 由仓库内容决定。第三方市场若只校验 SHA256，只能防传输损坏，不能证明发布者身份。需要自建 Ed25519/minisign 信任根。
3. **元数据与 brand 混淆**：官方注册表有保留名 / 品牌名保护（`RESERVED_NAMES`、`BRAND_NAMES`、`BRAND_EXEMPT_GIT_SOURCES` 含 `github.com/minimax-ai` 与 `gitlab.xaminim.com`）。第三方市场必须命名空间化，不能自称官方。
4. **用户授权被误解**：宿主权限预览只覆盖 manifest 声明的六组权限，**不覆盖** Node 代码自身的任意文件 / 网络访问。安装确认必须单独披露“它能读写你的文件、联网、启动程序”。
5. **路径 / 压缩包攻击**：必须复刻 V1 限制（STORE-only ZIP、无 symlink、无路径穿越、大小上限），并在写目标目录前完成校验；否则市场本身成为攻击入口。
6. **Windows 文件锁**：官方代码对 staging 目录发布有 EPERM/EACCES 重试。安装器要用同卷 staging + 原子 rename，并处理杀软/索引器占用；不能把失败归因于环境而不给证据。
7. **热更新不确定性**：用户以为装好了但面板未刷新；需要明确的状态页与刷新按钮/说明。
8. **网络**：GitHub 在部分网络不可达（官方贡献文档明确提到）；需要代理、镜像可配置与离线快照。
9. **跨平台**：包路径必须 portable ASCII；外观 / Extension 只在桌面端生效；Windows 保留名与大小写冲突要拒绝。
10. **与官方市场的关系**：官方已有 `search_plugins`（Agent 会话）和桌面端「添加市场」（beta，逐步开放）。第三方市场若只是重复官方能力，价值有限；差异化应在“社区策展、多来源聚合、透明校验、批量管理、离线可用”，并避免绕过官方分发政策。
11. **无回滚**：本地插件删了就没；市场应保留历史版本与校验值。
12. **隐私 / 遥测**：索引统计、评分、下载计数需要明示；默认关闭遥测。

---

## 6. 结论与建议

### 6.1 判定

**部分可行。** 推荐先做 **P0：只读市场 + 校验器 + 导入助手**，把“一键安装”留到有明确用户授权和实测结论之后再上。

### 6.2 MVP 架构

```text
third-party-market/  (Local Plugin V1 + Mini App)
  .minimax-plugin/plugin.json
  icon.png
  package.json                  # { "mcode": { "schemaVersion": 2, "miniApp": "./miniapp/miniapp.json" } }
  miniapp/
    miniapp.json                # runtime: process, entry: node/server.mjs, lifecycle: on-demand
    client/index.html           # 纯 HTML/CSS/JS，不加载远程资源
    node/server.mjs             # node:http，路由 + 下载 + 校验 + 安装编排
    node/catalog.mjs            # 索引拉取 / 缓存 / 搜索
    node/validator.mjs          # V1 路径/大小/manifest/digest 校验
    node/state.mjs              # 只读 runtime-state.sqlite + plugins 目录
  catalog/
    index.json                  # 托管在 GitHub raw/Pages，不随包发布
```

**Node 路由（建议）**：

| 路由 | 作用 |
| - | - |
| `GET /` | 返回客户端 HTML |
| `GET /api/catalog?q=&source=` | 拉取/过滤索引，带本地缓存与离线快照 |
| `GET /api/plugin/:id` | 详情、版本、权限、README、校验状态 |
| `GET /api/installed` | 只读列出 `~/.minimax/plugins` 与禁用状态 |
| `POST /api/download` | 下载到 `context.dataDir/downloads`，校验 SHA256 |
| `POST /api/validate` | 解包到 staging，执行 V1 校验与 `sha256-tree-v1` |
| `POST /api/install` | `mode: "inbox"`（默认）或 `"direct"`（显式确认） |
| `POST /api/reveal` | 打开 `minimax-cn://plugin/details?name=...`（Windows `start`，macOS `open`，Linux `xdg-open`） |

**索引格式（建议在官方 marketplace-v1 上扩展）**：

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-12-17T00:00:00Z",
  "source": "github.com/<owner>/<repo>",
  "entries": [{
    "name": "example-plugin",
    "displayName": "Example Plugin",
    "version": "1.2.3",
    "description": "...",
    "author": "...",
    "license": "Apache-2.0",
    "category": "Code",
    "repo": { "host": "github.com", "owner": "...", "repo": "...", "ref": "main", "subdir": "plugins/x/y" },
    "package": { "sha256": "...", "size": 12345, "fileCount": 42, "contentDigest": "sha256-tree-v1:..." },
    "capabilities": { "skills": 1, "mcpServers": 1, "apps": 0, "hooks": 0, "agents": 0, "miniapp": false, "extension": false },
    "permissions": { "mcpEndpoints": ["https://..."], "stdioCommands": ["node"], "hookCommands": [], "miniappRuntime": false },
    "publisher": { "id": "...", "publicKey": "ed25519:..." },
    "signatures": []
  }]
}
```

**安装器规则**：

- 默认 `inbox`：只下载 + 校验 + 解包到 `context.dataDir/inbox/<name>/`，然后展示“复制 Git 地址 / 打开插件详情”的指引，不写 `plugins`。
- `direct`：用户勾选“我理解这会安装并运行第三方代码”，输入插件名确认后才写 `~/.minimax/plugins/<name>`。
- 绝不覆盖已有目录；发现同名时比较版本并询问。
- 写入前读取 `local_runtime_plugin_local_disabled`，保留禁用状态。
- 同卷 staging + 原子 rename；Windows EPERM/EACCES 重试。
- 成功后：若 `mcode` 在 PATH 则调用 `mcode plugin list --marketplace local --json` 验证；否则显示刷新 / 重启步骤并打开详情深链。
- 所有日志脱敏，不打印密钥和完整路径。

### 6.3 里程碑与验收

| 里程碑 | 内容 | 验收 |
| - | - | - |
| M0（1–2 天） | 索引 schema + 校验器 + 目录生成器 | 用 `context7`、`deepwiki`、`ai-quota-dashboard` 三个真实包通过；用 path traversal / symlink / >64 MiB 的反例被拒绝；对官方缓存包复算 `sha256-tree-v1` 并与目录名 / 官方状态中的 digest 一致 |
| M1（3–4 天） | Mini App 浏览 UI + 索引缓存 | 断网时使用随包快照；搜索、分类、详情可用；页面不请求任何外部域名 |
| M2（3–4 天） | 下载 + 校验 + 权限卡片 + inbox + 深链 | 下载的包 SHA256 与索引一致；权限卡片列出 MCP endpoint、stdio 命令、Hook 命令、Mini App 运行时；点击“打开插件详情”能拉起 `minimax-cn://plugin/details` |
| M3（3–5 天） | 可选 direct 安装 + 状态保留 + 回滚 | 在临时 profile（`MINIMAX_DATA_DIR`）里安装一个改名副本，宿主能识别；禁用后重装仍为禁用；失败时不留半包 |
| M4（持续） | 多来源市场、签名、更新检查、i18n | 至少两个市场源（官方社区仓库、mcode-stack）；Ed25519 签名验证；更新只提示不自动装 |

**验收原则**：不把“面板显示了”当作“插件运行成功”；分别验证包校验、宿主识别、启用状态、实际能力调用四件事。

---
