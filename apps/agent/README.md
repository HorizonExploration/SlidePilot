# SlidePilot Agent

新项目通过 [ProjectSession](src/project.ts) 提交正式文稿，详见 [V1 联调说明](../../packages/slide-ir/README.md)。保留原有 SlideAgent 和聊天会话接口。局部卡片修改先显示差异，用 `/confirm` 保存或 `/cancel` 放弃。含多个组件时，确实要重写整页可输入“第 2 页重做整页，改成表格”。导出目录新增 `document.json`、`layout.v1.json` 及按需生成的 `blobs/`。使用 `npm.cmd run generate -- --input 输出目录/document.json` 可离线重新导出。

npm 工作区中的 TypeScript 包，面向 Node.js 24。大纲规划、逐页生成和自然语言编辑使用 OpenAI 兼容的 Chat Completions API，无需部署本地模型。Agent 可以输出待确认的文稿草稿，也可以独立生成原生可编辑的 PPTX、PDF、Typst 源码和逐页预览。

## 直接和 Agent 对话

已有模型 API 配置时，在 PowerShell 中进入 `apps/agent` 后启动对话。首次安装和密钥设置见下方「快速运行」。

```powershell
npm.cmd run chat
```

看到 `你 >` 后逐行输入。例如先发送第一行，等大纲返回后再输入第二行。生成前可以多次调整大纲。确认后会按页调用模型，耗时和费用随页数增加。

```text
做一份关于多模态大语言模型的组会汇报，15 页，讲 20 分钟，极简风格
第三部分增加两页对比分析，讲清楚训练和评估的区别
确认大纲
第 5 页展开讲解
第 8 页改成表格对比
/show 8
再精简一些
整体换成学术汇报风格
导出最终 PPT
```

有素材时，模型在一次规划请求里理解需求、选择主题、确定页数并生成大纲。可以直接说“明天给客户看我们做的软件，重点讲它帮客户解决了什么问题”。模型会考虑受众、使用场景、否定表达和风格偏好。页数可按要求或时长确定，没有相关线索时默认 10 页，支持 1 至 32 页。

生成后，可以说“把刚才那一页改成表格，再导出”。模型依据当前主题、已生成的页面标题与版式、选中页判断操作，程序校验参数后执行。一次支持改写一页，可同时换全局主题和导出。复杂修改会增加一次模型判断，目标不明确时可以根据追问补充信息。`/theme`、`/show`、`/undo` 和 `/export` 直接执行。

每次导出都会在 `output` 下新建目录，终端会打印 PPTX 和 PDF 的绝对路径。每页的演讲者备注会列出素材编号和相关论文链接。

| 输入 | 用途 |
| --- | --- |
| `/help`、`/status`、`/outline` | 查看用法、当前进度与会话 ID、完整大纲 |
| `/load "D:\资料\实验记录.md"`、`/add 一段素材` | 添加 UTF-8 文本或 Markdown。可重复添加，建议在提出需求前完成 |
| `/load examples/report.json` | 在空会话中打开已有的 slides.json 格式文稿。可直接改主题、导出 |
| `/search CLIP`、`/sources` | 手动补充论文摘要、查看素材编号及链接。建议用简短英文关键词 |
| `/web off`、`/web on` | 关闭或开启论文检索。模型 API 仍会接收需求和相关素材 |
| `/confirm`、`/show 5` | 按当前大纲开始或继续生成、查看并选中第 5 页。选中后可直接说「再精简一些」 |
| `/theme 极简组会`、`/export` | 切换排版主题、导出。还支持学术汇报、项目展示和论文答辩 |
| `/undo`、`/new`、`/exit` | 撤销当前进程内最近的修改（最多十次）、新建会话、退出 |
| `/resume`、`/resume 会话ID` | 加载最近保存或指定的会话，后续更改另存为新会话。中断后输入 `/confirm` 从未完成页继续 |

**检索和数据范围**

- 没有提供素材时，Agent 默认会请已配置的模型提取公开主题的英文关键词，再向 OpenAlex 和 arXiv 查询论文摘要。检索端只收到关键词。若没有可用摘要，会提示补充资料。检索范围限于论文摘要，具体数据、论文结论和适用条件请核对原文。
- 制作内部项目汇报时，可先执行 `/web off` 和 `/load` 再描述需求。已有素材时不会自动检索。若要补充特定论文，可在确认前用 `/search`，然后说明如何修订大纲。生成后每次改写一页，默认依据该页原有来源，可用「第 5 页结合 @素材ID 补充实验说明」加上新的依据。将素材 ID 换为 `/sources` 中的实际编号。
- 会话中的需求、素材、大纲、选中页和已完成页面以明文 JSON 自动保存在 `output/chat`。每页通过检查后写入一次。会话文件和导出目录含原始素材，分享前请检查。退出后可恢复内容，撤销历史仅在当前进程保留。
- 此处的对话保存由 [ConversationStore](src/conversation.ts) 负责。下文的 `SlideAgent` 编程接口仍使用进程内版本管理。

## 四套主题对照

在 `apps/agent` 中运行 `npm.cmd run demo:themes`。命令使用同一批[本机测量记录](examples/meeting-run.json)和[四种讲解顺序](examples/themes.ts)，在 `output/samples` 新建四个独立目录。该命令离线运行，不调用模型。每份 PPTX 都附带对应的 PDF、页面预览和结构化文稿。

| 主题 | 内容组织与版式 |
| --- | --- |
| 学术汇报 | 居中标题、蓝色图表、图表编号和来源。比较实验优先并排呈现图与解读 |
| 项目展示 | 深蓝封面、重点深色页、浅青正文。用用户场景、系统架构和关键指标说明实际收益 |
| 极简组会 | 黑白、左对齐、无页码。以问题、单张图、伪代码或实例组织讨论 |
| 论文答辩 | 酒红封面标题区、动态章节导航、页码和图表编号。先陈述结论，再给出验证材料 |

可先输入 `/theme 项目展示` 锁定风格，输入 `/theme auto` 解除锁定。已生成的文稿也可切换主题，保留原文和数据。若希望模型同时改写内容结构，建议在规划前选定主题。

[页面设计规划器](src/design.ts) 根据章节、组件、所在位置和前后页决定版式。输出的 `design.json` 逐页记录用途、模板、章节和配色。`review.json` 的 `design` 字段列出连续同类页面、深色页比例等检查结果。检验标准与来源见[设计依据](design-references.md)。

## 15 页组会示例

在仓库根目录用 PowerShell 运行下列命令。首次使用请在进入目录后执行一次 `npm.cmd ci --ignore-scripts` 安装依赖。

```powershell
Set-Location apps/agent
npm.cmd run demo:meeting
```

《校园图书检索如何提速？》从一次漏掉首页书目的查询出发，比较全扫描、完整索引、固定候选上限和按命中数停止。示例使用模拟馆藏，原始计时来自本机 Node.js 内存测试，不代表生产系统的响应速度。

- 默认读取 [实验记录](examples/meeting-run.json)，按 [组会脚本](examples/meeting.ts) 计算图表和表格。此示例离线生成，不调用模型。
- `npm.cmd run demo:meeting -- --rerun` 重新运行 [检索实验](examples/search-benchmark.ts)。固定随机种子，计时会随机器和负载变化。结果写入新目录，无需覆盖原始记录。
- 可以在 PowerPoint 演讲者备注中逐页查看讲稿，或打开同目录的 `speaker-notes.md`。原始记录和汇总分别为 `measurements.json` 和 `summary.json`。各方法计时单位是微秒，建立索引的 times 数组单位是毫秒。
- 旧命令 `npm.cmd run demo` 仍用于三页云端 API 测试。要用自己的资料进行长篇组会生成，可运行 `npm.cmd run generate -- --input notes.md --theme minimal --pages 15 --instruction "制作研究组会汇报，说明问题、方法、实验、局限和下一步计划"`。请提供充分的原始材料。

## 快速运行

在仓库根目录执行以下 PowerShell 命令。两个工作区共享根目录锁文件，已有依赖时可以跳过安装。

```powershell
npm.cmd ci --ignore-scripts
Set-Location apps/agent
if (-not (Test-Path -LiteralPath .env)) { Copy-Item -LiteralPath .env.example -Destination .env }
```

在 `apps/agent/.env` 填入服务商提供的三项配置。下面的域名和模型名仅作示例。

```dotenv
SLIDEPILOT_BASE_URL=https://api.example.com/v1
SLIDEPILOT_MODEL=your-model-id
SLIDEPILOT_API_KEY=
SLIDEPILOT_JSON_MODE=true
```

- 地址包含服务商要求的版本路径。也可直接填写完整的 HTTPS 地址，已包含 `/chat/completions` 时不会重复拼接。密钥填写原始值，程序自动添加 Bearer 前缀。
- 若服务商不支持 `response_format`，将 `SLIDEPILOT_JSON_MODE` 设为 `false`。此时仍会在提示词中提供 JSON Schema 并校验模型输出。其他协议需另行注入 `Model` 适配器。
- npm 运行脚本读取当前包下的 `.env`，同名进程环境变量优先。Git 已忽略该文件，密钥不要写进样例、请求或仓库。项目默认允许调用已配置的 API。若显式设置 `project.settings.localOnly: true`，将阻止内置 API 请求。命中确定性编辑规则时不发起网络调用。

```powershell
npm.cmd run api:check
npm.cmd run demo
```

第一条命令只向服务商发一条固定测试消息，验证鉴权和 JSON 回复。第二条用模拟实验材料生成三页项目展示文稿，并打印实际输出路径。调用可能产生费用。实际使用时，规划会发送输入素材，逐页生成会发送该页引用的素材，编辑会发送请求、页标题及选中组件。请确认这些内容适合发送给所选服务商。

若出现 `CONFIG`，检查配置是否完整。HTTP 401/403 可检查密钥和模型权限，404 可检查地址和模型 ID，429 可检查配额及速率。系统不回退到本地模型。

## 制作成品

在 `apps/agent` 目录运行。首次安装时保留 npm 的平台可选依赖，包内含 Typst 编译器及 SVG 渲染器，无需单独安装 Typst。当前默认使用 Windows 的 Microsoft YaHei 字体。其他平台请安装可用的中文字体并在 PowerPoint 中检查替代字体。

```powershell
# 通过已配置的模型规划大纲、逐页写作、编译、检查、导出
npm.cmd run demo
npm.cmd run generate -- --input notes.md --pages 8 --theme academic

# 不调用模型，使用手头已有的文稿或规则编辑请求生成成品
npm.cmd run generate -- --input examples/report.json --theme project
npm.cmd run generate -- --input examples/edit.json --theme academic
```

- `--input` 接受 UTF-8 的 Markdown 或 TXT、完整的 `slides.json`、含 project 和 request 的任务 JSON。文本按片段作为资料交给模型，不自动下载 Markdown 里的图片。页数选项适用于文本输入，默认为 6 页。
- `--instruction` 指定制作要求。例如 `--instruction "给导师和同门讨论最近的实验，重点解释两种方法的误差来源"`。对文本输入，模型在规划时选择主题和页数，显式 `--theme` 和 `--pages` 优先。直接导出已有 JSON 沿用本地规则。
- `--theme` 可选 academic（学术汇报）、technology 或 project（项目展示）、minimal（极简组会）、defense（论文答辩）。见[原始演示文稿与版式依据](design-references.md)。
- `--image ./photo.png --image-page 2` 在指定正文页加入本地 PNG 或 JPEG。图片按比例缩放并复制到 assets，图片与正文不应挤占已有满版图表。页面编号从 1 开始。
- `--visual-review` 仅在主动开启时向配置的多模态 API 逐页发送 PNG。模型需支持图片输入。问题写入 review.json，仅作提示，不自行改写正文。服务失败会记为未审查。此功能默认关闭。
- `--output` 可指定输出根目录。默认每次在 output 下创建独立子目录。PPTX 为原生文本、列表、表格、可替换图片和含工作簿的图表。PDF 和 previews 是 Typst 渲染，Office 自行排版时可能有少量字体、换行和图表间距差异。
- 输出还包括 slides.json（素材与组件）、slides.md、outline.json、slides.typ、layout-map.json（页面坐标及源码行号）、review.json（检查范围、原生对象数量及字号修复）。图片文稿需保留同目录下的 assets 文件夹。输出目录已被 Git 忽略。

### 修改成品

从 layout-map.json 获取 blockId。以下示例针对上述四页样例，先复制前一步目录下的 slides.json 路径，并指定与上次相同的主题。

```powershell
npm.cmd run generate -- --input "输出目录/slides.json" --theme project --block s2-b2 --instruction "加粗"
```

明确的加粗和改列数可离线执行。其他自然语言指令会调用 API。修改文本还需 `--allow-text`。通过该命令重新导出会生成一套新文件；旧版 PPTX 中仅在 Office 内手动修改的内容不会回传至 JSON。输入文稿是结构化 JSON，生成的 Typst 文件可另行修改、编译，当前不支持从任意 Typst 源码反向还原组件。

进程内通过 `new SlideAgent({renderer:typstRenderer('academic')})` 在生成或编辑时调用排版审查。取得草稿并确认后调用 `await exportDeck(draft.deck,{theme:'academic',outline:draft.outline})`。两个接口都由 `src/index.ts` 导出。

## 离线测试

```powershell
npm.cmd run check
npm.cmd test
npm.cmd run agent -- examples/edit.json
```

[编辑样例](examples/edit.json) 在三页实验汇报中选中第二页的卡片组。指令“把这三张卡片改成三列，原文和数据别动”有明确的规则匹配，无需启动模型。预期仅有一处变化。

```json
{ "blockId": "results", "field": "columns", "before": 1, "after": 3 }
```

CLI 从文件或标准输入读取一个 `{project, request}` JSON 对象，标准输出返回草稿，标准错误输出进度或错误。它不会写回文件。草稿包含原始素材，保存输出时请按原材料的敏感程度处理。

## 使用自己的材料

将下面示例保存为 UTF-8 JSON，运行 `npm.cmd run agent -- 文件路径`。若用管道读取纯 JSON，请加 `--silent` 或直接执行 `node --env-file-if-exists=.env src/cli.ts 文件路径`。

```json
{
  "project": { "projectId": "course", "revision": 0, "deck": { "slides": [], "sources": [] } },
  "request": {
    "projectId": "course", "requestId": "intro", "baseRevision": 0,
    "mode": "generate", "pageCount": 2,
    "instruction": "为实验室组会制作封面及实验对比页",
    "sources": [
      { "sourceId": "note", "page": 1, "text": "检索耗时由80毫秒降至50毫秒，两次准确率均为92%。" }
    ]
  }
}
```

## 在进程内调用 SlideAgent（兼容入口）

宿主已加载上述环境变量时可直接调用 `new SlideAgent()`。也可以像下方一样显式注入配置。三项配置必须来自可信宿主，不能由用户的文稿或请求指定 API 地址。

```ts
import { SlideAgent, httpModel } from './src/index.ts'
import type { Generate } from './src/index.ts'

const agent = new SlideAgent({
  model: httpModel({
    baseUrl: process.env.SLIDEPILOT_BASE_URL!,
    apiKey: process.env.SLIDEPILOT_API_KEY!,
    model: process.env.SLIDEPILOT_MODEL!,
    jsonMode: process.env.SLIDEPILOT_JSON_MODE !== 'false',
    timeoutMs: 90000
  }),
  onEvent: e => console.log(e.seq, e.state)
})
agent.open({ projectId: 'course', revision: 0, deck: { slides: [], sources: [] } })
const request: Generate = {
  mode: 'generate', projectId: 'course', baseRevision: 0, requestId: 'intro',
  pageCount: 2, instruction: '从实验笔记生成汇报',
  sources: [{ sourceId: 'a', text: '检索耗时从80毫秒降到50毫秒。' }]
}
const outline = await agent.outline(request) // 可选，单独规划与审阅
const draft = await agent.run({ ...request, outline }) // 也可直接 run(request)
console.log(draft.deck.slides, draft.changes)
// 收到确认后调用 agent.confirm('course', 'intro', draft.draftId)
// 收到取消时调用 agent.cancel('course', 'intro')
```

- `run` 返回隔离草稿。生成任务替换整份文稿，编辑任务只修改一个选中组件。未确认时 `read(projectId)` 仍返回旧版本。调用者修改返回对象不会影响确认结果。
- `confirm` 按项目、请求、草稿 ID 确认，同时核对基础版本。相同请求的重复确认只提交一次。过期草稿报 `REVISION_CONFLICT`，重新读取后用新请求 ID 发起任务。
- `restore(projectId, 当前版本, 历史版本)` 将历史内容另存为新版本。版本仅保留最近 32 份，进程退出后清空。持久化和多进程并发控制归宿主。
- `events(projectId, requestId)` 返回带序号、耗时和错误码的事件。相同项目和请求 ID 共用执行结果，参数不同报 `REQUEST_CONFLICT`。失败重试使用新 ID。宿主可用 `forget(projectId, requestId)` 释放已结束的任务及其去重记录。
- 无选区、多选或页面不匹配报 `NEEDS_SELECTION`。编辑默认允许 `setColumns` 和 `setEmphasis`。文本修改要由宿主在 `allowedOps` 中授权 `setText`，卡片还需指定从零开始的 `itemIndex`。表格暂不支持修改单元格。可显式传入 `ops` 跳过推理，仍执行范围和类型检查。
- 生成支持 1 至 32 页。支持封面、双栏、卡片组、正文、列表、表格、单系列非负数柱状图或折线图，以及流程、分层架构、关键指标、代码和单行纯文本公式。图表与表格可搭配独立的结论文本。已有文稿可包含多个组件。按页绑定素材 ID，核查引用、数字、列数约束和表格形状。数字检查只比对数值标记，无法判断单位或语义是否正确。请根据所选 API 的上下文限制控制输入长度。
- 每个 `run` 共享两轮额外修复机会，重复错误提前停止。确定性指令、越权操作、版本冲突及连接故障不交给模型改写。已知失败页面时只重做该页。

## 模块与排版接口

| 文件 | 职责 |
| --- | --- |
| [index.ts](src/index.ts) | 导出 ProjectSession、SlideAgent 与文稿资源包 API |
| [project.ts](src/project.ts) | SQLite 版本、任务、草稿、确认与恢复 |
| [candidate.ts](src/candidate.ts) | 生成候选文稿，按稳定 ID 回写局部差异 |
| [intent.ts](src/intent.ts) | 理解创作需求、追问与后续动作路由 |
| [render-map.ts](src/render-map.ts) | 生成 V1 锚点、元素归属和预览摘要 |
| [agent.ts](src/agent.ts) | 任务编排、状态事件、取消、确认、有限重试 |
| [generation.ts](src/generation.ts) | 大纲规划和按来源逐页生成 |
| [editor.ts](src/editor.ts) | 单选区编辑、动态限制可选操作、变更对比 |
| [reviewer.ts](src/reviewer.ts) | 内容、引用、结构及可选的渲染结果检查 |
| [memory.ts](src/memory.ts) | 会话内项目、偏好、版本快照与恢复 |
| [protocol.ts](src/protocol.ts) | 转出 [共享协议](../../packages/slide-ir/src/index.ts) |
| [model.ts](src/model.ts) | 可替换模型接口、结构化输出、超时与取消 |

默认 `checks: "structural"` 表示仅完成结构和来源检查。通过 `new SlideAgent({renderer})` 注入异步函数，接收文稿副本和取消信号，返回 [RenderResult](src/reviewer.ts)。成功结果应包含回读的组件树、预览 ID、页面尺寸与同级内容框坐标，单位为 pt。排除背景和父容器。编辑时先渲染原稿再渲染草稿，检查组件内容、页序、越界、重叠和非目标位移。通过后标记 `checks: "rendered"`。编译失败时返回诊断摘要和可选的 slideId，避免在诊断中包含无关敏感数据。

[布局引擎](src/layout.ts) 创建带边界的组件区域。[Typst 编译](src/typst.ts) 测量文本和表格单元格，按需减小字号，超出下限则拒绝溢出页。生成时可按失败页重试。已有文稿过长时请手动拆页，避免擅自删减信息。[导出器](src/pptx.ts) 用 Typst 布局信息构建 PowerPoint 并校验 XML、文字、数据和工作簿。[文件输出](src/export.ts) 将同一次生成的文件写入独立目录。这里只处理标准组件，复杂公式、动画、任意 PPTX 母版解析与图表多系列编辑不在此版本内。
