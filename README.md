# SlidePilot

## 第一阶段联调

仓库使用 npm workspaces。需要 Node.js 24 及以上版本。在根目录运行以下命令。

```powershell
npm.cmd ci --ignore-scripts
npm.cmd run check
npm.cmd test
npm.cmd run demo:phase1
```

[协议与联调说明](packages/slide-ir/README.md) · [离线示例](apps/agent/examples/phase1.ts) · [Agent 使用说明](apps/agent/README.md)

离线示例演示选择卡片、修改列数、确认、导出和恢复。结果位于 `apps/agent/output/phase1-*`。下面的跨端界面与网络服务仍属规划。

> 面向大学生的 **Local-First 多端协同演示文稿 Agent** —— 以 **Typst 代码为可编辑中间态（Code-as-IR）**，支持移动终端素材采集与「指哪改哪」的圈选/语音精修，最终导出**原生可编辑 `.pptx` 文件**。
>
> *A Local-First, cross-device presentation Agent for university students — using constrained Typst source as an editable IR, supporting "point-to-edit" visual-to-source refinement across devices, and exporting natively editable `.pptx` decks.*

![Typst](https://img.shields.io/badge/Engine-Typst%20%2B%20Touying%20%2B%20MiTeX-239DAD?style=flat-square)
![Architecture](https://img.shields.io/badge/Architecture-Local--First%20Monorepo-0F766E?style=flat-square)
![Track](https://img.shields.io/badge/%E5%8F%82%E8%B5%9B%E8%B5%9B%E9%81%93-%E7%AC%AC%E4%BA%8C%E5%8D%81%E5%B1%8A%E8%BD%AF%E5%88%9B%E8%B5%9B%20%C2%B7%20AI%E8%B5%8B%E8%83%BD%E5%AD%A6%E4%B9%A0%E7%94%9F%E4%BA%A7%E5%8A%9B-2563EB?style=flat-square)

---

## 核心特性

1. **`Typst-as-IR`（代码即中间态）**  
   不让大模型直接生成脆弱冗长的 OOXML 或不可编辑的整页图片，而是以**受约束的 Typst 组件源码**作为核心中间表示，兼具确定性排版、人类/AI 双向可读、最小化 Patch Diff 修改与版本快照回溯能力。
2. **`Visual-to-Source` 双向锚定（「指哪改哪」）**  
   在编译渲染阶段为每个语义组件注入唯一锚点并生成 `layout-map.json`。用户在平板或电脑画布上圈选任意区域并给出语音或文字指令，系统自动反查对应的 `.typ` 源码区间，Agent 仅对目标块执行局部 Patch，不破坏其他页面。
3. **`Render-Inspect-Fix` 视觉自检闭环**  
   依托 Typst 10~50ms 毫秒级增量编译，Agent 修改源码后先自动编译并修复语法错误，再调用多模态模型（VLM）对预览图进行溢出、遮挡与留白质检，自动微调后再呈现给用户。
4. **AST + 布局坐标双轨原生导出 `.pptx`**  
   摒弃低保真的“PDF 逆向转 PPT”，结合受约束 Typst AST 语义结构与布局几何坐标直接构建原生 `.pptx`：**文本框、圆角卡片、表格与母版背景均可二次编辑**，复杂数学公式优先转为原生 OMML 或高清矢量图。

---

## 核心工作流

```text
1. 模板与素材入库  ──▶  2. Agent 生成与视觉自检  ──▶  3. 多端交互精修  ──▶  4. 原生 PPTX 交付
  · 解包 .pptx 模板        · 匹配受约束组件库            · 手机拍板书/语音入库    · AST + 坐标双轨构建
  · 抽取色板/字体/母版     · Typst 毫秒编译自修          · 平板手写圈选改局部     · 导出可二次编辑 .pptx
  · OCR/ASR 素材归档       · VLM 视觉防溢出检测          · 桌面端 Diff 与快照回退 · 同步输出 PDF/提词视图
```

---

## 规划架构与技术栈

项目采用 **Local-First + `pnpm` Monorepo** 架构，核心数据、模板资产与编译流水线优先运行于本地，移动端通过局域网或轻量中继与桌面端保持实时协同：

```text
SlidePilot/
├── apps/
│   ├── mobile/          # 手机与平板端（PWA / Capacitor）：拍板书采集、手写圈选批注、语音指令、演讲提词遥控
│   ├── desktop/         # 桌面端（Tauri / Electron）：内嵌 Typst 二进制，离线毫秒级编译与导出
│   ├── web/             # 共享前端核心（React + TypeScript）：桌面三栏工作台与平板画布
│   ├── server/          # Local-First 本地核心服务（Node.js / FastAPI + SQLite + WebSocket）
│   ├── agent/           # Agent 编排引擎（大纲规划、局部 Patch Diff、编译自修、VLM 审校）
│   └── processor/       # 文档处理引擎（pptx-extractor / typst-compiler / 原生 pptx-exporter）
└── packages/
    ├── slide-ir/        # 跨端核心协议（Theme Schema、语义组件规范、Visual-to-Source 锚点协议）
    ├── typst-kit/       # 受约束 Typst 幻灯片组件库（基于 Touying + MiTeX）
    ├── ui/              # 共享设计系统、画布圈选交互组件、源码 Diff 视图
    └── api-client/      # 统一前后端通信与多端状态同步 SDK
```

| 层级 | 技术选型 | 核心用途 |
| :--- | :--- | :--- |
| **工程管理** | `pnpm` Workspace + TypeScript | 前后端与共享协议类型安全 |
| **前端与跨端** | React + Vite + TailwindCSS + Capacitor / Tauri | 复用核心界面，覆盖桌面端与 Android 手机/平板 |
| **本地服务与存储** | Node.js / FastAPI + SQLite + WebSocket | 离线项目持久化、版本快照与局域网扫码多端同步 |
| **排版与文档引擎** | Typst CLI（Touying + MiTeX）+ `python-pptx` / `pptxgenjs` | 毫秒级增量渲染、LaTeX 公式兼容与原生 PPTX 构建 |
| **AI 模型层** | 可插拔 LLM + VLM + 本地轻量 OCR / ASR | 兼容 OpenAI 格式云端 API 与本地模型（如 Ollama） |

---

## 开发路线图

- **Phase 1：核心引擎 MVP**
  - [ ] 完成 `typst-kit` 首版 6~8 个语义组件（支持 Touying + MiTeX）
  - [ ] 实现基础 `.pptx` 模板配色、字体与母版底图抽取
  - [ ] 跑通对话修改 `.typ` → 50ms 内增量编译刷新预览
  - [ ] 导出文本与表格均可二次编辑的原生 `.pptx` 文件
- **Phase 2：Agent 闭环与双向定位**
  - [ ] 实现画布框选 → `layout-map.json` 反查源码行号（Visual-to-Source）
  - [ ] 落地编译报错自修复与 VLM 视觉防溢出检测闭环
  - [ ] 上线桌面端三栏工作台、源码 Diff 视图与版本快照回退
- **Phase 3：移动终端与多端协同**
  - [ ] 上线 `apps/mobile`（Android 手机/平板）：拍照采集板书、手写笔圈选 + 语音改排版
  - [ ] 完善局域网扫码配对与多端状态实时同步
  - [ ] 补齐移动端演讲提词器与遥控翻页模式

---

## 项目文档

- [项目设计文档](docs/project-design.md) — 赛题分析、技术选型论证、核心闭环、系统架构与答辩演示规划
- [赛题官方文档](authorityDoc/authority-doc-learningCreativity.pdf) — 第二十届全国大学生软件创新大赛「AI 赋能学习生产力」赛道说明

---

## 致谢与参考

- [cynicalight/NeoRead](https://github.com/cynicalight/NeoRead) — Local-First 多端架构与 Source-Grounded 交互范式参考
- [Typst](https://github.com/typst/typst) / [Touying](https://github.com/touying-typ/touying) / [MiTeX](https://github.com/mitex-rs/mitex) — 高速现代排版引擎、幻灯片框架与 LaTeX 数学公式支持
