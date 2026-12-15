// ============================================================================
// typst-kit/comp.typ — 锚点协议（Anchor Protocol）
// 本文件是本项目"Visual-to-Source"的地基：任何语义组件都必须经由 comp() 包裹，
// 才能在编译产物中留下可被 query 取回的几何锚点。
//
// 三条硬约束（均由本机实测得出，勿改）：
//   1. context 必须包住 body 本身 —— 若把 context 前置，会把后续内容推到 x=170。
//   2. 缩放不要在外面套 scale() —— scale 内 layout() 返回缩放前坐标（anchor 会偏）。
//      zoom 系数请通过 zoom 参数传入并写入 metadata，渲染层再还原。
//   3. 只为"语义块"打 anchor；装饰元素（徽标/底纹）用 cls: "decor"，不参与重叠检查。
// ============================================================================

#let KIT_VERSION = "0.1.0"

// 全局收缩记录：内容被自动缩小并非"编译通过"，必须显式暴露给检查层，
// 否则会静默产出"字小到看不清"的片子。slidekit/core.py 会把它转成 C9 警告。
#let shrink = state("shrink", ())
#let shrink-log() = shrink.value()

// ---------- 页面与主题 ----------
#let page-w = 1280pt   // 16:9，等于 13.333in × 96dpi
#let page-h = 720pt

#let default-theme = (
  fg: rgb("#1a1a1a"),
  bg: rgb("#ffffff"),
  accent: rgb("#2f5fd0"),
  muted: rgb("#6b7280"),
  gutter: 18pt,
  radius: 10pt,
  font-body: ("Source Han Sans SC", "Microsoft YaHei", "Arial"),
  font-mono: ("JetBrains Mono", "Consolas", "monospace"),
  size-title: 40pt,
  size-h2: 26pt,
  size-body: 18pt,
  size-small: 14pt,
  margin-x: 56pt,
  margin-y: 44pt,
)

#let setup(theme: default-theme, body) = {
  set page(width: page-w, height: page-h, margin: (x: 56pt, y: 44pt))
  set text(font: theme.font-body, size: theme.size-body, fill: theme.fg, lang: "zh")
  set par(leading: 0.62em, spacing: 1.1em)
  set heading(numbering: none)
  show heading.where(level: 1): it => block(below: 14pt)[
    #text(size: theme.size-title, weight: "bold", fill: theme.fg)[#it.body]
  ]
  show heading.where(level: 2): it => block(below: 10pt)[
    #text(size: theme.size-h2, weight: "bold", fill: theme.accent)[#it.body]
  ]
  body
}

// ---------- 核心：锚点包装器 ----------
// id     : 稳定标识，格式 "s{页}-{组件类}-{序号}"，例如 "s3.cardgrid-1"
// cls    : 组件类型名，与 DSL 的 type 字段一致
// zoom   : 该组件被整体缩放的系数（1 = 不缩放）
// stretch: 组件是否"撑满版心"（grid 用 1fr、block 用 width: 100% 等）
//          ★实测：measure() 测的是自然尺寸(max-content)，对 1fr / 100% 宽会塌陷成
//          36pt / 0pt。必须显式给一个确定宽度再测量，否则 w/h 是垃圾值。
// body 可以是 content，也可以是 function(slot) -> content。
// 用函数形式时组件能拿到版心尺寸做"等高卡片 / 按比例分栏"等布局，
// 这是唯一能让 stretch 组件的 w/h 与渲染结果一致的写法。
// geom : 子布局几何（可选）。只允许写纯数据（数字/字符串/数组）。
//        给卡片的"列数 + 单卡宽"，让文字层能按列判溢出；
//        不给也能跑，只是溢出检测退化成"整框宽"。
// xat / yat：把组件从文档流摘出、钉到页面坐标（pt，相对页面左上角）。
//   ★给的是"页面绝对坐标"，不是相对当前排版位置的偏移 —— 这正是 place(dx:) 做不到的
//   （place 的 dx 相对当前流位置，而她永远在页面左上起算）。实现上用 page.foreground 覆盖层。
#let comp(id, cls, body, zoom: 1.0, stretch: false, geom: none, xat: none, yat: none, theme: default-theme) = context layout(slot => {
  let content = if type(body) == function { body(slot) } else { body }
  let m = if stretch { measure(block(width: slot.width, content)) } else { measure(content) }
  let p = here().position()
  let meta = (
    anchor_id: id,
    cls: cls,
    page: here().page(),
    // 组件左上角：自由层用调用方给的页面坐标，流式层用 here()
    x: if xat == none { p.x / 1pt } else { xat },
    y: if yat == none { p.y / 1pt } else { yat },
    w: m.width / 1pt,        // 内容自然宽（stretch 时 = 版心宽）
    h: m.height / 1pt,       // 内容自然高
    slot_w: slot.width / 1pt,  // 可用槽位宽（含 margin 后的版心）
    slot_h: slot.height / 1pt,
    zoom: zoom,
    stretch: stretch,
    kit: KIT_VERSION,
  )
  if geom != none {
    for (k, v) in geom { meta.insert(k, v) }
  }
  metadata(meta)
  if xat == none and yat == none {
    content
  } else {
    // 自由层：绝对定位。坐标基准 = 内容区左上角（页面左上 + margin），
    // 所以这里把 margin 扣掉。外面包一个 0 高 block，保证 place 不占流式空间。
    box(height: 0pt, place(
      dx: xat * 1pt - theme.margin-x,
      dy: yat * 1pt - theme.margin-y,
    )[#content])
  }
})

// ---------- 装饰元素（不参与重叠/越界检查） ----------
#let decor(id, body) = comp(id, "decor", body)

// ---------- 8 个首版组件的参考实现（最小可用） ----------
#let cover(id, title: "", subtitle: "", authors: (), date: "", theme: default-theme) = comp(id, "cover", {
  v(120pt)
  text(size: 52pt, weight: "bold")[#title]
  v(10pt)
  if subtitle != "" { text(size: 24pt, fill: theme.muted)[#subtitle] }
  v(28pt)
  if authors.len() > 0 { text(size: 16pt)[#authors.join(" · ")] }
  if date != "" { text(size: 14pt, fill: theme.muted)[#date] }
})

#let section(id, index: none, title: "", summary: "") = comp(id, "section", {
  v(180pt)
  // index 与标题同一段落基线上排，避免不同字高导致的错位
  if index != none {
    text(size: 18pt, fill: default-theme.accent)[#index]
    h(12pt)
    v(8pt, weak: true)
  }
  text(size: 44pt, weight: "bold")[#title]
  if summary != "" { v(12pt); text(size: 18pt, fill: default-theme.muted)[#summary] }
})

#let bullets(id, items: (), gap: 9pt, size: none, spacing: 1.1em, xat: none, yat: none, theme: default-theme) = comp(id, "bullets", xat: xat, yat: yat, theme: theme, {
  // spacing 与 gap 不同：gap 是每个 block 的 below，在 measure() 里会被裁掉；
  // spacing 是真实段落间距，可为负 —— 用来做"刻意重叠"的回归样例。
  // DSL 里数字是裸数，Typst 侧统一补 pt（避免 "expected length, found integer"）
  let g = if type(gap) == int or type(gap) == float { gap * 1pt } else { gap }
  let sp = if type(spacing) == int or type(spacing) == float { spacing * 1pt } else { spacing }
  let sz = if type(size) == int or type(size) == float { size * 1pt } else { size }
  set par(spacing: sp, leading: 0.62em)
  for it in items [
    #block(below: g)[
      #box(width: 8pt, height: 8pt, radius: 4pt, fill: theme.accent, baseline: 40%)
      #h(10pt) #if sz != none { text(size: sz)[#it] } else { it }
    ]
  ]
})

// 卡片网格：columns 2..4
#let card-grid(id, items: (), columns: 3, card_w: auto, card_h: auto, theme: default-theme) = context layout(slot => {
  let n = calc.clamp(columns, 2, 4)
  // card_w 只用于注入重叠等坏布局做验收，默认 auto = 均分槽位
  let cw = if card_w == auto { (slot.width - theme.gutter * (n - 1)) / n } else { card_w * 1pt }
  // geom 里带 grid_w（槽位总宽）：文字层要按"本网格左缘 + 第几列 × 卡宽"判溢出，
  // 而 anchor 的 w 只到最后一张卡右缘（不含右侧 gutter），不能拿来算列数。
  comp(id, "card-grid", stretch: true,
    geom: (cols: n, card_w: cw / 1pt, grid_w: slot.width / 1pt,
           rows: calc.max(1, calc.ceil(items.len() / n)),
           inset: 14, gutter: theme.gutter / 1pt),
    slot => {
      // 先量出最高的卡片，再统一高度 —— 避免 height: 100%（在 measure 里会塌成 0）
      let hh = if card_h != auto { card_h * 1pt } else { calc.max(..items.map(it => measure(block(width: cw, inset: 14pt)[
        #text(size: 20pt, weight: "bold")[#it.at("title", default: "")] #v(6pt) #text(size: theme.size-body - 2pt)[#it.at("body", default: "")]
      ]).height)) }
      // ★容器必须用 block(width: slot.width) 包住：context layout 的 slot 高度是 0
      //   （Typst 语义：layout(container) 只给宽度、高度按需），于是 anchor.h 只剩
      //   "最后一行之前的行间距"。文字层按 anchor 框归属字形时，第 2 行起的卡片正文
      //   全被判成孤儿 → C10 溢出永远报不出来。包一层 block 后 h 为真实总高。
      block(width: 100%)[
        #grid(
          columns: (cw,) * n,
          gutter: theme.gutter,
          ..items.map(it => block(
            radius: theme.radius, inset: 14pt,
            fill: theme.bg, stroke: 0.8pt + luma(200),
            height: hh, width: cw,
          )[
            #text(size: 20pt, weight: "bold", fill: theme.accent)[#it.at("title", default: "")]
            #v(6pt)
            #text(size: theme.size-body - 2pt)[#it.at("body", default: "")]
          ]),
        )
      ]
    })
})

// 公式框（三级兜底：mitex → OMML → PNG，见方案 §4.5）
// 注意：latex 必须是 Typst 数学语法，**不要**带 $ ... $ 定界符（带了会当字面量渲染）。
#let formula-box(id, latex: "", caption: "", theme: default-theme) = comp(id, "formula-box", stretch: true, slot => {
  block(
    width: 100%, radius: theme.radius, inset: 14pt,
    fill: rgb(47, 95, 208, 6%), stroke: 0.8pt + rgb(47, 95, 208, 30%),
  )[
    #if latex != "" {
      // 宽度兜底：公式过宽时整体缩小到版心内（横向溢出无法被 y 轴检查发现）
      context {
        let m = measure($ #latex $)
        // 外框 inset 14pt × 2，再留 8pt 安全边；可用宽取版心（公式框总是撑满版心）
        let avail-w = slot.width - 36pt
        let k = calc.min(1.0, avail-w / calc.max(m.width, 1pt))
        if k < 1.0 { shrink.update(v => v + ((id: id, k: k),)) }
        align(center, scale(x: k * 100%, y: k * 100%, origin: top + center)[$ #latex $])
      }
    }
    #if caption != "" { v(6pt); align(center)[#text(size: 13pt, fill: theme.muted)[#caption]] }
  ]
})

// 代码面板
#let code-panel(id, code: "", lang: "", theme: default-theme) = comp(id, "code-panel", stretch: true, {
  block(width: 100%, radius: 6pt, inset: 12pt, fill: rgb("#f5f6f8"), stroke: 0.6pt + luma(220))[
    #text(font: theme.font-mono, size: 14pt, fill: rgb("#24292f"))[#raw(code, lang: if lang == "" { none } else { lang }, block: false)]
  ]
})

// 图片 + 说明
#let image-text(id, src, caption: "", fit: "contain") = comp(id, "image-text", stretch: true, {
  block(width: 100%)[
    #image(src, width: 100%, fit: fit)
    #if caption != "" { v(4pt); text(size: 13pt, fill: default-theme.muted)[#caption] }
  ]
})

// 时间轴/流程（cetz 可选，这里给不依赖 cetz 的降级版）
#let timeline-flow(id, steps: (), theme: default-theme) = comp(id, "timeline-flow", {
  grid(
    columns: (1fr,) * steps.len(),
    gutter: 8pt,
    ..steps.enumerate().map(((i, s)) => block(radius: theme.radius, inset: 12pt, fill: rgb(47, 95, 208, 8%))[
      #text(size: 15pt, weight: "bold", fill: theme.accent)[#(i + 1)]
      #v(4pt)
      #text(size: 14pt)[#s]
    ]),
  )
})

// 原生表格（导出到 PPTX 可成为真表格）
#let table-block(id, header: (), rows: (), theme: default-theme) = comp(id, "table", stretch: true, slot => {
  // 显式均分列宽：Typst 原生 table 只按内容定宽，长内容会横向溢出到页面外
  let n = calc.max(header.len(), 1)
  table(
    columns: (slot.width / n,) * n,
    inset: 8pt,
    stroke: 0.5pt + luma(200),
    fill: (_, y) => if y == 0 { rgb(47, 95, 208, 10%) },
    table.header(..header.map(h => text(weight: "bold")[#h])),
    ..rows.flatten().map(c => [#c]),
  )
})
