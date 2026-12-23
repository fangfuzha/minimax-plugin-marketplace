# 插件市场（minimax-plugin-marketplace）

面向 MiniMax Code（MCode）的第三方插件市场 Mini App：在同一个界面里添加插件源，搜索、浏览、检查并安装来自多个源的 MCode 插件。思路借鉴去中心化应用商店：多市场源、索引与安装包分离、客户端校验后安装、源作者对自己的内容负责。

- pluginId / manifest name：`minimax-plugin-marketplace`；surface：`/marketplace`；作者 fangfuzha；版本 1.4.0。

## 核心能力

- **多源接入**：GitHub 仓库根、`minimax-plugin-bazaar.json` 直链、仓库清单 `.txt` 订阅源；内置订阅源默认接入官方仓库清单。
- **浏览与检查**：按源聚合，搜索与分类/来源/权限筛选；详情抽屉顶部为概览，页签为安装（含版本选择）、README、检查。
- **两种安装**：下载到预览目录（默认，先解压供人工检查）与直接安装（先生成预览，确认版本、权限与最低宿主版本后再写入；预览令牌 5 分钟有效且一次性）。
- **HTTP / Git / gh 下载**：网络设置可选「自动（优先 Git）」「HTTP」「Git」「GitHub CLI（gh）」，默认自动；GitHub 仓库包自动优先 git、失败回退 HTTP，直链 ZIP 与自我更新始终 HTTP。显式选择 gh 时复用本机已登录的 gh CLI，可下载私有仓库包与私有 Release 资产，失败不回退。
- **已安装管理**：区分「插件市场安装」（可更新/卸载）与「外部安装」（仅可查看），列表显示插件清单图标（随主题切换，异常回退首字母），支持深链打开；更新/卸载前自动备份，可在「备份」页恢复或删除，并显示待重启变更。
- **权限审计与来源固定**：源索引可声明插件权限，市场筛选与安装前校验都使用它（声明与实际包不一致时拒绝安装）；安装前展示 MiniApp 权限、风险等级、未知权限与最低宿主版本；GitHub 仓库包固定到解析出的提交（失败时回退分支归档）。
- **界面与语言**：macOS HIG 风格，中英双语、明暗主题与自定义前景/背景/主题色。

## 快速使用

1. 在 MCode 中打开「插件市场」（surface `/marketplace`）。
2. 在「源」页添加源：GitHub 仓库根地址、`minimax-plugin-bazaar.json` 直链或仓库清单 `.txt`；内置订阅源已存在。
3. 在「市场」页浏览、搜索，打开详情并「检查包」。
4. 选择「下载到预览目录」（推荐）或「直接安装」（先预览并在确认框确认）。
5. 在「已安装」页管理：更新、卸载或打开插件详情；在「备份」页恢复或删除自动备份。

完整步骤见 [使用指南](docs/usage.md)。

## 接入生态

**作为用户**

- 在 MCode 中直接使用本插件；内置订阅源 `builtin-repo-list` 已合并安装目录自带的 `minimax-plugin-repo-list.txt` 与官方仓库 `https://github.com/fangfuzha/minimax-plugin-marketplace` 的同名清单（本地优先、远程去重、失败静默），开箱即可聚合生态插件。
- 也可自行添加源：GitHub 仓库根地址、`minimax-plugin-bazaar.json` 直链、仓库清单 `.txt` 订阅源；多个来源可在「源」页统一管理。

**作为插件作者 / 源作者**

- 在仓库中提供符合格式的 `minimax-plugin-bazaar.json` 索引（字段见 [源索引格式](docs/source-index-format.md)）与插件包；`download_url` 可为带 sha256 校验的 ZIP 直链，或 GitHub 仓库根 / `/tree/<ref>[/<subdir>]` 链接。
- 把自己的仓库根链接（或仓库清单链接）分享给用户，或提交到仓库清单，让内置订阅源聚合你的插件。
- 插件自我更新使用 GitHub Release 上的插件 ZIP 与对应的 `.sha256` 资产。

## 安全提示

第三方插件等同于以你的身份在本机执行代码，本项目不做人工审核，也没有代码签名或信任根。只添加你信任的源与发布者，安装前先「检查包」查看权限，优先下载到预览目录人工检查。SHA-256 只保证下载内容与源索引一致，不能证明作者身份。

## 文档

完整文档索引见 [docs/README.md](docs/README.md)；常用入口：[使用指南](docs/usage.md)、[源索引格式](docs/source-index-format.md)。
