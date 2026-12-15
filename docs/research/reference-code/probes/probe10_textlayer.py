#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""复跑 §3.2 的 PDF 事实：SVG 无文本、PDF 文本算子与 ToUnicode。"""
import json, os, re, zlib
HERE = os.path.dirname(os.path.abspath(__file__))
os.chdir(HERE)
import typst

PAGE = "#set page(width: 1280pt, height: 720pt, margin: 0pt)\n#set text(size: 28pt)\n"
SRC = PAGE + '= 标题 Title\n正文 body text 34% #strong[加粗] #emph[斜体]\n$ sum_(i=1)^n i^2 = (n(n+1)(2n+1))/6 $\n'
with open(os.path.join(HERE, "v_one.typ"), "w", encoding="utf-8") as f:
    f.write(SRC)
pdf = typst.compile("v_one.typ", format="pdf", root=HERE)

OUT = {"pdf_bytes": len(pdf)}
streams = []
for m in re.finditer(rb"stream\r?\n", pdf):
    start = m.end()
    end = pdf.find(b"endstream", start)
    if end < 0:
        continue
    raw = pdf[start:end]
    try:
        streams.append(zlib.decompress(raw))
    except Exception:
        streams.append(raw)
txt = b"\n".join(streams).decode("latin-1", "replace")
for k in ("BT", "ET", "TJ", "Tj", "Tf", "Tm"):
    OUT[k] = len(re.findall(r"\b" + k + r"\b", txt))
OUT["has_tounicode"] = b"ToUnicode" in pdf

svg = typst.compile("v_one.typ", format="svg", root=HERE).decode("utf-8", "replace")
OUT["svg_text_elems"] = len(re.findall(r"<text[\s>]", svg))
OUT["svg_foreignobject"] = len(re.findall(r"<foreignObject", svg))
OUT["svg_symbol_use"] = len(re.findall(r"<symbol", svg)) + len(re.findall(r"<use", svg))
print(json.dumps(OUT, ensure_ascii=False, indent=1))
