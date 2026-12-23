"""Optional offline archive for the reviewed catalog. Requires PyMuPDF."""
import json
from hashlib import sha256
from html import escape
from pathlib import Path
from urllib.request import urlopen
from urllib.parse import urlsplit
import fitz

ROOT = Path(__file__).resolve().parents[1]
CATALOG = json.loads((ROOT / "knowledge/catalog.json").read_text(encoding="utf8"))
HOSTS = {"research.google.com", "www.usenix.org", "www.cs.princeton.edu",
         "www.cs.yale.edu", "faculty.washington.edu", "www.cs.toronto.edu",
         "files.usenix.org", "www.cs.cmu.edu", "cs231n.stanford.edu",
         "web.stanford.edu", "spodds2.sites.stanford.edu", "engineering.purdue.edu",
         "www.cs.vassar.edu", "www.cecs.ucf.edu", "tobackhome.physics.tamu.edu",
         "www.cs.columbia.edu", "nanocad.ee.ucla.edu", "networks.cs.ucdavis.edu"}
LIMIT = 64 * 1024 * 1024


def write_index():
    themes = {"academic": "学术汇报", "technology": "项目展示",
              "minimal": "极简组会", "defense": "论文答辩"}
    html = ["""<!doctype html><html lang="zh"><meta charset="utf-8">
    <title>SlidePilot 设计参考</title><style>
    body{font:16px/1.55 system-ui;max-width:1100px;margin:3rem auto;padding:1rem;color:#182536}
    a{color:#145989}nav{display:flex;gap:2rem;flex-wrap:wrap}
    section{display:grid;grid-template-columns:repeat(auto-fit,minmax(305px,1fr));gap:1.5rem}
    h2{margin-top:3rem;border-bottom:1px solid #ccc}h3{font-size:1rem}
    img{width:100%;height:210px;object-fit:contain;background:#f1f3f6}
    small{color:#496070}p{margin:.45rem 0}</style>
    <h1>SlidePilot 设计参考</h1><p>点击预览查看大图，点击标题打开完整本地 PDF。页码按 PDF 顺序计数。</p>"""]
    html.append('<nav>'+''.join(f'<a href="#{k}">{v}</a>' for k,v in themes.items())+'</nav>')
    for theme, label in themes.items():
        rows = [c for c in CATALOG if c["theme"] == theme]
        html.append(f'<h2 id="{theme}">{label} · {len(rows)} 份</h2><section>')
        for c in rows:
            key, page = c['id'], c['focus']
            image = f'{key}/{page}.png'
            html.append(f'''<article><a href="{image}"><img loading="lazy" src="{image}" alt="{key}"></a>
            <h3><a href="{key}/original.pdf#page={page}">{escape(c['name'])}</a></h3>
            <small>第 {page} / {c["pageCount"]} 页 · <a href="{escape(c['url'])}">在线原稿</a></small>
            <p>{escape(c["structure"])}。{escape(c["pattern"])}。</p>
            <small>{escape(c["avoid"])}。</small></article>''')
        html.append('</section>')
    (ROOT / 'data/references/index.html').write_text('\n'.join(html)+'</html>', encoding='utf8')


def archive(item):
    key = item["id"]
    url = urlsplit(item["url"])
    if not key.isalnum() or url.scheme != "https" or url.hostname not in HOSTS:
        raise ValueError("unexpected catalog entry")
    folder = ROOT / "data" / "references" / key
    folder.mkdir(parents=True, exist_ok=True)
    source = folder / "original.pdf"
    if source.exists():
        payload = source.read_bytes()
    else:
        with urlopen(item["url"], timeout=25) as response:
            payload = response.read(LIMIT + 1)
        if len(payload) > LIMIT or b"%PDF-" not in payload[:1024]:
            raise ValueError("unexpected document")
    if sha256(payload).hexdigest() != item["sha256"]:
        raise ValueError("source changed, review before updating the catalog")
    pages = []
    with fitz.open(stream=payload, filetype="pdf") as pdf:
        if len(pdf) != item["pageCount"] or len(pdf) < max(item["pages"]):
            raise ValueError("missing reference page")
        if not source.exists():
            source.write_bytes(payload)
        for number in item["pages"]:
            page = pdf[number - 1]
            zoom = 960 / max(page.rect.width, page.rect.height)
            page.get_pixmap(matrix=fitz.Matrix(zoom, zoom), annots=False).save(folder / f"{number}.png")
            blocks = [{"box": b[:4], "type": b[6]} for b in page.get_text("blocks")]
            pages.append({"number": number, "bounds": list(page.rect), "blocks": blocks})
    (folder / "geometry.json").write_text(json.dumps(pages), encoding="utf8")


if __name__ == "__main__":
    if len({c["sha256"] for c in CATALOG}) != len(CATALOG):
        raise ValueError("duplicate reference documents")
    failures = 0
    for case in CATALOG:
        try:
            archive(case)
            print(case["id"], "OK", flush=True)
        except Exception as exc:
            failures += 1
            print(case["id"], exc, flush=True)
    if not failures:
        write_index()
    raise SystemExit(int(failures > 0))
