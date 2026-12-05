"""OCR via the tesseract binary (TSV output gives word boxes and confidences)."""
import csv
import io
import os
import subprocess
import tempfile
from PIL import Image, ImageOps


def prep(img: Image.Image) -> Image.Image:
    g = ImageOps.grayscale(img)
    w, h = g.size
    if w < 1000:
        k = 2
        g = g.resize((w * k, h * k), Image.LANCZOS)
    return ImageOps.autocontrast(g)


def run(img: Image.Image):
    """Returns (text, words). words: dicts with text, conf, left, top, w, h, line, scale."""
    g = prep(img)
    scale = g.size[0] / img.size[0]
    fd, path = tempfile.mkstemp(suffix=".png")
    os.close(fd)
    try:
        g.save(path)
        out = subprocess.run(
            ["tesseract", path, "stdout", "--psm", "6", "tsv"],
            capture_output=True, text=True, timeout=60,
        ).stdout
    finally:
        os.unlink(path)
    words, lines = [], {}
    for row in csv.DictReader(io.StringIO(out), delimiter="\t", quoting=csv.QUOTE_NONE):
        t = (row.get("text") or "").strip()
        if not t or row.get("level") != "5":
            continue
        try:
            conf = float(row["conf"])
        except (ValueError, KeyError):
            continue
        key = (row["block_num"], row["par_num"], row["line_num"])
        wd = {
            "text": t, "conf": conf, "left": int(row["left"]) / scale, "top": int(row["top"]) / scale,
            "w": int(row["width"]) / scale, "h": int(row["height"]) / scale, "line": key,
        }
        words.append(wd)
        lines.setdefault(key, []).append(wd)
    text = "\n".join(" ".join(w["text"] for w in sorted(ws, key=lambda x: x["left"])) for ws in lines.values())
    return text, words
