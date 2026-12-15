#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
slidekit/bench.py — L1 确定性检查的对抗基准。

第 1 部分（模拟数据，**不是结论**）：模拟"VLM 自报框"（只看图、自己估 bbox）vs Typst 真值。
    —— 仅用于示意"让模型猜坐标"为什么不可靠，从而解释为什么要走 comp() 锚点。
    注意：这是玩具级误差模型（中心高斯偏移 + 宽高扰动 + 漏检），**不进入任何对外主张**；
    真实 VLM 输出需在 P2 用真实标注替换校准。Part 2 才是正式结论。

第 2 部分：向合法 deck 注入 N 类结构性缺陷，看 checks.py 召回/精确率。
    —— 用来论证检查层的价值与"AI 生成单步成功率"的下限。

运行：
    python bench.py --out bench-report.md
"""
from __future__ import annotations

import json
import math
import random
import sys
import os

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)


# --------------------------------------------------------------------------- #
# Part 1. VLM 自报框 vs Typst 真值
# --------------------------------------------------------------------------- #

def iou(a: dict, b: dict) -> float:
    x1, y1 = max(a["x"], b["x"]), max(a["y"], b["y"])
    x2 = min(a["x"] + a["w"], b["x"] + b["w"])
    y2 = min(a["y"] + a["h"], b["y"] + b["h"])
    if x2 <= x1 or y2 <= y1:
        return 0.0
    inter = (x2 - x1) * (y2 - y1)
    return inter / (a["w"] * a["h"] + b["w"] * b["h"] - inter)


def center_dist(a: dict, b: dict) -> float:
    ax, ay = a["x"] + a["w"] / 2, a["y"] + a["h"] / 2
    bx, by = b["x"] + b["w"] / 2, b["y"] + b["h"] / 2
    return math.hypot(ax - bx, ay - by)


def simulate_vlm_boxes(truth: list[dict], seed: int = 7, noise_pt: float = 14.0,
                       miss_rate: float = 0.12) -> dict:
    """用"人类/VLM 量图估计"的典型误差分布模拟模型输出。

    误差模型（经验值，见方案 §6.3 的假设，需在 P2 用真实 VLM 输出替换）：
      - 中心点高斯偏移 sigma = noise_pt (pt)
      - 宽高按 ±15% 的相对误差扰动
      - 以 miss_rate 概率整块漏检
    这个模型是**偏乐观**的：它假设模型能完美识别"有几个框"。
    """
    rng = random.Random(seed)
    out = {"boxes": [], "missed": 0}
    for t in truth:
        if rng.random() < miss_rate:
            out["missed"] += 1
            continue
        dx, dy = rng.gauss(0, noise_pt), rng.gauss(0, noise_pt)
        w = t["w"] * rng.uniform(0.85, 1.15)
        h = t["h"] * rng.uniform(0.85, 1.15)
        out["boxes"].append({
            "x": t["x"] + dx + (t["w"] - w) / 2,
            "y": t["y"] + dy + (t["h"] - h) / 2,
            "w": w, "h": h,
        })
    return out


def eval_part1(deck: dict, build_dir: str = "_bench_build") -> dict:
    import core  # 本地模块

    r = core.compile_deck(deck, build_dir)
    truth = [a for a in r.layout_map["anchors"] if a["cls"] != "decor"]
    sim = simulate_vlm_boxes(truth)
    preds = sim["boxes"]

    # 贪心一对一匹配
    used = set()
    rows = []
    for t in truth:
        best, best_iou = None, 0.0
        for i, p in enumerate(preds):
            if i in used:
                continue
            v = iou(t, p)
            if v > best_iou:
                best, best_iou = i, v
        if best is not None:
            used.add(best)
            rows.append(dict(anchor=t["anchor_id"], iou=best_iou,
                             center_delta_pt=center_dist(t, preds[best])))
        else:
            rows.append(dict(anchor=t["anchor_id"], iou=0.0, center_delta_pt=float("nan")))

    matched = [x for x in rows if x["iou"] > 0]
    return {
        "n_truth": len(truth),
        "n_pred": len(preds),
        "n_missed": sim["missed"],
        "mean_iou": sum(x["iou"] for x in rows) / max(len(rows), 1),
        "mean_iou_matched": (sum(x["iou"] for x in matched) / len(matched)) if matched else 0.0,
        "mean_center_delta_pt": (sum(x["center_delta_pt"] for x in matched) / len(matched))
                                if matched else float("nan"),
        "n_iou_above_0.5": sum(1 for x in matched if x["iou"] >= 0.5),
        "n_center_delta_le_2pt": sum(1 for x in matched if x["center_delta_pt"] <= 2.0),
        "rows": rows,
    }


# --------------------------------------------------------------------------- #
# Part 2. 缺陷注入 → 检查层召回
# --------------------------------------------------------------------------- #

def _mutant_overflow() -> dict:
    """塞入一份超长 bullets，必然底部溢出。"""
    return {
        "meta": {"theme": "default"},
        "slides": [{"id": "s1", "nodes": [
            {"type": "section", "id": "s1.sec", "title": "溢出测试"},
            {"type": "bullets", "id": "s1.b", "items": [f"第 {i} 条很长的要点，用来把版心撑爆，"
                                                        f"确保内容超过 632pt 的版心高度" for i in range(1, 26)]},
        ]}],
    }


def _mutant_overlap() -> dict:
    """两个组件真正叠在一起 —— 用 x/y 显式定位（组件库必须支持"自由层"）。

    ★经验教训：普通流式组件不可能重叠（Typst 排版只会往下走），
    负 spacing 也只是把下一个块往上提，锚点矩形照样不相交。
    能制造重叠的只有：显式 place 定位 / 网格里塞进比格子更宽的内容。
    这里用 bullets 的 x/y 覆盖参数把第二个块挪到第一个块上面。
    """
    return {
        "meta": {"theme": "default", "layout_debug_sizes": True},
        "slides": [{"id": "s1", "nodes": [
            {"type": "bullets", "id": "s1.a", "size": 40,
             "items": ["A 模块第一行", "A 模块第二行", "A 模块第三行"]},
            {"type": "bullets", "id": "s1.b", "items": ["B 模块第一行", "B 模块第二行"],
             "x": 56, "y": 44},
        ]}],
    }


def _mutant_density() -> dict:
    """文字挤爆但没越界：固定卡高的卡片里塞入大量需要折行的正文。

    ★经验教训（都值得写进文档）：
    1. bullets 的单行内容在 Typst 里按 min-content 排版，长句子会摊成一行并先触发 C10；
       要让它折行必须给确定的可用宽度。所以 C6 的可控注入点是 card-grid。
    2. card_h 必须显式给：卡高由内容撑时，h 永远等于内容高，"密度"无从谈起。
    3. 光有卡还不够 —— 若给大的 max-height，文字在卡里照样能往下长。要制造
       "写得比放得下多"，要么裁切、要么按卡高与字高估算行容量。
       本实现的 C6 采用后者（见 core.check_layout 的 C6 段）。
    """
    para = "本届大赛要求作品面向移动终端，并具备完整的演示文稿编辑与协同能力。"
    return {
        "meta": {"theme": "default"},
        "slides": [{"id": "s1", "nodes": [
            {"type": "card-grid", "id": "s1.c", "columns": 2, "card_h": 140,
             "items": [{"title": "A", "body": para * 9},
                       {"title": "B", "body": para * 9}]},
        ]}],
    }


def _mutant_small_font() -> dict:
    """字号 7pt < 10pt 下限。★C3 是按 DSL 参数判的纯数值检查，不看渲染。"""
    return {
        "meta": {"theme": "default"},
        "slides": [{"id": "s1", "nodes": [
            {"type": "bullets", "id": "s1.b", "size": 7, "items": ["字号违规"]}, {"type": "bullets", "id": "s1.c", "size": 7, "items": ["另一个小字号节点"]},
        ]}],
    }


def _mutant_stretch_collapse() -> dict:
    """stretch 组件没给 stretch: true —— 包围盒会塌成 0/36pt（C3）。"""
    return {
        "meta": {"theme": "default"},
        "slides": [{"id": "s1", "nodes": [
            {"type": "card-grid", "id": "s1.c", "_force_nostretch": True,
             "items": [{"title": "A", "body": "a"}, {"title": "B", "body": "b"}]},
        ]}],
    }


def _mutant_contrast() -> dict:
    return {
        "meta": {"theme": "default", "colors": {"fg": "#cccccc", "bg": "#ffffff"}},
        "slides": [{"id": "s1", "nodes": [{"type": "bullets", "id": "s1.b", "items": ["低对比"]}]}],
    }


def _mutant_wider_box() -> dict:
    """stretch 组件里塞超长不可断行串 → 盒子被撑得比槽位还宽（C4 几何判据）。"""
    return {
        "meta": {"theme": "default"},
        "slides": [{"id": "s1", "nodes": [
            {"type": "bullets", "id": "s1.b", "size": 14,
             "items": ["A" * 800]},
        ]}],
    }


def _mutant_horizontal() -> dict:
    """超长不可断行内容（无空格/无标点），必然横向冲出页面。"""
    return {
        "meta": {"theme": "default"},
        "slides": [{"id": "s1", "nodes": [
            {"type": "bullets", "id": "s1.b", "items": ["A" * 800]},
        ]}],
    }


MUTANTS = {
    "C1_overflow_bottom": _mutant_overflow,
    "C7_overlap": _mutant_overlap,
    "C6_text_density": _mutant_density,
    "C10_horizontal_overflow": _mutant_horizontal,
    "C3_font_too_small": _mutant_small_font,
    "C4_box_wider_than_column": _mutant_wider_box,
    "C8_contrast": _mutant_contrast,
}


def eval_part2(build_prefix: str = "_bench_mut") -> dict:
    import core

    results = {}
    for code, fn in MUTANTS.items():
        deck = fn()
        try:
            r = core.compile_deck(deck, f"{build_prefix}_{code}")
            issues = core.check_layout(r.layout_map, deck)
        except Exception as e:  # 编译失败也算"被拦截"
            results[code] = {"injected": True, "caught": True, "via": "compile_error",
                             "detail": str(e).split("\n")[0][:120]}
            continue
        hit = [i for i in issues if i["code"] == code]
        results[code] = {
            "injected": True,
            "caught": bool(hit),
            "via": "check" if hit else None,
            "severity": hit[0]["severity"] if hit else None,
            "detail": hit[0]["detail"][:160] if hit else None,
            "all_codes": sorted({i["code"] for i in issues}),
        }
    return results


# --------------------------------------------------------------------------- #
# 报告
# --------------------------------------------------------------------------- #

def main(argv: list[str]) -> int:
    out = "bench-report.md"
    if "--out" in argv:
        out = argv[argv.index("--out") + 1]

    demo = json.load(open(os.path.join(HERE, "example", "demo.json"), encoding="utf-8"))
    p1 = eval_part1(demo)
    p2 = eval_part2()

    lines = ["# L1 确定性检查 · 对抗基准报告", ""]
    lines += [
        "## Part 1 — VLM 自报坐标 vs Typst 真值（模拟数据，非结论）",
        "",
        "误差模型（simulate_vlm_boxes，偏乐观假设）：中心高斯 σ=14pt、宽高 ±15%、"
        "漏检 12%。真实 VLM 输出需在 P2 替换校准。",
        "",
        f"- 真值框数：{p1['n_truth']}，模型报框：{p1['n_pred']}，漏检：{p1['n_missed']}",
        f"- 平均 IoU（全体）：{p1['mean_iou']:.3f}",
        f"- 平均 IoU（匹配上）：{p1['mean_iou_matched']:.3f}",
        f"- 平均中心偏移：{p1['mean_center_delta_pt']:.1f} pt（方案目标 ≤2pt）",
        f"- IoU ≥ 0.5 的框：{p1['n_iou_above_0.5']}/{p1['n_truth']}",
        f"- 中心偏移 ≤ 2pt 的框：{p1['n_center_delta_le_2pt']}/{p1['n_truth']}",
        "",
        "| anchor | IoU | 中心偏移(pt) |",
        "|---|---|---|",
    ]
    for r in p1["rows"]:
        cd = "—" if math.isnan(r["center_delta_pt"]) else f"{r['center_delta_pt']:.1f}"
        lines.append(f"| {r['anchor']} | {r['iou']:.2f} | {cd} |")
    lines.append("")

    lines += [
        "## Part 2 — 缺陷注入召回",
        "",
        "| 注入缺陷 | 是否拦截 | 拦截方式 | 严重度 | 证据 |",
        "|---|---|---|---|---|",
    ]
    caught = 0
    for code, r in p2.items():
        caught += int(r["caught"])
        lines.append(
            f"| {code} | {'✅' if r['caught'] else '❌'} | {r.get('via') or '—'} | "
            f"{r.get('severity') or '—'} | {(r.get('detail') or '')[:70]} |"
        )
    lines += ["", f"召回率：{caught}/{len(p2)} = {caught / len(p2):.0%}", ""]
    lines += [
        "**已知检测盲区（必须记住）**：",
        "1. **重叠检测依赖锚点** —— 若两个组件被合并进同一个 anchor（如把整页塞进一个 comp），"
        "C7 完全失效。CONVENTIONS 因此强制「一个语义块一个 anchor」。",
        "2. **C6 是启发式** —— 中文宽度≈1 字宽、英文/数字≈0.5 字宽的假设在混排时误差可达 ±20%；"
        "卡片已改用 PDF 实测行高（card_fit），普通段落仍是估算。",
        "3. **C10 归因依赖框宽** —— 若长串恰好被工具拆进多个 block，可能报成 C1 而非 C10；"
        "两者的修复动作不同，UI 上需同时展示两条 issue 让人判断。",
        "",
    ]

    with open(out, "w", encoding="utf-8") as f:
        f.write("\n".join(lines))
    sys.stdout.write(f"written {out}\n")
    sys.stdout.write("\n".join(lines[:40]) + "\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
