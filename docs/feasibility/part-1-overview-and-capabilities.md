# 为 MiniMax Code（MCode）开发「第三方插件市场」插件：可行性调研报告

> 归档说明：本文件是 2026-12-17 前期可行性调研/实测记录，其中部分设计设想（如索引格式、安装触发方式）已被后续实现取代；当前实现与格式见 [源索引格式](../source-index-format.md) 与 [文档索引](../../README.md)。

- 调研日期：2026-12-17
- 调研环境：Windows 10（win32 10.0.26300 x64），MiniMax Code 桌面端 3.1.27，数据目录 `C:\Users\fangfuzha\.minimax`
- 证据标注：【文档】= 官方文档原文；【本机】= 本机文件 / 配置 / 命令输出；【公开仓库】= GitHub 公开源码或 README；【推断】= 未经证实，需实验。
- 只读约束：本调研未安装、启用、卸载任何插件，未修改 `C:\Users\fangfuzha\.minimax` 下任何文件；唯一写入是本报告。

---

## 0. 结论摘要

**判定：部分可行（P0 可行，P1 受限，P2 不可行）。**

| 级别 | 能力 | 判定 | 依据 |
| - | - | - | - |
| P0 | 浏览、搜索、详情、版本、权限说明、包校验、下载、生成导入指引 | **可行** | Mini App 有 Node 后端（可联网、可读本地文件），有独立窗口与持久 `dataDir`；插件包格式公开 |
| P1 | 把插件写进本地插件目录并让它被识别 / 启用 | **技术上可行，但没有受支持的触发接口** | Node 以当前用户身份运行、无 OS 沙箱，能写 `~/.minimax/plugins`；但 Mini App 没有任何「安装插件 / 刷新插件」API |
| P2 | Mini App 内一键完成官方式安装、启用、热更新 | **不可行** | manifest 权限只有 connector / agent / session / tool / device / host 六组，没有插件安装权限；`host.navigation.open` 只接受固定宿主入口 |

一句话：**做一个「第三方插件市场的浏览 / 校验 / 下载 / 导入助手」完全可行；做「一键安装即用」只能走非官方路径（直接写插件目录）或依赖本机安装的 `mcode` CLI，且需要用户刷新插件面板甚至重启。**

---

## 1. 调研范围与方法

1. 读取本机三个真实插件：`deepwiki`、`context7`、`ai-quota-dashboard` 的 manifest、Mini App 清单、Node 代码。
2. 只读检查 MCode 桌面端安装目录 `C:\Users\fangfuzha\AppData\Local\Programs\MiniMax Code\resources\app.asar`（主进程 JS、IPC、深链、插件市场服务）。
3. 只读查询运行时状态 `C:\Users\fangfuzha\.minimax\v2\sqlite\runtime-state.sqlite`（`node:sqlite` readOnly）。
4. 核对官方文档（CN 区索引 `https://code.minimax.cn/docs/llms.txt` → 实际页面 `agent.minimaxi.com/docs/...`）。
5. 核对公开仓库：`MiniMax-AI/minimax-code`、`MiniMax-AI/MiniMax-Code-Plugins`、`MiniMax-AI/MiniMax-Code-MiniApps`、`MiniMax-AI/mcode-stack`。

---

## 2. 插件能承载什么

### 2.1 包结构

**本地插件（Local Plugin V1）**的标准结构【本机：`C:\Users\fangfuzha\.minimax\.builtin-skills\plugin-creator\references\local-plugin-v1.md`】：

```text
<plugin-directory>/
  .minimax-plugin/plugin.json
  icon.png
  icon-dark.png
  servers.mcp.json
  server.js
  skills/<skill-name>/SKILL.md
  agents/<agent-name>.md
  hooks/hooks.json
  scripts/hook.mjs
```

`plugin.json` 必填字段：`schemaVersion`、`name`、`version`、`description`、`author`、`icon`、`category`、`exampleQueries`、`apps`、`mcpServers`、`skills`。可选：`displayName`、`darkIcon`、`hooks`、`agents`、`$schema`、`appearance`（本地外观能力）。

包体上限（官方 V1）：2,048 个文件系统条目、1,024 个普通文件、单文件 16 MiB、总计 64 MiB、路径 512 字节、单段 128 字节、最多 16 段；只允许普通文件/目录，拒绝 symlink、hardlink、设备等。分类固定为 `Office / Studio / Design & Sites / Code / Business / Sales / Productivity / Science & Healthcare / Education / Other`。

**官方 Marketplace 仓库结构**【文档：`https://raw.githubusercontent.com/MiniMax-AI/minimax-code/main/docs/plugins/package-format-v1.md`】：

```text
.minimax-plugin/marketplace.json
plugins/<plugin-name>/
  .minimax-plugin/plugin.json
  <icon>
  *.app.json
  *.mcp.json
  skills/<skill-name>/SKILL.md
  hooks/hooks.json
  bindings/<binding-name>.binding.json
```

`marketplace.json` 的 schema 为 `schemas/plugins/marketplace-v1.schema.json`，必填 `schemaVersion: 1` 与 `plugins[]`；每个 entry 必填 `name`、`path`（`plugins/<name>`）、`deliveryTargets`（`desktop` / `cloud` 的 1–2 个），可选 `installationPolicy`（`USER_MANAGED` 或 `DEFAULT_INSTALLED_UNREMOVABLE`）【文档 + 公开 schema】。

### 2.2 能力边界

| 能力 | 载体 | 能做什么 | 边界 / 证据 |
| - | - | - | - |
| Skill | `skills/<name>/SKILL.md` | 注入领域知识、流程、清单 | frontmatter `name` 必须等于目录名，`description` 非空 |
| MCP | `*.mcp.json` | `stdio` / `streamable-http` / `sse` 工具服务 | 不接受 `http` 别名、OAuth/auth/refresh 字段；stdio 的 `command` 只能是 PATH 中的解释器/可执行名 |
| App | `*.app.json` | 声明 MiniMax Connector `provider` | 只有 `schemaVersion`、`provider`；凭据由 Connector 管理 |
| Subagent | `agents/<name>.md` | 独立上下文的子 Agent | 仅本地插件；官方投稿表单目前不受理 |
| Hook | `hooks/hooks.json` | 11 类同步 command 事件 | 仅同步 `type: "command"`；单 handler 超时 1–10 秒；异步/其他类型被跳过 |
| Extension | `hooks/hooks.json` 的 `modules` | 输入框上方状态条、侧边面板、`/` 命令、轮次结束反应 | 仅桌面端；官方投稿暂不受理 |
| Appearance | `appearance/appearance.json` | 主题、字体、壁纸、启动页、桌宠、插件设置 | 仅本机桌面端生效；SSH/云会话无效 |
| Mini App | `package.json` 的 `mcode.miniApp` + `miniapp/miniapp.json` + client/node 载荷 | 自带完整前后端、独立窗口、持久数据 | 页面只能访问自己的 Node 服务；Node 无 OS 沙箱 |

### 2.3 Mini App 的真实结构（ai-quota-dashboard）

`package.json`【本机：`C:\Users\fangfuzha\.minimax\plugins\ai-quota-dashboard\package.json`】：

```json
{ "mcode": { "schemaVersion": 2, "miniApp": "./miniapp/miniapp.json" } }
```

注意：Mini App 是在 `package.json` 里声明的，**不在** `.minimax-plugin/plugin.json` 里；该插件的 `plugin.json` 中 `apps`、`mcpServers`、`skills` 全为空数组。

`miniapp/miniapp.json`【本机】：

```json
{
  "schemaVersion": 1,
  "artifacts": { "client": ["./miniapp/client"], "node": ["./miniapp/node"] },
  "runtime": { "kind": "process", "entry": "./miniapp/node/server.mjs", "lifecycle": "on-demand" },
  "surface": {
    "path": "/dashboard",
    "window": { "width": 960, "height": 720, "minWidth": 480, "minHeight": 360,
                "resizable": true, "frame": true, "transparent": false,
                "alwaysOnTop": false, "skipTaskbar": false, "clickThrough": false }
  },
  "mcpEndpoints": []
}
```

Node 入口 `server.mjs`【本机】导出 `start(context)`，用 `node:http` 在 `context.listen.port` 监听，使用：

- `context.pluginRoot` 读取 `miniapp/client/index.html`；
- `context.dataDir` 保存 `config.json`（密钥，原子写入：临时文件 + rename）；
- `context.signal` 处理停止；
- 纯 Node 18+ 内置 `fetch` / `node:http` / `node:fs/promises`，无第三方依赖。

`context` 的完整字段【文档：`https://agent.minimaxi.com/docs/miniapp/authors/node-runtime.md`】：`pluginId` / `pluginRoot`、`dataDir`、`listen`、`signal`、`logger`、`connector`、`agent`、`session`、`tool`、`capabilities`。

### 2.4 三个样例插件对比

| 插件 | plugin.json 能力 | 其他声明 | 说明 |
| - | - | - | - |
| deepwiki | `mcpServers: ["deepwiki.mcp.json"]`，`skills: ["skills/deepwiki/SKILL.md"]` | MCP：`streamable-http` → `https://mcp.deepwiki.com/mcp`，timeout 30000 | 纯 MCP + Skill，无 App |
| context7 | `mcpServers: ["context7.mcp.json"]`，`skills: ["skills/context7/SKILL.md"]` | MCP：`streamable-http` → `https://mcp.context7.com/mcp/oauth`，需 OAuth | 纯 MCP + Skill；OAuth 由宿主 MCP 设置完成 |
| ai-quota-dashboard | 三个能力数组均为空 | `package.json.mcode.miniApp`；`miniapp.json` 的 process 运行时 + client/node 载荷 | Mini App；Node 访问 8 家 API，密钥存 `dataDir` |

三个插件都有 `schemaVersion: 1`、`author: "fangfuzha"`（看板为 `"User"`）、`category: "Code"` / `"Business"`、`icon` 与 `exampleQueries`。

---
