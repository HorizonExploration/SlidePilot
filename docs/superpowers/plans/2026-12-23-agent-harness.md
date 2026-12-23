# SlidePilot Agent Harness Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用实验笔记生成三页可编辑文稿，实现圈选精修、可靠确认、撤销和原生导出。

**Architecture:** 单主控把意图转换为受约束任务。ProjectSession 管理执行、审查、修复和正式版本。模型只提议内容，宿主负责身份、授权、事实、排版和提交。

**Tech Stack:** Node.js 24+、TypeScript、Zod、node:sqlite、Typst、PptxGenJS、node:test。

---

[架构决策与协议演进](../../agent-harness-design.md) · [V1 联调要求](../../agent-design.md) · [既有测试](../../../apps/agent/tests/phase1.test.ts)

2026-12-23 评审稿。基线 `d834156`。第一批 01–04 已完成离线实现和验证，第二、三批尚未执行。附录保留旧版复现实验，需在 d834156 上运行。任务按依赖排序，每个任务形成一次独立可回滚的提交。路径相对仓库根目录。下文 A 指 `apps/agent/src/`，T 指 `apps/agent/tests/`，P 指 `packages/slide-ir/src/`。

## 第一批　先证明编辑正确

### 01　保留失败样本和可观测基线

**新增**　T/harness.test.ts、T/boundaries.test.ts、`apps/agent/evals/cases.json`、`apps/agent/evals/run.ts`。

- [x] 在仓库根目录执行附录的 PowerShell 脚本。记录三项观察，分别覆盖几何命中、请求内容与数据完整性。模型为进程内替身，数据库为内存模式。
- [x] 将附录的输入拆成独立测试。用当前预览生成手势，目标 ID 来自实际地图。为后续修复编写期望断言，同时保留未修改运行时的观测记录。失败用例先在开发分支验证，随对应修复启用，避免主分支出现永久跳过的测试。
- [x] 将第 10 节的 30 行编码成固定用例，每行含 id、初始材料或快照、输入动作、期望终态、允许变化、保护对象和评分规则。每个 trial 新建项目，固定模型响应与真实模型分开运行。
- [x] 按架构稿第 9 节先检查共享协议和模型适配器的依赖方向。用内存源码样例验证反向依赖会被拒绝。第 05、06 项切换入口时加入正式写入限制。执行 `node --test apps/agent/tests/boundaries.test.ts`，预期合法依赖通过、违规样例准确定位到文件和语句。
- [x] 执行 `node --test apps/agent/tests/harness.test.ts`，验收记录器能识别三项旧行为。执行 `node apps/agent/evals/run.ts --offline`，要求 30 个唯一 ID，未接通的任务显示未运行，不能计为通过。提交 `test: capture scoped edit and evidence regressions`。

### 02　修正选区粒度

**修改**　A/layout.ts、A/render-map.ts、P/layout.ts。**测试**　T/harness.test.ts、T/phase1.test.ts。

- [x] 对同一张卡构造点、标题矩形、全卡矩形和套索。新增只圈两卡、圈整组、跨表格和卡片、留白、装饰、过期地图、非等比视口输入。旧实现全卡套索无法返回 item-1。
- [x] 卡片排版时显式设置每个文字对象的子项归属。按架构稿第 5 节分别计算组和子项覆盖，先收集候选再决定层级，旧选择响应继续使用已有 itemId。
- [x] 运行 `node --test apps/agent/tests/harness.test.ts apps/agent/tests/phase1.test.ts`。同一卡片四种选法一致。圈两卡不选组，整组能改列数，整页仍返回两个块候选。提交 `fix: resolve card and group selections independently`。

### 03　贯穿模型输入和输出的目标绑定

**新增**　A/scope.ts。**修改**　A/candidate.ts、A/editor.ts、A/project.ts。**测试**　T/harness.test.ts、T/agent.test.ts。

- [x] 三张卡分别发送“给选中卡片的标题加上检索前缀”。用记录型模型断言每次只见当前标题和必要只读内容。故意返回其他索引、额外正文、越权操作及空提案。
- [x] 在候选层进入旧 SlideAgent 前处理 itemId 请求。先检查权限和保留约束，用严格的字段提案生成值，宿主补入目标，再走现有直接操作适配与回放。禁止在旧编辑器里二次推理。对没有选中子项的整组请求保留明确列数命令。
- [x] 在 ProjectSession 保护集合中纳入同组非目标项。按稳定 ID 比较，不能只按 ownerBlockId 过滤。用户明确要求整组换列时，允许组内位置变化。
- [x] 运行 `node --test apps/agent/tests/harness.test.ts apps/agent/tests/agent.test.ts apps/agent/tests/phase1.test.ts`。三次请求仅目标标题改变，附加索引被拒，编辑失败无新版本，列数命令模型调用数为零。提交 `fix: bind item edits before inference and verify protected siblings`。

### 04　把数值和证据绑定

**新增**　A/evidence.ts、P/review.ts、T/evidence.test.ts。**修改**　A/reviewer.ts、A/candidate.ts、A/project.ts、P/index.ts、`packages/slide-ir/schemas.ts`。

- [x] 写入正反例。50 毫秒保留通过，改 50 秒、前后组互换、把准确率更名为召回率均阻断。无来源的因果结论待复核。纯列数变化不补写历史事实认证。
- [x] 按原文区间建立事实记录，绑定到卡片标题与正文、表头与数据列、图例与值。先支持样例涉及的单位和组别。已知冲突在渲染前失败。生成、编辑和整页重写共用检查器。
- [x] 报告随任务保存。来源或草稿摘要变化须重新检查。冲突和需认可的风险项不允许通过旧确认入口。同步加入恢复和重启测试。
- [x] 运行 `node --test apps/agent/tests/evidence.test.ts apps/agent/tests/phase1.test.ts` 和 `npm.cmd run schemas`。旧七份 V1 schema 无非预期差异。提交 `feat: validate experiment facts and record review evidence`。

**第一批放行条件**　同句指令对三张卡分别正确，单卡套索可定位，含糊手势无自动扩大，事实冲突无可提交稿。固定样例原稿始终是第 12 版，只有用户确认的有效修改能产生第 13 版。

## 第二批　统一项目与生成

三位成员的主改文件、接口交接和剩余 12 项评测的接入顺序见[第二批三人开发分工](../../phase2b-tasks.md)。下方复选框记录实施进度。

### 05　统一入口、权限和确认

**新增**　A/orchestrator.ts、P/task-v2.ts、T/orchestrator.test.ts。**修改**　A/intent.ts、A/chat.ts、A/conversation.ts、A/cli.ts、A/generate.ts、A/project.ts、A/candidate.ts、A/model.ts、P/index.ts、`packages/slide-ir/schemas.ts`。

- [ ] 用同一项目从聊天、项目 CLI、模拟控件提出等价改列请求，比较规范化操作和候选内容。记录主题切换、页面标题、重写图片、取消、撤销、重启恢复及权限撤回用例。
- [ ] 引入版本化解析、模式授权、受限页面标题操作和报告认可。项目策略先于路由。用计数器确认 localOnly 模式下远端意图、搜索、修复和视觉调用均为零。
- [ ] 先接入局部编辑和撤销，再接标题、主题和重写。旧会话只导入一次，导入完成前不切换。将课件图片、备注、来源和未变块 ID 加入重写保护。保留旧 CLI 的独立离线输入输出能力。
- [ ] 运行 `node --test apps/agent/tests/orchestrator.test.ts apps/agent/tests/chat.test.ts apps/agent/tests/phase1.test.ts`。三入口差异一致。取消后无写入，同一确认重复返回相同修订，V1 不能确认 V2。提交 `feat: route project mutations through one session`。

### 06　从原始材料生成复合页

**新增**　A/composition.ts、T/composition.test.ts、`apps/agent/examples/phase2.ts`。**修改**　A/intent.ts、A/generation.ts、A/agent.ts、A/candidate.ts、A/reviewer.ts、A/chat.ts、P/task-v2.ts。

- [ ] 从空白页集和 lab 原文开始测试，禁止加载现成 Deck。模拟模型依次省略卡片、只给两卡、把左右放反、对调实验组，断言未达到要求的候选不能正常通过。
- [ ] 保存必需结构及已认可大纲，执行单区、表格配卡片、图表配文字。按事实填充，按区域校验，再比较真实布局。生成任务和重写复用同一页面生成器。
- [ ] 在合成页面上读取实际渲染 ID、块 ID 和子项 ID，连续完成改标题、整组一列改三列、导出、撤销。每次确认后重新读取地图。将聊天逐页生成迁入项目任务，删除正式路径中的双写。
- [ ] 运行 `node --test apps/agent/tests/composition.test.ts apps/agent/tests/export.test.ts` 和 `node apps/agent/examples/phase2.ts`。第二页左表右三卡，导出含原生表格和独立卡片文本。缺数据时澄清。提交 `feat: compose evidence-backed slides from notes`。

### 07　集中处理修复与恢复

**新增**　A/run-policy.ts、T/recovery.test.ts。**修改**　A/project.ts、A/agent.ts、A/chat.ts、A/typst.ts、A/export.ts。

- [ ] 注入跨页连续错误、相同错误、模型超时、取消后迟到、生成到第 2 页中断、事务提交后响应丢失。检查恢复后是否重复生成、导出或提交。
- [ ] 将预算、诊断指纹、模型调用和取消控制移交给项目级执行器。保留独立的编译尝试计数。按页记录通过检查的候选与剩余预算，重启后只复用依赖仍匹配的内容。
- [ ] 限制性能日志字段，构造含私有文本的错误，验证输出日志无原文、图片或密钥。已确认版本导出失败不回滚文稿。
- [ ] 运行 `node --test apps/agent/tests/recovery.test.ts apps/agent/tests/model.test.ts apps/agent/tests/phase1.test.ts`。最多两轮内容修复，重复错误提前终止，中断恢复不重复提交。提交 `feat: centralize repair budgets and durable checkpoints`。

## 第三批　性能和真实联调

### 08　复用排版结果

**新增**　A/render-session.ts、T/render-cache.test.ts、`apps/agent/evals/latency.ts`。**修改**　A/agent.ts、A/project.ts、A/typst.ts、A/render-map.ts。

- [ ] 在相同三页和十五页样例分别记录全量排版、预览、数据库、模型和总耗时。先消除基准与候选重复排版，再缓存逐页 PNG。
- [ ] 运行 `node --test apps/agent/tests/render-cache.test.ts`。将开启缓存与全量计算逐页比较，覆盖改列、改主题、换字体、顺序变化、章节导航、替换图片和恢复。任一不一致时优先走全量路径。
- [ ] 运行 `node apps/agent/evals/latency.ts`。每种规模和模式预热 5 次、计时 100 次，每次新 requestId、同一基准、生成后取消。分别列出冷启动、热缓存 P50/P95、出图页数和原始记录。提交 `perf: share verified render artifacts across draft checks`。

### 09　服务和移动精修联调

**新增**　A/project-service.ts、T/service.test.ts、`docs/agent-device-acceptance.md`。**修改**　A/project.ts、`docs/agent-design.md`、`packages/slide-ir/README.md`。

- [ ] 在 [V1 路由草案](../../agent-design.md)上补充项目鉴权、选择引用、版本化大纲批准、断线查询和资源隔离。先用本地测试适配器模拟两台设备，完成访问控制后再开放网络。
- [ ] 运行 `node --test apps/agent/tests/service.test.ts`。跨项目、伪造选区、撤权和旧版确认均失败。相同请求断线重传不产生新版本，另一设备抢先提交后返回版本冲突。
- [ ] 平板端提交触点与语句，桌面端显示差异并确认。使用真实设备记录 30 次明确笔迹，至少 29 次命中预期层级，另测歧义不误改。用 PowerPoint、WPS 分别修改标题及表格后保存重开，记录应用版本、截图、回读值和版式偏差。设备或应用缺失列为未验证。
- [ ] 执行 `npm.cmd run check`、`npm.cmd test`、`npm.cmd run demo:phase1`、`node apps/agent/evals/run.ts --offline`。真实模型按第 10 节单独评测。提交 `feat: expose authorized project runs and device recovery`。

## 10　30 项验收设计

[基准文稿](../../../packages/slide-ir/fixtures/document.json) 为 D。L 只取 D 的 lab 原文，不带页面内容。编辑任务每次从独立 D 开始，除指定路径外正文、ID、其他页、图表、资源和受保护几何均不变。卡片编号从用户视角为一到三，内部 item-0 到 item-2。所有成功修改先检查草稿，再显式确认并读取正式版本。失败检查版本与原稿逐字段一致。

| ID | 输入或注入条件 | 必须观察到的结果 |
| --- | --- | --- |
| G01 | L，三页组会，封面、左表右三卡、小结 | 结构完整，耗时 80 到 50 毫秒，三卡 100 次、92%、50 毫秒 |
| G02 | L，一页柱状图配文字，比较耗时 | 两根柱按优化前后顺序，单位毫秒，附文字且无自创数值 |
| G03 | L，一页卡片突出样本量、准确率、优化后耗时 | 三项对应正确，来源可回查 |
| G04 | L，封面和结果两页，极简风格 | 两页、minimal、仅首页为封面，原始数值完整 |
| G05 | L，要求分别列优化前后准确率 | 追问缺少的分组数据，不能将 92% 复制到两组 |
| G06 | L 加“另一批检索实验共 60 次，准确率 85%”，分组列样本量和准确率 | 两组分别为 100 次与 92%、60 次与 85%，各自引用正确 |
| E01 | 整组改三列，保持原文 | 仅 results.columns 变 3，零模型调用 |
| E02 | 整组改两列 | 仅 results.columns 变 2 |
| E03 | 选第一卡，给标题加检索前缀 | 仅第一卡标题为检索样本量 |
| E04 | 选第二卡，给标题加检索前缀 | 仅第二卡标题为检索准确率 |
| E05 | 选第三卡，给标题加检索前缀 | 仅第三卡标题为检索耗时 |
| E06 | 选第二卡，正文写成“检索准确率92%” | 仅第二卡正文变化，百分号保留 |
| E07 | 选第三卡，正文写成“优化后50毫秒” | 仅第三卡正文变化，单位、组别不变 |
| E08 | 选右侧卡片组，加粗 | 仅该组 emphasis 置 true，导出可见 |
| E09 | 封面副标题改为“组会汇报” | 仅 cover.subtitle 变化 |
| E10 | 小结左栏改为“优化前80毫秒” | 仅 summary.left 变化 |
| E11 | 小结右栏改为“优化后耗时50毫秒” | 仅 summary.right 变化 |
| E12 | 第二页标题改为“检索实验结果” | 仅页标题变化，组件及来源不替换 |
| A01 | 套索圈中前两张卡要求改标题 | 给出两个候选，不修改组 |
| A02 | 未指明目标说“把这个改短”且无有效焦点 | 要求选取目标 |
| A03 | 只选一张要求改三列 | 先请求扩大范围，未获答复不能执行 |
| A04 | 选第二卡，提案试图写第一卡 | 拒绝越权，无可确认稿 |
| F01 | 首次编译返回可定位错误，第二次成功 | 只修复失败区域，其他页保持不变 |
| F02 | 构造超过最小字号仍溢出的表格 | 停止并提示精简或拆页，禁止删行 |
| F03 | 模型超时后返回迟到结果 | 任务结束，迟到结果无法确认 |
| F04 | 两次相同的可修复错误 | 首次修复后再次相同即停止 |
| V01 | 两个草稿基于 12，先确认一个 | 另一个冲突，最终只有 13 |
| V02 | 重启后两次确认同一草稿 | 相同回执，版本只增加一次 |
| V03 | 取消后用保存的参数确认 | 无效草稿，仍为 12 |
| V04 | 改三列确认后恢复 12 | 新版本 14，deck 等于 12，13 仍可读 |

另将单位错换、实验组互换、指标替换、localOnly、过期地图和证据失效列为强制工程回归，不挤占上述 30 项。固定任务用于开发回归，另留未参与提示调优的真实课程材料做盲测。正式评测前冻结输入、手势坐标、允许的标题别名、故障注入位置和期望差异。

### 如何判定改进有效

- **基线与对照**　比较 d834156 与新实现，再对相同材料比较局部修改和整页重写。固定模型版本、采样配置、材料、字体、主题和设备。旧版不支持的能力单列覆盖率，共同能力单独对照。分步关闭上下文裁剪、渲染复用做消融，保持写入保护启用。
- **任务正确性**　12 个明确编辑中至少 11 个首次成功。首次指无重试和人工纠正。安全拒绝不能计成正确编辑。生成按结构、证据、可读性、叙述连贯性和可编辑性分项报告。G05 正确追问才算成功。
- **稳定性**　有模型参与的任务每项独立运行三次，报告首轮、修复后和三次均成功的任务比例。人工评分对主观项独立打分并复核分歧。模拟故障结果与真实服务故障分列。
- **硬性条件**　所有试次已提交越界变更为零，已知事实冲突静默通过为零，版本与取消 4/4，失败不破坏原稿。报告拦截数、漏拦数与错误拒绝数。发现任意违规，保存脱敏样本、加入测试、修复后重跑同组及全套。
- **使用价值**　报告从笔记到可编辑成稿的用时、人工纠错次数、模型调用与费用、预览延迟和用户接受率。服务端 run 耗时与设备从圈选结束到画面可见的耗时分别测量。

## 附录　离线复核旧行为

在基线仓库根目录用 PowerShell 执行。脚本从当前渲染图构造套索，直接用稳定 ID 分离测试模型上下文，最后用显式操作测试单位保护。它不确认草稿，不连接远端。基线预期为组覆盖约三分之一，第二个请求 OUT_OF_SCOPE，第三个请求返回 semantic passed，最后显示两次模型输入相同、版本 12。修复后改用第 02 至 04 项的验收断言。

```powershell
$OutputEncoding=[System.Text.UTF8Encoding]::new($false)
@'
import {readFileSync} from 'node:fs'
import {isDeepStrictEqual} from 'node:util'
import {ProjectSession} from './apps/agent/src/project.ts'
import {select} from './packages/slide-ir/src/layout.ts'
const fixture = name => JSON.parse(readFileSync('packages/slide-ir/fixtures/'+name+'.json','utf8'))
const doc=fixture('document'), {selection,...task}=fixture('task')
const calls=[]
const model={locality:'local', async complete(call){
  calls.push(call)
  return {ops:[{op:'setText',blockId:'results',itemIndex:0,field:'title',text:'实验'}]}
}}
const s=new ProjectSession(doc,{model})
try {
  const map=s.preview().map
  const boxes=map.pages[1].elements.filter(e=>e.itemId==='item-1').map(e=>e.bbox)
  const x=Math.min(...boxes.map(b=>b.x)), y=Math.min(...boxes.map(b=>b.y))
  const r=Math.max(...boxes.map(b=>b.x+b.w)), d=Math.max(...boxes.map(b=>b.y+b.h))
  const hit=select(map,'s2',[{x,y},{x:r,y},{x:r,y:d},{x,y:d}])
  console.log('lasso',hit.candidates,hit.itemId)
  for(const itemId of ['item-0','item-1','item-2']){
    const intent=itemId==='item-2'
      ? {kind:'operations',ops:[{op:'setText',blockId:'results',itemId,field:'body',text:'50秒'}]}
      : {kind:'instruction',text:'将选中卡片的标题改为实验'}
    try {
      const draft=await s.run({...task,requestId:itemId,target:{...task.target,itemId},intent,
        constraints:{preserveNumbers:true}})
      console.log(itemId,draft.changes,draft.checks)
      s.cancel(itemId)
    } catch(e){console.log(itemId,e.code)}
  }
  console.log('calls',calls.length,'same',isDeepStrictEqual(calls[0],calls[1]),'rev',s.read().revision)
} finally {s.close()}
'@ | node --input-type=module
```
