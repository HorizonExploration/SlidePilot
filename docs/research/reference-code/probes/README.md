# probes — 可一键复跑的事实探针

| 文件 | 验证什么 | 期望输出（本机 typst-py 0.12.0） |
|---|---|---|
| `probe10_textlayer.py` | 官方 SVG 输出无文本层；PDF 内容流含文本算子与 ToUnicode | `{"pdf_bytes":17118,"BT":30,"ET":30,"TJ":30,"Tj":0,"Tf":12,"Tm":30,"has_tounicode":true,"svg_text_elems":0,"svg_foreignobject":0,"svg_symbol_use":83}` |

## 运行

```powershell
$env:PYTHONPATH = "<删除 typst-py 的目录>"
python docs/research/reference-code/probes/probe10_textlayer.py
```

- 需要 Python 3.10+ 与 `typst-py`（本机用 0.12.0；新版 API 兼容，但 SVG/PDF 内部结构可能随版本变化，数字以本机版本为准）。
- 脚本自带 `v_one.typ`（一页含标题/正文/加粗/斜体/公式），直接读写自身目录，无需外部文件。
- 探针对应主文档 §3.1 的事实表 F3–F6；更完整的运行时实测（编译时延、能力矩阵、锚点协议）见主文档 §3 与 §4。
