# SlidePilot 架构说明（v1 · 评审版）

> **调研归档**　文中的 DSL、逐行映射与检测数据属于研究原型。当前 TypeScript 引擎以 DocumentV1 为准，支持一个组件对应多段源码。 最新实现见 [运行架构](../agent-design.md) 和 [协议说明](../../packages/slide-ir/README.md)。

> 来源：`docs/research/reference-code/`（可运行的参考实现，`core.py` / `pdftext.py` / `bench.py` 平铺同目录），本文的每条结论都在本机跑过。
> 口径约定：**「实测」= 本机跑通并留有产物；「设计」= 方案层结论，尚未实现或未性能测试。**

---

## 0. 一页结论

1. **三角结构**：`DSL（语义真源）→ Typst（渲染）→ PPTX（原生可编辑）`。DSL 回答"这页是什么"，Typst 回答"长什么样"，PPTX 导出只搬运已确定好的内容——**不做"从画布反推结构"**。
2. **锚点协议可行**：每个组件被包成一个 `comp(id, cls, body)`，编译期由 `context layout()` 直接把 `x/y/w/h/槽位` 写进 metadata。实测一页 7 个组件 = 7 个锚点，demo 4 页零告警。
3. **"只改一行"可证明**：一个 DSL 节点 = 一行 Typst = 一个 anchor_id，三者用 `sha256(节点 JSON)` 串联。改一个参数后对比两次构建的 line_map，即可给出"只动了哪一行"。
4. **L1 检查是纯确定性计算**：7 类缺陷注入基准，**召回 7/7**、demo 0 误报，全程 0 token（见 §6）。
5. **信息密度可以编译前算死**：`measure()` 直接拿到组件自然尺寸，卡片的"能放几行"由 `card_h / line_h` 得出，不必等渲染后靠 VLM 看图。
6. **最大风险不是排版而是导出保真度**：字体替换会让 PPT 里的换行与 Typst 不一致，必须"嵌入字体 + 3–5% 余量 + 导出后回读比对"三重兜底。

---

## 1. 系统总览

```
              ┌──────────── 编辑器（Web/桌面） ────────────┐
资料/板书/录音 → Agent ─→ DSL JSON ─→ Codegen ─→ deck.typ ─┬→ typst 编译 → PNG（预览）
                ↑            │                  │          ├→ PDF（文本算子 → 几何真值）
                │            │                  │          └→ layout-map.json（锚点）
                │            └── Patch（只改一个节点）──┐      │
                └──────────── 检查报告 ← L1 检查 ←─────┴──────┘
                                       │
                              PPTX 导出（DSL 语义 + layout 几何）
```

四个进程内模块（全部在本仓库 `docs/research/reference-code/`，合计约 1.4k 行 Python，无前端依赖）：

| 模块 | 职责 | 关键约束 |
|---|---|---|
| `core.py` | DSL→Typst 代码生成、编译、锚点提取、L1 检查、行级 diff、节点 patch | 一个节点必须编译成**恰好一行** |
| `typst-kit/comp.typ` | 组件库（9 个组件 + `comp()` 包装器） | 组件参数白名单，未知参数直接报错 |
| `pdftext.py` | 自产 PDF 的文本算子解析（不含第三方 PDF 库） | 只处理 Typst 自己产的 PDF |
| `bench.py` | 对抗基准：缺陷注入 + 模拟 VLM 坐标 | 用来证明"哪条检查有用、哪条是摆设" |

---

## 2. 数据模型

### 2.1 DSL（语义真源）

```json
{
  "meta": {"theme": "default", "colors": {"fg": "#1a1a1a", "bg": "#ffffff"}},
  "slides": [
    {"id": "s2", "nodes": [
      {"type": "section", "id": "s2.sec", "index": "01", "title": "问题与思路"},
      {"type": "card-grid", "id": "s2.cards", "columns": 3,
       "items": [{"title": "中间态可读", "body": "DSL 而非像素"}, ...]}
    ]}
  ]
}
```

- `id` 是**稳定身份**：圈选、协同、导出、diff 全部以它为准，而不是坐标或数组下标。
- 每个组件有**参数白名单**（`core.KIT_PARAMS`）。LLM 幻觉出的字段会被立刻拒绝，而不是被静默丢弃——后者是最难查的一类 bug。

### 2.2 编译产物

| 产物 | 内容 | 用途 |
|---|---|---|
| `deck.typ` | 生成源码，每节点一行 | 人可读、可 git diff |
| `layout-map.json` | `anchors[]`（x/y/w/h/slot/zoom）+ `page` + `line_map[]` + `shrinks[]` | 圈选命中、L1 检查、导出定位 |
| `page-N.png` | 144ppi 页面图 | 预览 / VLM 审阅 |
| `deck.pdf` | 同一次编译的 PDF | 文本算子回归（几何真值） |

---

## 3. 锚点协议（实测）

```typst
#let comp(id, cls, body, zoom: 1.0, stretch: false, geom: none,
         xat: none, yat: none, theme: default-theme) = context layout(slot => {
  let content = if type(body) == function { body(slot) } else { body }
  let m = if stretch { measure(block(width: slot.width, content)) } else { measure(content) }
  let p = here().position()
  let meta = (anchor_id: id, cls: cls, page: here().page(),
              x: ..., y: ..., w: m.width / 1pt, h: m.height / 1pt,
              slot_w: slot.width / 1pt, slot_h: slot.height / 1pt, ...)
  metadata(meta)
  if xat == none and yat == none { content }
  else { box(height: 0pt, place(dx: xat * 1pt - theme.margin-x,
                                dy: yat * 1pt - theme.margin-y)[#content]) }
})
```

### 3.1 四条实测得到的硬约束

| # | 约束 | 为什么 | 证据 |
|---|---|---|---|
| A1 | `context` 必须包住内容本身，不能前置 | 前置会把后续内容挤到 x=170.04 | agent-loop 探针 |
| A2 | 缩放不能包在 `comp` 外层 | `scale(150%)` 内的 `layout()` 返回缩放前坐标（x=-12 而非 0） | anchor 探针 |
| A3 | **`layout()` 只给宽不给高** | 槽位高度在 `layout` 容器里是 0；`stretch` 组件必须用 `measure(block(width: slot.width, …))` 才拿得到真实高 | `card-grid` 塌陷 bug |
| A4 | 自由定位必须给**页面绝对坐标** | `place(dx:)` 的 dx 是相对当前流位置的偏移，做不到"钉在页面 (56,44)"；必须先包一个 0 高 `box` 再 `place` | C7 重叠注入调试 |

> A4 是新加的：DSL 里写 `"x": 56, "y": 44`，编译时映射为组件的 `xat/yat`。这让"自由画布"和"流式排版"共用一个组件库——叠加、图章、标注都可以用同一套锚点。

### 3.2 槽位宽与自然宽的区别（踩过的坑）

`w` 是**内容自然宽**，`slot_w` 是**可用宽**。二者不等，本身就是信号：

- 流式组件 `w < slot_w` 正常（文字没排满）；
- **`w > slot_w × 1.05` 则必有超长不可断行内容**（长英文串、无标点长句）——这条判据不需要看渲染图，纯数值就能报（C4）。

---

## 4. 渲染管线（实测）

| 环节 | 实测数据 | 备注 |
|---|---|---|
| 冷编译 | 265 ms（单页 1280×720） | 首次含字体加载 |
| 热编译 | 99–119 ms（3 页） | 每页约 35 ms |
| SVG 输出 | 单页 `bytes`、多页 `list[bytes]`，`viewBox` 均为 `0 0 1280 720` | 不需要自己切页 |
| SVG 文本 | `<text>` = 0，`<foreignObject>` = 0，全为字形轮廓 | **SVG 不能做文本层** |
| PDF 文本 | `BT/ET/TJ/Tf/Tm` 齐全，字体带 `ToUnicode` | **导出的文本来源** |

**决策**：预览用 PNG（或 SVG 直接上网页），**导出走"DSL 给语义 + PDF 文本算子给几何"双轨**，不解析 SVG。草稿里"10–50 ms 毫秒级增量编译"的建议表述改为"热编译约 100 ms 量级"。

---

## 5. 导出路径（设计，已验证前置条件）

| 路径 | 文本 | 字号 | 位置 | 工程成本 | 结论 |
|---|---|---|---|---|---|
| A 官方 SVG DOM | ❌ | ❌ | 字形包围盒 | 低 | 只能做"图片化"导出 |
| B 官方 PDF 文本算子 | ✅ | ✅ | ✅ `Tm` | 中 | **几何来源** |
| C typst.ts 内部事件流 | 依版本 | 依版本 | ✅ | 高（版本脆弱） | 仅交叉校验 |
| D 自建 DSL 树 | ✅ 精确 | ✅ 声明值 | 由 anchor | 低 | **语义主源** |

合成规则：按 `anchor_id` 对齐，D 决定"这是标题/正文/表格"，B 决定"字体多大、落在哪"。文本被 PDF 拆成字形簇时，按 `TJ` 数组 + `Tm` 坐标重建行，再按 bbox 与锚点相交归属组件。

**公式三级兜底**：MiTeX 渲染（视觉最准）→ LaTeX→OMML 原生可编辑（`hugohe3/ppt-master` 的 `formula_compiler`，MIT，9 种表达式实测全通过）→ 高分辨率 PNG。MiTeX 原文始终写进 alt 文本。

---

## 6. 检查与自愈（本机可复现）

### 6.1 判据表

| 编号 | 判据 | 依据 | 严重度 | 误报风险 |
|---|---|---|---|---|
| C1 | 实测底部 > 版心下沿 + 0.5pt | PDF 字形外接框 | blocking | 低（外接框含下沉笔画，比框略大） |
| C2 | x/y 越出左上安全区 | 锚点坐标 | blocking | 低 |
| C3 | 任意 `*_size` / `size` < 10pt | DSL 参数，纯数值 | blocking | 无 |
| C4 | 自然宽 > 槽位宽 × 1.05 | 纯数值 | blocking | 低（几乎只有长串才触发） |
| C5 | x 不在 8pt 网格 | 锚点坐标 | info | 中（刻意错位的设计会误报） |
| C6 | 文字量 > 容量（卡片：卡高 × 行高 × 每行字数） | `card_fit` 统计 | warn | 中（中英文混排误差 ±20%） |
| C7 | 两框互相压住的面积占较小框 > 35% | 锚点矩形 | blocking | 中（刻意的叠放需标 `decor`） |
| C8 | 前景/背景对比度 < 4.5:1 | WCAG 公式 | warn | 无 |
| C10 | 单行右缘超出版心右界 | PDF 文本算子逐列右缘 | blocking | 低（紧贴右界的内容可能刚好擦线） |

> 判据分三层：**纯 DSL 数值（C3/C4）→ 锚点几何（C2/C7）→ PDF 字形实测（C1/C6）**。越往下越贵也越准，所以能上移就上移。

### 6.2 对抗基准结果（`reference-code/bench-report.md`）

| 注入缺陷 | 是否拦截 | 拦截方式 | 证据 |
|---|---|---|---|
| C1_overflow_bottom | ✅ | check | 底部 913.4pt 超过版心下沿 676.0pt |
| C3_font_too_small | ✅ | check | `size=7pt` < 10pt 下限 |
| C4_box_wider_than_column | ✅ | check | 自然宽 7903.8pt > 槽位 1168.0pt |
| C6_text_density | ✅ | check | 卡片内 601 字 vs 容量 350 字（172%） |
| C7_overlap | ✅ | check | 互叠占比 100% |
| C10_horizontal_overflow | ✅ | check | 实测宽 10155.4pt > 版心 1168.0pt |
| C8_contrast | ✅ | check | 对比度 1.61:1 |

**召回 7/7，合法 deck 0 误报。**

### 6.3 基准过程中发现的真实缺陷（这是最有价值的部分）

| # | 现象 | 根因 | 修法 |
|---|---|---|---|
| B1 | C10 一开始报不出卡片溢出 | `card-grid` 的 anchor 高在 `layout` 容器里塌成首行高，第 2 行起字形被当成孤儿 | 组件内包 `block(width: 100%)`；归属判定给网格**几何外延**而非声明框 |
| B2 | 三列卡片的正文全算到第 1 张卡 | PDF 会把同一基线的三段文字并成一个盒 | 按"盒左端落在哪个列槽"归属，再逐列取右缘 |
| B3 | 重叠检测对"一大框包一小框"完全失灵 | IoU 对嵌套不敏感（IoU=0.03） | 加"互叠面积 / 较小框面积"判据 |
| B4 | 密度检查永远不触发 | 卡高由内容撑时 `h` 永远等于内容高 | 卡片显式 `card_h` + 用"卡高能放几行"作容量 |
| B5 | 负面样例一多半构造错了 | bullets 内长串按 min-content 排成一行，先触发 C10 而非 C6 | 基准自身的构造规则写进注释，避免"假阴性"被误读为"检查失灵" |
| B6 | `x/y` 自由定位在 `measure` 里不可见 | `here().position()` 在 `place` 内不可靠 | 自由层坐标由调用方传入并直接写进 metadata |

> **经验**：检查器的价值不在"写了多少条规则"，而在"每条规则都被至少一个真实失败案例逼出来"。基准先写，规则后补，顺序反了会得到一堆永远不触发的摆设。

---

## 7. "只改一行"的最小修改证明

```python
line_map: [ {line_no: 7, anchor_id: "s2.cards", sha256: "9f3c…"}, … ]
diff_lines(old_map, new_map) → [ {anchor_id: "s2.cards", kind: "modified", line_no: 7} ]
```

- `sha256` 取节点 JSON 的规范化序列化（`sort_keys=True`），改一个空格也会变；
- 两步构建对比即可在 UI 上显示"本次只改动了第 7 行（卡片网格）"；
- 与"重生成整页"形成正面差异，答辩时应现场演示。

**边界**：只要有人手改了 `.typ`（进入 L3 自由模式），行号映射立即失效——产品上必须把 L3 标成"实验特性，失去锚点保证"。

---

## 8. 本地调试约定

- Windows 下 `PYTHONPATH` 用 `;` 分隔，路径含空格要加引号。
- `typst` 与 `pdftext` 在同一解释器里导入时，`PYTHONPATH` 必须同时含 typst-py 安装目录与 `reference-code/`，否则报 `No module named 'typst'`。
- 编译失败信息里 `unknown params [...] allowed = [...]` 是参数白名单在工作，不是 bug。
- demo 构建命令（本机验证）：

```bash
cd docs/research/reference-code
PYTHONPATH="<typst-py 安装目录>;<当前目录>" python core.py build example/demo.json out
# pages=4 anchors=7 issues=0 blocking=0
```

---

## 9. 风险与下一步

| 风险 | 影响 | 缓解 |
|---|---|---|
| 字体替换导致 PPT 换行错位 | 导出翻车 | 嵌字体 + 3–5% 余量 + 导出后回读比对 |
| `@preview` 包需要联网 | 离线演示失败 | 预置 `package_path`，构建期校验 |
| 低端平板跑 WASM 内存不足 | 移动端不可用 | 只渲染当前页 + 缩略图分页；服务端渲染兜底 |
| C6/C5 是启发式 | 误报打断流程 | 保持 warn/info 级别，由用户一键忽略 |
| 自由层（x/y）与流式混排 | 重叠判定变复杂 | 每个语义块一个 anchor；叠放层标 `decor` |
| 导出 P1 不依赖 LibreOffice | 回读校验缺环境 | P1 只比对 PDF 文本行位置（误差 > 2pt 判失败），像素级回读降为 P2 可选依赖 |

**下一步（按价值排序）**
1. 把 `layout-map` 的 `anchors` 做进圈选命中回归（30 次点击，目标 ≥95%）；**这是 P1 唯一不能延期的任务**；
2. PPTX 导出先做"文本 + 图片 + 表格"三类，回读比对用 PDF 文本行位置（误差 > 2pt 判失败），LibreOffice 像素回读降为可选；
3. C7/C5 之外补"图片变形"与"配色数量"两条规则；
4. 移动端只做 PWA + 局域网同步 + 提词三件事。

**不要做的三件事**（写完才发现诱惑很大，特此立规）：
- 不要在 P1 引入 CRDT。锚点 id 已是冲突的最小单位，字段级后写覆盖足够撑到决赛；
- 不要让 Agent 直接写 `.typ`。一旦开这个口，"可验证"的前提（schema 校验 + L1 检查）就形同虚设；
- 不要在检查器里加"AI 主观评分"。所有规则必须能给出具体证据（坐标、字号、对比度数值），否则误报无法归因。

---

## 附录 A：工具签名

| 函数 | 输入 → 输出 | 说明 |
|---|---|---|
| `dsl_to_typst(deck, kit_path)` | DSL → `(源码, line_map)` | 一个节点一行 |
| `compile_deck(deck, outdir, fmt, ppi)` | DSL → `BuildResult` | 产出 typ/png/pdf/layout-map |
| `check_layout(layout_map, deck)` | → `issues[]` | 每条含 code/severity/anchor_id/page/detail/suggestion |
| `diff_lines(old, new)` | → 变更节点列表 | "只改一行"的证据 |
| `patch_node(deck, anchor_id, **tweaks)` | → 新 deck | 最小修改，不经 LLM 重写整页 |
| `build_outline(layout_map, pdf)` | → 实测外接框 | PDF 字形归属组件 |

## 附录 B：组件清单（首版 9 个）

| 组件 | 关键参数 | 导出为 |
|---|---|---|
| `cover` | title, subtitle, authors, date | 标题文本框 + 副标题 |
| `section` | index, title, summary | 文本 + 装饰条 |
| `bullets` | items, size, gap, spacing, x, y | 文本框（带项目符号色块） |
| `card-grid` | items, columns, card_w, card_h, x, y | 圆角矩形 + 文本框 |
| `formula-box` | latex, caption | OMML / PNG |
| `code-panel` | code, lang | 等宽文本框 + 浅底 |
| `image-text` | src, caption, fit | 图片 + 文本框 |
| `timeline-flow` | steps | 形状 + 连接线 |
| `table` | header, rows | 原生 PPTX 表格 |

> 本文件是实现级细节。评审/答辩场景请读 [通俗版说明](plain-language.md)；方案全文见 [技术方案与实现指南](technical-guide.md)。
