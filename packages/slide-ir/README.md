# SlidePilot V1 协议联调

公共包在浏览器和 Node.js 中只依赖 Zod。类型和运行时检查从 `@slidepilot/slide-ir` 导入。Node.js 24 的 [ProjectSession](../../apps/agent/src/project.ts) 负责执行和提交。首次安装在仓库根运行 `npm.cmd ci --ignore-scripts`。

## 复现

在根目录运行 `npm.cmd run demo:phase1`。程序使用现成的三页实验文稿和确定性列数修改指令，禁用模型。它将第 2 页的 results 从一列改为三列，确认第 13 版，导出 PPTX 和 PDF，再写入与第 12 版内容相同的第 14 版。每次运行都在 apps/agent/output 下创建独立目录，包含 before.png、after.png、项目数据库、协议样例、事件和成品。示例代码见 [phase1.ts](../../apps/agent/examples/phase1.ts)。

| 联调输入 | 用途 |
|---|---|
| [document.json](fixtures/document.json) | 第 12 版三页文稿，保留实验表格 timing 和卡片组 results |
| [layout.json](fixtures/layout.json) | 同一次运行的页面、预览摘要、锚点与逐元素源码行号 |
| [task.json](fixtures/task.json) | 框选结果生成的请求 |
| [changes.json](fixtures/changes.json) | 唯一允许的字段变化 |

新建会话会重新渲染。重放样例时用 `session.preview()?.map.renderId` 替换请求里的旧 renderId。固定样例只用于协议对照，PNG 由示例现场生成。

## 文稿

[document.ts](src/document.ts) 定义正式快照。由文稿生成 Typst、布局和导出物。页面和组件通过稳定 ID 定位，数组只表达顺序。卡片操作传 itemId，由适配器在指定版本中解析索引。重写整页会给新组件分配新 ID。主题首版限内置四套及版本 1，页面固定 960 × 540 pt。

旧 Deck 可用 `migrateDeck(deck,{projectId,revision,theme})` 转为 document 和 blobs，缺省主题为 academic。反向调用 `toDeck(document,blobs)` 仅供旧引擎使用，会丢失版本和资源元数据。正式存档保留 document.json 和同目录的 blobs/，通过 Agent 包的 `loadDocument(path)` 加载。旧版 slides.json、layout-map.json 继续导出。新增 layout.v1.json 供新接口使用。

页面引用来自素材库，块引用必须是页引用的子集。required 要求每页附来源，optional 可显式允许无来源页面。数字校验检查标记，单位和实验语义仍需复核。localOnly 禁止调用远程模型及导出视觉回调。聊天的 /web off 只关闭检索。

### 正式项目的实验数据核验

[审查报告](schemas/review.v1.schema.json) 独立于 V1 草稿。读取 `session.status(requestId).review`。旧 `checks.semantic` 仅表示历史规则通过。新报告对本次变更输出以下状态。

| status | 含义 |
| --- | --- |
| verified | 识别的实验数据与来源匹配。bindings 给出来源摘要、UTF-16 左闭右开区间、指标、组别、数值、单位及使用位置 |
| not_applicable | 没有新增核对结果，例如只改列数。不能据此认定历史内容准确 |
| conflict | FACT_CONFLICT。检测到数据冲突，无法确认 |
| needs_review | FACT_REVIEW_REQUIRED。需补充材料或修订指令，V1 无人工豁免接口 |

规则聚焦中文实验笔记中的次数、百分数及耗时。指标、组别和部分因果措辞按词表识别，不能证明任意自然语言结论。报告和版本绑定保存在项目 SQLite 中，单独导出的 document.json 不含这些记录。升级前未完成且缺少报告的草稿需重新发起任务，已提交快照可照常读取。

## 布局和选区

[layout.ts](src/layout.ts) 使用左上角为原点的浮点 pt。pagePoint 将触点从实际显示框转换为页面坐标，传入已消除外边距的显示框。旋转或复杂视图先由客户端反变换。select 支持点、矩形和最多 2048 点的简单闭合多边形。bbox 是占位框，hitRegions 来自实际内容元素。覆盖率至少 30% 才列为候选，唯一候选达到 60% 才返回 selectedBlockId。点、框和套索都能命中 itemId。选中多张但未覆盖全部卡片时须消歧，整组改列数只传 blockId。页标题、页脚等无主元素不参与选择。

预览图在 preview().png 中按页顺序以 Base64 返回，导出时位于 previews/slide-NN.png。sourceSpans 指向本次渲染的 slides.typ，行号从 1 开始且包含末行。一个字段变化可以对应多行源码。renderId 标识具体预览，与 revision 和 draftId 分开。预览目前整稿排版、逐页出图，系统字体变化可能导致换行变化。

## 任务和存储

[task.ts](src/task.ts) 定义 edit、generate、rewriteSlide、changeTheme 和 restore。edit 只能操作一个组件。intent 选择 instruction 或 operations，宿主通过 authorize 回调缩小允许的操作，拒绝整个任务时抛出异常。调用方负责用户鉴权，origin 仅用于描述来源。默认按可信本地调用处理。

1. 以 `new ProjectSession(document,{database,blobs,model})` 打开一个项目。单项目单写入者，database 省略时仅保存在内存中。数据库已存在时以其中的版本为准。用 read() 和 preview() 获取当前快照与布局。
2. `await session.run(task)` 返回隔离草稿。任务 ID 和内容相同可去重，已完成的重放返回原提交快照。用 status(requestId) 查看事件，按 seq 递增消费。onEvent 用于进度通知。
3. 展示 changes 和 preview。确认调用 `session.confirm({requestId,baseRevision,draftId,renderId})`，放弃调用 cancel(requestId)。草稿默认 30 分钟有效，访问时检查过期。过期或冲突后刷新版本，用新请求 ID 重新选择。
4. SQLite 事务同时追加快照、正式预览和提交回执。用 restore 指定历史版本，恢复文稿内容，保留当前设置。关闭前等待在途任务结束并调用 close()。已生成草稿可在重启后确认，执行中断的请求重新查询时标为失败。
5. 用 `exportDeck(session.read(),{blobs:session.resources()})` 交付。数据库和预览可能含完整素材，保存在本地，首版未做资源清理和增量压缩。

旧 SlideAgent 是低层兼容入口。聊天的通用后续指令由 [intent.ts](../../apps/agent/src/intent.ts) 路由，已定位页面的明确改列或强调指令可跳过意图模型。聊天只对已识别的卡片局部编辑和强调操作使用临时 ProjectSession，确认后保存回旧会话，退出前未确认的草稿不持久化。聊天原有大纲、整页改写、换主题和撤销沿用会话流程。新客户端统一调用正式任务接口。

## 回归

根目录运行 `npm.cmd run check` 和 `npm.cmd test`。修改协议后运行 `npm.cmd run schemas` 刷新 [JSON Schema](schemas/)。跨字段引用、版本冲突、几何检查等规则由运行时执行。协议测试见 [phase1.test.ts](../../apps/agent/tests/phase1.test.ts)。坐标测试使用模拟触点，模型测试使用替身，排版和导出调用实际引擎。
