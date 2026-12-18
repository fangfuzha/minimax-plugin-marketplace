# 可行性调研归档索引

> **归档说明**：本目录保存 2026-12-17 的前期可行性调研与实测记录，仅作历史参考，不再随实现更新。其中部分设计设想（如索引格式、安装触发方式）已被后续实现取代；当前实现与格式请以 [文档索引](../../README.md) 下的各主题文档为准（源格式见 [source-index-format.md](../source-index-format.md)）。

## 分册列表

原报告按原有 `##` 小节边界拆为 5 册，正文内容与证据保持原样：

1. [Part 1：结论摘要、调研方法与插件能力](./part-1-overview-and-capabilities.md)
   - 前言与归档说明、0 结论摘要、1 调研范围与方法、2 插件能承载什么（包结构、能力边界、Mini App 结构、样例对比）。
2. [Part 2：关键动作可行性与可借鉴的公开实现](./part-2-feasibility-and-references.md)
   - 3 关键动作是否可行（插件目录/重载/CLI/立即可用/深链）、4 可借鉴的公开实现。
3. [Part 3：风险、结论与 MVP 建议](./part-3-risks-and-recommendations.md)
   - 5 风险、6 结论与建议（判定、MVP 架构、里程碑与验收）。
4. [Part 4：未确认项与证据附录](./part-4-open-questions-and-evidence.md)
   - 7 未确认项、8 证据附录（本机文件片段、官方文档 URL、公开仓库文件）。
5. [Part 5：主对话复核、三项核实与活体实测](./part-5-review-and-live-test.md)
   - 9 主对话复核补记、10 三项待确认事项核实（A/B/C 与汇总）、11 写入 plugins 后自动发现的活体实测。

## 使用提示

- 本目录内容仅用于了解立项背景与早期证据，不作为当前行为规格。
- 当前工程结构、API 与安全边界分别见 [engineering.md](../engineering.md) 与 [api-and-security.md](../api-and-security.md)。
