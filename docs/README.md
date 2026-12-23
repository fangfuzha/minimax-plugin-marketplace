# 文档索引

插件市场的完整文档，按主题拆分；单份文档不超过 160 行（尽量 ≤12KB）。顶层 [README](../README.md) 只做简要介绍。

## 使用

- [usage.md](usage.md)：用户使用指南——添加源、浏览/检查、两阶段预览与直接安装、已安装识别与更新/卸载、备份恢复、权限审计、网络/同步/自我更新设置、数据清理、发布自己的源、已知限制与安全提示。

## 格式

- [source-index-format.md](source-index-format.md)：`minimax-plugin-bazaar.json` 字段与规则、旧 camelCase 兼容、`download_url` 直链 ZIP 与 GitHub 仓库链接、仓库清单与内置订阅源、源地址支持形式。

## 接口与设置

- [api-and-security.md](api-and-security.md)：后端 HTTP API、日志 API 与脱敏规则、安装标识与归属见证、预览令牌/备份/回滚接口、数据目录、ZIP/Plugin V1 校验安全边界、错误码与测试隔离要求。
- [settings.md](settings.md)：设置页各分区的数据加载、交互、服务端 `settings.json` 持久化字段与错误码。
- [ui-and-settings.md](ui-and-settings.md)：macOS HIG 界面与视觉系统、导航与刷新流程、双语 i18n 规则、颜色三维度与取色窗口、localStorage 键。

## 开发

- [engineering.md](engineering.md)：前后端模块树、包清单结构、测试套件与静态断言、命令。
- [acceptance.md](acceptance.md)：当前验收要点清单——命令、布局与发布、后端/API/安全、源/订阅/冲突、前端/UI/i18n 与测试覆盖概述。
- [development.md](development.md)：插件身份、仓库结构、开发与测试、打包与发布、安装标识与本地存储。

## 归档

- [feasibility/README.md](feasibility/README.md)：前期可行性调研与实测记录（**历史归档**，不再随实现更新，按 5 个分册拆分）。
