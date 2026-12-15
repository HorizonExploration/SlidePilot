"""
pdftext.py v3：显式 CTM 栈 + TJ 累计位移 + /Widths 字宽 + 文本呈现矩阵(Tm)方向修正。

本机实测到的四个坑：
  1. Typst 页面内容流首行是 `1 0 0 -1 0 720 cm`（翻转坐标系），
     之后每段文字用**绝对定位**的 Tm，且 Tm 的第二行是 `1 0 0 -1 0 <y>`。
     → 必须在每个 BT 处重置 text matrix，并把 Tm 与当前 CTM 相乘；
       忽略这一步，所有 y 都是"从页面底部量"，包围盒全错位。
  2. 一行文字被切成多个 `[(..) n (..)] TJ`，x 必须累加 TJ 里的位移量。
  3. 字宽要从 /Widths 查（单位 1/1000 em），否则宽度是瞎猜的。
  4. 坐标系方向由 Tm 的 d 分量决定（-1 = 正常字行），用它把字形框落到基线下方。
"""
from __future__ import annotations

import re
import zlib

OBJ_RE = re.compile(rb"(\d+)\s+(\d+)\s+obj\b(.*?)endobj", re.S)
STREAM_RE = re.compile(rb"stream\r?\n(.*?)\r?\n?endstream", re.S)
WIDTHS_RE = re.compile(rb"/Widths\s*\[([^\]]*)\]")
FONT_RES_RE = re.compile(rb"/Font\s*<<(.*?)>>", re.S)
FONTREF_RE = re.compile(rb"/(F\d+)\s+(\d+)\s+0\s+R")
TOKEN_RE = re.compile(
    rb"(-?\d*\.?\d+)|"
    rb"(\[|\])|"
    rb"(\((?:\\.|[^\\)])*\))|"
    rb"(<[0-9A-Fa-f\s]*>)|"
    rb"/([A-Za-z0-9]+)|"
    rb"([A-Za-z'\"*]+)"
)


def _objects(pdf: bytes) -> dict[int, bytes]:
    return {int(m.group(1)): m.group(3) for m in OBJ_RE.finditer(pdf)}


def _stream_of(obj: bytes) -> bytes | None:
    m = STREAM_RE.search(obj)
    if not m:
        return None
    try:
        return zlib.decompress(m.group(1))
    except zlib.error:
        return None


W_RE = re.compile(rb"/W\s*\[([^\]]*)\]")


def _parse_w_array(raw: bytes) -> dict[int, float]:
    """解析 CIDFont 的 /W 数组。两种合法形式：

        c [w1 w2 ...]       c 起连续若干 CID 的宽度
        cFirst cLast w      cFirst..cLast 共用同一宽度

    ★坑 1：裸数字按固定三连组解析，会在 `c [ ... ]` 之后把后面的
      `cFirst cLast w` 错位成 `[w, cFirst, cLast]`。
    ★坑 2：区间形式必须**成对**消费——只吞 3 个数不够，`4 4 493.6 5 5 414`
      这种连续区间会越错越远，宽度表整体漂移（实测第三个卡片文字被算成
      830pt 宽，造出假的横向溢出）。
    ★坑 3：解析完必须校验；整数不能当 CID（CID 恒非负）、宽度不可能上千。
      校验不过就返回空表，让上层走 /DW 兜底，宁可达不到精度也不出假溢出。
    """
    toks = re.findall(rb"\[|\]|-?\d*\.?\d+", raw)
    out: dict[int, float] = {}
    i = 0
    ok = True
    while i < len(toks):
        t = toks[i]
        if t in (b"[", b"]"):
            i += 1
            continue
        cid = int(float(t))
        if not (0 <= cid <= 65535):
            ok = False
            break
        if i + 1 < len(toks) and toks[i + 1] == b"[":
            j = i + 2
            k = 0
            while j < len(toks) and toks[j] != b"]":
                w = float(toks[j])
                if not (0 <= w <= 10000):
                    ok = False
                    break
                out[cid + k] = w
                k += 1
                j += 1
            if not ok or j >= len(toks):
                ok = False
                break
            i = j + 1
            continue
        if i + 2 < len(toks):
            c1 = int(float(toks[i + 1]))
            w = float(toks[i + 2])
            if not (0 <= w <= 10000) or not (cid <= c1 <= 65535):
                ok = False
                break
            for c in range(cid, c1 + 1):
                out[c] = w
            i += 3
            continue
        ok = False
        break
    return out if ok else {}


def _glyph_widths(fobj: bytes, objs: dict[int, bytes]) -> list[float]:
    """单字节字体看 /Widths，CID 字体（中文 Type0）看后代字体 /W。"""
    wm = WIDTHS_RE.search(fobj)
    if wm:
        vals = [float(v) for v in re.findall(rb"-?\d*\.?\d+", wm.group(1))]
        if vals:
            return vals
    d = re.search(rb"/DescendantFonts\s*\[\s*(\d+)\s+0\s+R", fobj)
    if d:
        dobj = objs.get(int(d.group(1)), b"")
        w = W_RE.search(dobj)
        if w:
            table = _parse_w_array(w.group(1))
            if table:
                n = max(table) + 1
                arr = [0.0] * n
                for cid, wd in table.items():
                    if cid < n:
                        arr[cid] = wd
                return arr
        dw = re.search(rb"/DW\s+(\d+)", dobj)
        if dw:
            return [float(dw.group(1))]
    return []


def _font_widths(objs: dict[int, bytes]) -> dict[str, list[float]]:
    out: dict[str, list[float]] = {}
    for obj in objs.values():
        m = FONT_RES_RE.search(obj)
        if not m:
            continue
        for ref in FONTREF_RE.finditer(m.group(1)):
            name, num = ref.group(1).decode(), int(ref.group(2))
            fobj = objs.get(num, b"")
            wm = WIDTHS_RE.search(fobj)
            vals = _glyph_widths(fobj, objs)
            if vals:
                out[name] = vals
    return out


def _page_contents(pdf: bytes, objs: dict[int, bytes]) -> list[bytes]:
    pages = []
    for num in sorted(objs):
        obj = objs[num]
        head = obj[:obj.find(b"stream")] if b"stream" in obj else obj
        if not re.search(rb"/Type\s*/Page[^s]", head):
            continue
        m = re.search(rb"/Contents\s+(\d+)\s+0\s+R", head)
        data = _stream_of(objs.get(int(m.group(1)), b"")) if m else _stream_of(obj)
        pages.append(data or b"")
    return pages


def _mul(m1, m2):
    a1, b1, c1, d1, e1, f1 = m1
    a2, b2, c2, d2, e2, f2 = m2
    return [a1 * a2 + b1 * c2, a1 * b2 + b1 * d2,
            c1 * a2 + d1 * c2, c1 * b2 + d1 * d2,
            e1 * a2 + f1 * c2 + e2, e1 * b2 + f1 * d2 + f2]


def decode_cids(lit: bytes | None, hexs: bytes | None, n: int) -> list[int]:
    """取一个字形串的 CID 列表（Identity-H 下就是两字节大端码）。

    ★坑（踩了两次）：这里**不能**用 TOKEN_RE 循环里的 `s`。同一个循环里
      形参就叫 s，上一轮 `s, hexs, name, op = ...` 会把它覆盖成上一个名字串，
      解出来的 CID 是别的行的 → 宽度串位 → 假横向溢出（实测 1634pt）。
      调用方必须显式传"本段的字形串"。
    """
    if hexs is not None:
        h = re.sub(rb"\s+", b"", hexs[1:-1])
        try:
            raw = bytes.fromhex(h.decode("ascii"))
        except ValueError:
            return list(range(n))
    else:
        raw = _unescape_pdf_string(lit[1:-1] if lit else b"")
    return [(raw[k] << 8) | raw[k + 1] for k in range(0, 2 * n - 1, 2)]


_ESC = {b"n": 10, b"r": 13, b"t": 9, b"b": 8, b"f": 12,
        b"(": 40, b")": 41, b"\\": 92}


def _unescape_pdf_string(raw: bytes) -> bytes:
    buf = bytearray()
    i = 0
    while i < len(raw):
        c = raw[i:i + 1]
        if c == b"\\" and i + 1 < len(raw):
            nx = raw[i + 1:i + 2]
            if nx in _ESC:
                buf.append(_ESC[nx])
                i += 2
                continue
            if nx.isdigit():
                j = 0
                while j < 3 and raw[i + 1 + j:i + 2 + j].isdigit():
                    j += 1
                buf.append(int(raw[i + 1:i + 1 + j], 8) & 0xFF)
                i += 1 + j
                continue
            i += 2
            continue
        buf.extend(c)
        i += 1
    return bytes(buf)


def _is_cid_font(cid_fonts: dict[str, bool], font: str | None) -> bool:
    """中文/数学字体是 Identity-H（每字 2 字节），其余按单字节解码。

    靠资源字典判定（/Subtype /Type0），不能靠"宽度表长度"猜。
    """
    return bool(font) and cid_fonts.get(font, False)


def _text_boxes(content: bytes, widths: dict[str, list[float]],
                fallback_w: float = 500.0,
                cid_fonts: dict[str, bool] | None = None) -> dict[int, dict]:
    """把一页内容流还原成"文本段"列表。

    一个文本段 = 从某次 BT/Tm/Td（或真正换行/换页）起、到下一次基线移动为止的
    全部 tj/TJ 字形。Typst 会把一行切开：拉丁串一个 tj、CJK 串一个 tj，
    并且**每个 tj 之前都插一次 Tm 微调**——所以不能在 tj 字符串里收段，
    只能在 Tm/Td/T*/q/Q/ET 以及"基线明显变了"时收段。
    """
    cid_fonts = cid_fonts or {}
    ctm_stack = [[1, 0, 0, 1, 0, 0]]
    ctm = list(ctm_stack[0])
    tm = [1, 0, 0, 1, 0, 0]
    font, size = None, 12.0
    nums: list[float] = []
    names: list[str] = []
    boxes: dict[int, dict] = {}
    seq = 0

    seg = None  # {"m": 段首矩阵, "size", "font", "cids": [...], "last_x": 已消费宽度 em}

    def flush():
        nonlocal seg, seq
        if seg is None:
            return
        if seg["cids"]:
            m, sz = seg["m"], seg["size"]
            w = widths.get(seg["font"] or "")
            em = (sum(w[c] if c < len(w) else fallback_w for c in seg["cids"])
                  / 1000.0) if w else len(seg["cids"]) * fallback_w / 1000.0
            adv = em * sz
            x0, y0 = m[4], m[5]
            x1 = x0 + adv * (1 if m[0] >= 0 else -1) * (abs(m[0]) or 1)
            # 内容流首行 `1 0 0 -1 0 720 cm` 把页面翻成 y 向下；字体坐标系 y 向上。
            # ★坑：不能用"升部 em 框"当行高 —— 52pt 标题量出来 52pt，会和 44pt
            #   正文、以及相邻的 <title> 重叠，触发假 C7。CJK 字身约 0.88em、
            #   CJK 字体的 ascent 约 1.16em（三线格），取 0.95em 作估计行高。
            up = m[2] < 0
            lh = sz * (abs(m[3]) or 1) * 0.95
            top = y0 - lh if up else y0
            bot = y0 if up else y0 + lh
            boxes[seq] = {"x": min(x0, x1), "y": top,
                          "x1": max(x0, x1), "y1": bot}
            seq += 1
        seg = None

    for m in TOKEN_RE.finditer(content):
        num, brk, s, hexs, name, op = (m.group(i) for i in range(1, 7))
        if num is not None:
            nums.append(float(num))
            continue
        if name is not None:
            names.append(name.decode("latin-1"))
            continue
        if s is not None or hexs is not None:
            if seg is None:
                seg = {"m": _mul(tm, ctm), "size": size, "font": font,
                       "cids": [], "n": 0}
            # 字形串按字体编码解码：Type0/Identity-H 每字 2 字节，否则单字节
            if hexs is not None:
                raw = bytes.fromhex(re.sub(rb"\s+", b"", hexs[1:-1]).decode("ascii"))
            else:
                raw = _unescape_pdf_string(s[1:-1]) if s else b""
            stride = 2 if _is_cid_font(cid_fonts, seg["font"]) else 1
            for k in range(0, len(raw) - stride + 1, stride):
                seg["cids"].append((raw[k] << 8) | raw[k + 1] if stride == 2 else raw[k])
            seg["n"] = len(seg["cids"])
            continue
        if not op:
            continue

        if op == b"q":
            ctm_stack.append(list(ctm))
        elif op == b"Q":
            if len(ctm_stack) > 1:
                ctm = ctm_stack.pop()
            flush()
        elif op == b"cm" and len(nums) >= 6:
            ctm = _mul(nums[-6:], ctm)
        elif op == b"BT":
            flush()
            tm = [1, 0, 0, 1, 0, 0]
        elif op == b"ET":
            flush()
        elif op == b"Tf" and nums and names:
            size, font = nums[-1], names[-1]
        elif op in (b"Td", b"TD"):
            flush()
            if len(nums) >= 2:
                tm = _mul([1, 0, 0, 1, nums[-2], nums[-1]], tm)
        elif op == b"Tm" and len(nums) >= 6:
            # 同一个基线上的 Tm 只是段内微调（Typst 每个 tj 前都插一次），
            # 只有基线真的换了行才收段；段内微调不能改写段首矩阵，
            # 否则 x 会从"本行起点"退回到"本串起点"，一行被算成好几行。
            if seg is not None:
                nx = _mul(nums[-6:], ctm)
                if abs(nx[5] - seg["m"][5]) >= 0.5 or abs(nx[2] - seg["m"][2]) >= 1e-6:
                    flush()  # flush() 会把 seg 置 None，下面的字形串会新开一段
            tm = list(nums[-6:])
        elif op == b"T*":
            flush()
            tm = _mul([1, 0, 0, 1, 0, -size], tm)
        nums.clear()
        names.clear()
    flush()
    return boxes


def extract_pages(pdf: bytes) -> list[dict[int, dict]]:
    objs = _objects(pdf)
    widths = _font_widths(objs)
    cid_fonts = _cid_fonts(objs)
    return [_text_boxes(c, widths, cid_fonts=cid_fonts)
            for c in _page_contents(pdf, objs)]


def _cid_fonts(objs: dict[int, bytes]) -> dict[str, bool]:
    out: dict[str, bool] = {}
    for obj in objs.values():
        m = FONT_RES_RE.search(obj)
        if not m:
            continue
        for ref in FONTREF_RE.finditer(m.group(1)):
            name, num = ref.group(1).decode(), int(ref.group(2))
            head = objs.get(num, b"")[:400]
            out[name] = bool(re.search(rb"/Subtype\s*/Type0", head))
    return out


def _edges(boxes: list[dict], tol: float = 3.0) -> tuple[float, float, float, float]:
    """锚点盒的外接矩形，但**只认字形盒**。

    坑：圆角卡片的边框也是"文本"（re 出来的 s 字形），它的外接盒就是整卡外框。
    取 max(x1) 会把卡片右边框当成文字右端 —— 实测把 114pt 宽的标题算成 377pt 卡宽，
    溢出检测从此永远报 0。所以：先按行分组，逐行剔除"某方向贴边、另一方向很薄或很长"
    的框线字形，再用剩下的字形算外接盒。
    """
    rows = _rows(boxes)
    x = min(min(r["parts"][0]["x"] for r in rows), min(b["x"] for b in boxes))
    x1 = max(max(p["x1"] for p in r["parts"]) for r in rows)
    # 去掉框线：横向贯穿（宽 > 半行且高 <= tol）或纵向贯穿（高 >= tol 且宽 <= tol）
    cand = [b for b in boxes
            if not ((b["x1"] - b["x"]) <= tol or (b["y1"] - b["y"]) <= tol)]
    # 再来一次：逐行右端只取"非框线"字形
    if cand:
        rows2 = _rows(cand)
        if rows2:
            x1 = max(max(p["x1"] for p in r["parts"]) for r in rows2)
            x = min(min(p["x"] for p in r["parts"]) for r in rows2)
    y = min(b["y"] for b in boxes)
    y1 = max(b["y1"] for b in boxes)
    return x, y, x1, y1


def _rows(boxes: list[dict], row_tol: float = 1.0, gap: float = 3.0, key=None) -> list[dict]:
    """按基线分组成行，再把每行按水平跳变切成视觉串。

    key 可选：sort key（卡片网格用它先按"列槽"排，避免三列同一基线的字被并成一行）。
    """
    ordered = sorted(boxes, key=key or (lambda b: (b["y"], b["x"])))
    rows: list[dict] = []
    for b in ordered:
        if rows and abs(b["y"] - rows[-1]["y"]) <= row_tol:
            rows[-1]["y1"] = max(rows[-1]["y1"], b["y1"])
            rows[-1]["items"].append(b)
        else:
            rows.append({"y": b["y"], "y1": b["y1"], "items": [b]})
    for r in rows:
        parts: list[dict] = []
        for b in sorted(r["items"], key=lambda b: b["x"]):
            if parts and b["x"] <= parts[-1]["x1"] + gap:
                parts[-1]["x1"] = max(parts[-1]["x1"], b["x1"])
                parts[-1]["y"] = min(parts[-1]["y"], b["y"])
                parts[-1]["y1"] = max(parts[-1]["y1"], b["y1"])
            else:
                parts.append(dict(b))
        r["parts"] = parts
    return rows


def _col_clip(a: dict, parts: list[dict], bx: float, bx1: float) -> tuple[float, float]:
    """原始返回值占位：真正的按列裁剪在 build_outline 内联完成。

    这里只做"没有任何 part"时的兜底，保持函数边界便于单测。
    """
    if not parts:
        return bx1, a["x"]
    return max(p["x1"] for p in parts), min(min(p["x"] for p in parts), a["x"])


def _card_bottom_edge(a: dict, parts: list[dict]) -> float:
    """卡片网格里"最严重那张卡"的实测右缘，换算回 anchor 坐标。

    为什么需要换算：anchor.h 是**整个网格**的总高（rows × 卡高），而 C10 要判的是
    单卡溢出。网格里第 2 行卡片出现在 y ≈ anchor.y + h/2 处，字形坐标也跟着翻倍。
    所以先按"第几行"求出放大倍数 k = 1 + floor((y-ay)/pitch)，
    卡内坐标 = anchor.x + (实测x - anchor.x) / k。
    """
    base_w = a.get("grid_w") or a["w"]
    cw = a.get("card_w") or (base_w / max(1, int(a.get("cols") or 1)))
    n = max(1, int(round(base_w / max(cw, 1e-6))))
    nr = max(1, int(a.get("rows") or 1))
    pitch = a["h"] / nr
    right = 0.0
    for p_ in parts:
        px, pr = p_["x"], p_["x1"]
        k = 1 + int(max(0.0, (p_["y"] - a["y"]) // max(pitch, 1e-6)))
        cur = max(0, min(n - 1, int((px - a["x"]) // max(cw, 1e-6))))
        cap = a["x"] + min(base_w, (cur + 1) * cw)
        rel_l = a["x"] + (px - a["x"]) / k
        rel_r = a["x"] + (pr - a["x"]) / k
        right = max(right, min(rel_r, cap) if rel_r > cap else rel_r, rel_l)
    return right


def build_outline(layout_map: dict, pdf: bytes) -> list[dict]:
    """用文本算子 bbox 给每个 anchor 估实测外接矩形（含溢出）。

    ★回归过的坑：
      - 只按 y 区间分配 → 卡片网格同一 y 带的第 2/3 列文字全算进第 1 张卡；
      - 用 dict 做 `b in orphans` → 结构相等的两个 box 会被判成"孤儿"，
        整页 orphan 数虚高。这里统一用页内序号做身份。
      - 每一行单独取右边界 → 断行段落的右侧是参差的，取错行会低估溢出。
    """
    pages = extract_pages(pdf)
    anchors = [a for a in layout_map["anchors"] if a["cls"] != "decor"]
    by_page: dict[int, list] = {}
    for a in anchors:
        by_page.setdefault(a["page"], []).append(a)

    outline = []
    for p, alist in by_page.items():
        page_boxes = pages[p - 1] if p - 1 < len(pages) else {}
        alist = sorted(alist, key=lambda a: a["y"])

        def rect(a):
            return (a["x"] - 2, a["y"] - 2, a["x"] + a["w"] + 2, a["y"] + a["h"] + 2)

        owned: dict[str, list[int]] = {a["anchor_id"]: [] for a in alist}
        orphan_ids: set[int] = set()
        # 卡片网格的高度字段可能只到最后一行开头；给归属判定留一点余量
        grid_slack = 0.0

        # ★归属判定不能只靠"整盒含不包含"，也不能只靠"覆盖率"：
        #   - 一行连排三段正文时，pdftext 会把它们并成一个大盒（y1 取最低基线）；
        #     卡片网格的 anchor 只到第一张卡的右缘，大盒永远"不完全包含"，
        #     覆盖率又被压到 1/3 —— 只能按"盒左端落在哪个框里"归属，再逐列拆开；
        #   - 卡片边框的框线字形又常常横跨整卡，同样按盒左端归属即可。
        # 因此：先按交集判"盒左端所属框"，再按覆盖率兜底，最后才落孤儿。
        def _a_rect(a):
            return (a["x"] - 2, a["y"] - 2, a["x"] + a["w"] + 2, a["y"] + a["h"] + 2)

        # anchor 的垂直下界：声明框底与字形实测底取大（card-grid 的 h 可能塌陷）
        def _bottom(a):
            return a["y"] + a["h"]

        # ---- 卡片网格的"列归属" ----
        # ★必须单独处理：card-grid 的 anchor 只有首行高（h 在 measure 里塌陷），
        #   第 2 行起的字形天然落在框外。若还用"框内才算归属"，整页卡片正文
        #   全部变孤儿 → 密度/溢出全部失效。这里先按网格的几何外延（列宽 × 行数）
        #   扩出"虚拟框"，再回到语义框归属。
        def _grid_extent(a):
            """返回 (右缘, 下缘)；非卡片网格返回 None。"""
            if a.get("cls") != "card-grid":
                return None
            gw = a.get("grid_w") or a["w"]
            nr = max(1, int(a.get("rows") or 1))
            cw = a.get("card_w") or (gw / max(1, int(a.get("cols") or 1)))
            # 每张卡按"标题 + 若干行正文"估一个可用高度：卡高未知时给 6 行
            pitch = a["h"] / nr if nr > 1 else max(a["h"], 1.0)
            bottom = a["y"] + (nr if nr > 1 else 1) * max(pitch, 1.0)
            bottom = max(bottom, a["y"] + a["h"])
            return (a["x"] + gw, bottom)

        def _a_rect(a):
            return (a["x"] - 2, a["y"] - 2, a["x"] + a["w"] + 2, a["y"] + a["h"] + 2)

        # 收集每页字形盒的实测范围，供"卡网格向下延伸"使用
        glyph_bottom = max([b["y1"] for b in page_boxes.values()] or [0.0])

        def _ext_rect(a):
            """归属用的外延框：普通组件 = 声明框；卡片网格 = 网格外延。"""
            x, y = a["x"] - 2, a["y"] - 2
            if a.get("cls") == "card-grid":
                gw = a.get("grid_w") or a["w"]
                nr = max(1, int(a.get("rows") or 1))
                # 行数已知时按"总高 / 行数"纵向延伸；总高塌陷时延伸到本页字形底
                bottom = max(a["y"] + a["h"], a["y"] + nr * max(a["h"] / nr, 1.0))
                if a["h"] < 20 or nr == 1:
                    bottom = max(bottom, glyph_bottom)
                return (x, y, a["x"] + gw + 2, bottom + 2)
            return (x, y, a["x"] + a["w"] + 2, a["y"] + a["h"] + 2)

        for idx in sorted(page_boxes):
            b = page_boxes[idx]
            bcy = (b["y"] + b["y1"]) / 2
            b_area = max((b["x1"] - b["x"]) * (b["y1"] - b["y"]), 1e-6)
            cand = []
            for a in alist:
                r = _ext_rect(a)
                bx = max(0.0, min(b["x1"], r[2]) - max(b["x"], r[0]))
                by = max(0.0, min(b["y1"], r[3]) - max(b["y"], r[1]))
                if bx > 0 and by > 0:
                    cand.append((a, (bx * by) / b_area))
                elif bx > 0 and (r[1] - 14 <= b["y1"] and b["y"] <= r[3] + 14):
                    cand.append((a, 0.01))
            best = None
            if cand:
                anchors_left = [a for a, _ in cand
                                if _ext_rect(a)[0] <= b["x"] <= _ext_rect(a)[2]]
                if anchors_left:
                    best = min(anchors_left, key=lambda a: (abs(b["x"] - a["x"]), a["w"] * a["h"]))
                else:
                    best = max(cand, key=lambda t: t[1])[0]
            if best is None:
                best = min(alist, key=lambda a: abs(bcy - (a["y"] + a["h"] / 2)))
                orphan_ids.add(idx)
            owned[best["anchor_id"]].append(idx)

        # 版心右边界 = 页面宽 - 左右相等页边距（见 layout-map.page）
        page_w = layout_map["page"]["w"]
        page_mx = layout_map["page"]["margin_x"]
        col_x1 = page_w - page_mx

        for a in alist:
            ids = owned[a["anchor_id"]]
            if not ids:
                outline.append({"anchor_id": a["anchor_id"], "page": p,
                                "x": a["x"], "y": a["y"],
                                "x1": a["x"] + a["w"], "y1": a["y"] + a["h"],
                                "n_glyph_boxes": 0, "n_lines": 0,
                                "estimated": True, "orphan_boxes": 0})
                continue
            picked = [dict(page_boxes[i]) for i in ids]
            extra = {}
            # ---- 卡片网格：收集"卡高 / 行高 / 每卡行数"，供 C6 判卡内放不放得下 ----
            if a.get("cls") == "card-grid" and picked:
                cw0 = a.get("card_w") or ((a.get("grid_w") or a["w"]) / max(1, int(a.get("cols") or 1)))
                ch0 = a.get("card_h") or (a["h"] / max(1, int(a.get("rows") or 1)))
                rows_by_slot: dict[int, list[float]] = {}
                line_h: list[float] = []
                for b in picked:
                    slot = max(0, int((b["x"] - a["x"]) // max(cw0, 1e-6)))
                    rows_by_slot.setdefault(slot, []).append(b["y"])
                    line_h.append(b["y1"] - b["y"])
                if line_h and ch0 > 1:
                    n_rows_total = sum(len(v) for v in rows_by_slot.values())
                    extra = {
                        "card_h": ch0,
                        "line_h": sorted(line_h)[len(line_h) // 2],
                        "rows_per_card": max(1, round(n_rows_total / max(1, len(rows_by_slot)))),
                        "cards": len(rows_by_slot),
                        "cols": max(1, int(a.get("cols") or 1)),
                    }
            # 每个盒带回它自己的 "列槽"（盒左端 ∈ [anchor.x + k*cw, anchor.x + k*cw + cw)）。
            # 按 (列槽, 基线) 分组 —— 三列并排时同一基线上有 3 个串，正是溢出取证需要的；
            # 逐列量完再取最大（并做行高缩放，见 _col_clip）。
            if a.get("cls") == "card-grid":
                base_w = a.get("grid_w") or a["w"]
                cw0 = a.get("card_w") or (base_w / max(1, int(a.get("cols") or 1)))
                for b in picked:
                    b["slot"] = max(0, int((b["x"] - a["x"]) // max(cw0, 1e-6)))
                picked.sort(key=lambda b: (b.get("slot", 0), round(b["y"], 1)))
                rows = _rows(picked, key=lambda b: (b.get("slot", 0), round(b["y"], 1)))
            else:
                rows = _rows(picked)
            silhouette_only = False
            bs = _edges(picked)
            # ★y 上界必须取"字形盒实测底"，不能取声明框底：
            #   card-grid 的 h 是"全部卡片的总高"（跨行卡片），而 C10 是逐卡判定的。
            #   没有下面的修正，行高会把文字行团合并，part 右端永远小 → 溢出报不出来。
            # 常规组件（bullets/table/formula-box）的 h 是真实总高；card-grid 可能缺。
            nr0 = max(1, int(a.get("rows") or 1))
            card_pitch = 0.0
            if a.get("cls") == "card-grid":
                card_pitch = a["h"]
                if a.get("rows"):
                    card_pitch = a["h"] / max(1, int(a["rows"]))
            grid_bottom = a["y"] + a["h"]
            if card_pitch <= 0 or bs[3] > grid_bottom + 1.0:
                # 字形实测超出声明框（典型：card-grid 的 h 塌陷），以字形实测为准，
                # 否则超出部分的文字全部被当成"孤儿"丢掉，C10 永远报 0。
                grid_bottom = max(grid_bottom, bs[3])
            # 只取"单行视觉串"的右端，细边线/整宽装饰框不算文字宽度
            # 按**列**归属：卡片的文字从 card_x 起，但宽度只到 card_x + cw。
            # 若文字整体落在一张卡内，右边界 = card_x + cw（说明没溢出）；
            # 若文字跨过卡片右缘，右边界 = 实测右端（说明溢出了，交给 C10 报）。
            # 早先直接拿"整行右端"或"卡片整宽"当 x1，两种都错：
            # 前者把第三列文字的右端（1190）当成第 1 张卡的宽度，后者把真溢出吃掉。
            # 文字**行**的右端（不是整框右缘）：卡片边框是画出来的矩形，
            # 它的右上角也在字形盒里；拿整框右端判列，永远落进"最后一列"。
            # ---- 逐组件定实测右缘 ----
            # cls == card-grid：三列并排，整行右端是三张卡拼出来的，不能当单卡宽。
            #   按"文字右端落在第几列"逐部分裁进那一列；裁不掉的溢出如实保留，
            #   交给 C10 报出来 —— 这里绝不能替设计者"抹平"溢出。
            # 其它组件：取各行视觉串的最右端（细边线/装饰框已在 _edges 里剔除）。
            parts = [p_ for r in rows for p_ in r["parts"]]
            if a.get("cls") == "card-grid" and parts:
                right = _card_bottom_edge(a, parts)
                # ★不再与声明框宽取 max：anchor.w 是"整张网格宽"，
                #   一取 max 就永远等于 1224，真实被测文字里的溢出完美隐藏。
                silhouette_only = True
            else:
                right = max([p_["x1"] for p_ in parts] or [bs[2]])
            left_x = min([p_["x"] for p_ in parts] or [bs[0]])
            if right <= 0:
                # 没有任何文字行（极少数组件）：退回声明框右缘
                right = bs[2]
            outline.append({
                "anchor_id": a["anchor_id"], "page": p,
                "x": min(left_x, a["x"]),
                "y": min(bs[1], a["y"]),
                "x1": right if silhouette_only else max(right, a["x"] + a["w"]),
                "y1": max(bs[3], grid_bottom),
                "n_glyph_boxes": len(ids),
                "n_lines": len(rows),
                "estimated": False,
                "orphan_boxes": sum(1 for i in ids if i in orphan_ids),
                **({"card_fit": extra} if extra else {}),
            })
    return outline


if __name__ == "__main__":
    import json
    import sys
    lm = json.load(open(sys.argv[1], encoding="utf-8"))
    pdf = open(sys.argv[2], "rb").read()
    for o in build_outline(lm, pdf):
        print(o)
