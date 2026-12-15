# L1 确定性检查 · 对抗基准报告

> 生成方式：`cd docs/research/reference-code && python bench.py --out bench-report.md`（无需 Office、无需联网）。
> 本报告是 §6.1.2 的原始数据。**Part 2 是正式结论；Part 1 是玩具级误差模拟，只用于估计"为什么必须自建锚点"，不进入任何对外主张。**
> （2026-12-16 在新仓库 `docs/research/reference-code/` 位置重跑复现，结果与迁移前一致。）

## Part 1 — VLM 自报坐标 vs Typst 真值（模拟数据，非结论）

误差模型（simulate_vlm_boxes，偏乐观假设）：中心高斯 σ=14pt、宽高 ±15%、漏检 12%。真实 VLM 输出需在 P2 替换校准。

- 真值框数：7，模型报框：5，漏检：2
- 平均 IoU（全体）：0.412
- 平均 IoU（匹配上）：0.577
- 平均中心偏移：105.8 pt（方案目标 ≤2pt）
- IoU ≥ 0.5 的框：3/7
- 中心偏移 ≤ 2pt 的框：0/7

| anchor | IoU | 中心偏移(pt) |
|---|---|---|
| s1.cover | 0.79 | 20.3 |
| s2.sec | 0.82 | 16.7 |
| s2.cards | 0.29 | 80.2 |
| s3.f1 | 0.19 | 404.6 |
| s3.t1 | 0.80 | 7.2 |
| s4.sec | 0.00 | — |
| s4.cards | 0.00 | — |

## Part 2 — 缺陷注入召回

| 注入缺陷 | 是否拦截 | 拦截方式 | 严重度 | 证据 |
|---|---|---|---|---|
| C1_overflow_bottom | ✅ | check | blocking | 底部 913.4pt 超过版心下沿 676.0pt（超出 237.4pt） |
| C7_overlap | ✅ | check | blocking | 与 s1.a 重叠 IoU=0.03、互叠占比 100% |
| C6_text_density | ✅ | check | warn | 卡片内文字 601 字 vs 容量 ~350 字（每卡 5 行 × 35 字/行 × 2 卡），占用率 172% |
| C10_horizontal_overflow | ✅ | check | blocking | 内容实测宽 10155.4pt > 版心 1168.0pt，会横向冲出页面 |
| C3_font_too_small | ✅ | check | blocking | size=7pt < 10pt 下限 |
| C4_box_wider_than_column | ✅ | check | blocking | 组件自然宽 7903.8pt > 槽位宽 1168.0pt（多出 6735.8pt），内部必有不可断行内容 |
| C8_contrast | ✅ | check | warn | 正文对比度 1.61:1 < WCAG AA 4.5:1 |

召回率：7/7 = 100%

**已知检测盲区（必须记住）**：
1. **重叠检测依赖锚点** —— 若两个组件被合并进同一个 anchor（如把整页塞进一个 comp），C7 完全失效。CONVENTIONS 因此强制「一个语义块一个 anchor」。
2. **C6 是启发式** —— 中文宽度≈1 字宽、英文/数字≈0.5 字宽的假设在混排时误差可达 ±20%；卡片已改用 PDF 实测行高（card_fit），普通段落仍是估算。
3. **C10 归因依赖框宽** —— 若长串恰好被工具拆进多个 block，可能报成 C1 而非 C10；两者的修复动作不同，UI 上需同时展示两条 issue 让人判断。
