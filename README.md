# SlidePilot

SlidePilot 帮助学生把笔记、论文摘要和实验数据整理成演示文稿。当前版本在本地运行，可通过命令行或 TypeScript 接口生成大纲、逐页写作、修改选定组件，导出可编辑的 PPTX、PDF 和逐页预览。多端协作是后续产品目标。

## 第一阶段联调

仓库使用 npm workspaces。需要 Node.js 24 及以上版本。在根目录运行以下命令。

```powershell
npm.cmd ci --ignore-scripts
npm.cmd run check
npm.cmd test
npm.cmd run demo:phase1
```

[协议与联调说明](packages/slide-ir/README.md) · [离线示例](apps/agent/examples/phase1.ts) · [Agent 使用说明](apps/agent/README.md)

离线示例演示选择卡片、修改列数、确认、导出和恢复。结果位于 `apps/agent/output/phase1-*`。

## 从哪里开始

| 想做的事 | 入口 |
|---|---|
| 准备区域初赛报名、项目计划书和可选演示 | [全项目三人分工与提交清单](docs/preliminary-submission.md) |
| 离线验证卡片改列、表格保护和撤销 | [三页演示代码](apps/agent/examples/phase1.ts) · [验收样例](packages/slide-ir/fixtures/) |
| 用自己的材料生成演示文稿 | [Agent 运行说明](apps/agent/README.md) |
| 接入本地项目、草稿确认和持久化 | [当前架构与执行路径](docs/agent-design.md) |
| 对接文稿、选区、任务和事件 | [共享协议说明](packages/slide-ir/README.md) · [JSON Schema](packages/slide-ir/schemas/) |

离线演示使用固定数据，无需模型密钥。自由对话、写作和论文检索涉及外部服务，使用前请阅读 Agent 文档的数据范围说明。

## 当前架构

仓库只有两个 npm 工作区。`packages/slide-ir` 定义跨端共享协议和命中算法，`apps/agent` 负责命令行、项目管理、模型调用、排版与交付。

```mermaid
flowchart LR
    Client[本地调用方] --> Session[ProjectSession]
    Session <--> DB[(单项目 SQLite)]
    Session --> Candidate[候选文稿与操作检查]
    Candidate --> Engine[SlideAgent / 逐页生成]
    Candidate --> Render[布局计算与 Typst 编译]
    Render --> Preview[预览与布局映射]
    Preview --> Client
    Session -->|读取已确认快照| Export[exportDeck]
    Export --> Files[PPTX / PDF / JSON / PNG]
```

正式文稿采用版本化 JSON，Typst 源码由文稿生成。布局映射把预览区域关联到稳定的组件 ID。确认前先比较语义差异和布局，提交时再次校验版本。历史恢复会追加一个新版本。

## 已验证范围与后续工作

- 第一阶段已覆盖 13 种组件、四套主题、单组件编辑、SQLite 重启恢复、冲突拒绝和实际导出。测试使用模拟触点及模型替身，需另做平板和 Office/WPS 真机验证。
- [区域初赛分工](docs/preliminary-submission.md)覆盖产品验证、Android、AI 制稿、跨端接续、测试和参赛材料。[Agent 专项任务](docs/phase2b-tasks.md)保留第二批 05–07 的技术细节。
- 后续 08–09 将推进排版复用、项目管理服务、HTTP 接口与多端联调，为 Web 工作台、设备配对、移动端采集和提词提供基础。
- 模板抽取、公式原生编辑、增量编译和视觉模型自动修复仍属规划。当前导出可选视觉审查只提供提示。

## 项目文档

- [项目设计文档](docs/project-design.md) — 赛题分析、技术选型论证、核心闭环、系统架构与答辩演示规划
- [赛题官方文档](authorityDoc/authority-doc-learningCreativity.pdf) — 第二十届全国大学生软件创新大赛「AI 赋能学习生产力」赛道说明

---

## 致谢与参考

- [cynicalight/NeoRead](https://github.com/cynicalight/NeoRead) — Local-First 多端架构与 Source-Grounded 交互范式参考
- [Typst](https://github.com/typst/typst) / [Touying](https://github.com/touying-typ/touying) / [MiTeX](https://github.com/mitex-rs/mitex) — 高速现代排版引擎、幻灯片框架与 LaTeX 数学公式支持
