"""Image forensics for receipts: perceptual hashes + tamper heuristics.

Signals (each 0..1): error-level analysis outliers, background-noise inconsistency,
digit-height inconsistency (OCR boxes), and metadata (editor tags, generator tags).
These are heuristics, not proof. The eval suite reports their real catch rate.
"""
import io
import numpy as np
from PIL import Image, ImageFilter, ImageChops

EDITORS = ["photoshop", "gimp", "canva", "pixlr", "snapseed", "paint.net", "affinity", "lightroom", "picsart"]
GENERATORS = ["stable diffusion", "midjourney", "dall", "firefly", "comfyui", "automatic1111", "openai", "c2pa", "gemini", "imagen"]


def _gray(img):
    return np.asarray(img.convert("L"), dtype=np.float32)


def dhash(img, size=8) -> str:
    g = np.asarray(img.convert("L").resize((size + 1, size), Image.LANCZOS), dtype=np.float32)
    bits = (g[:, 1:] > g[:, :-1]).flatten()
    return "".join("1" if b else "0" for b in bits)


def phash(img, size=32, small=8) -> str:
    g = np.asarray(img.convert("L").resize((size, size), Image.LANCZOS), dtype=np.float32)
    n = size
    k = np.arange(n)
    dct = np.cos(np.pi / n * (k[:, None] + 0.5) * k[None, :])
    d = dct.T @ g @ dct
    low = d[:small, :small].flatten()
    med = np.median(low[1:])
    return "".join("1" if v > med else "0" for v in low)


def hamming(a: str, b: str) -> int:
    return sum(x != y for x, y in zip(a, b)) + abs(len(a) - len(b))


def _blocks(arr, b):
    h, w = arr.shape
    h2, w2 = h - h % b, w - w % b
    return arr[:h2, :w2].reshape(h2 // b, b, w2 // b, b).swapaxes(1, 2)


def ela_score(img) -> tuple:
    try:  # ELA at quality 90 is meaningless on images that were already compressed hard
        q = np.mean(list(img.quantization[0])) if getattr(img, "quantization", None) else 0
        if q > 30:
            return 0.0, 0.0
    except Exception:
        pass
    rgb = img.convert("RGB")
    buf = io.BytesIO()
    rgb.save(buf, "JPEG", quality=90)
    buf.seek(0)
    re = Image.open(buf).convert("RGB")
    diff = np.asarray(ImageChops.difference(rgb, re).convert("L"), dtype=np.float32)
    bl = _blocks(diff, 16).mean(axis=(2, 3))
    med = np.median(bl)
    mad = np.median(np.abs(bl - med)) * 1.4826 + 0.05
    z = (bl - med) / mad
    hot = (z > 6).mean()
    return float(min(1.0, hot * 18)), float(hot)


def noise_score(img) -> tuple:
    g = _gray(img)
    blur = np.asarray(img.convert("L").filter(ImageFilter.GaussianBlur(1.2)), dtype=np.float32)
    res = np.abs(g - blur)
    b = 20
    gb, rb = _blocks(g, b), _blocks(res, b)
    vals = []
    pos = []
    for i in range(gb.shape[0]):
        for j in range(gb.shape[1]):
            blk, r = gb[i, j], rb[i, j]
            bg = blk > np.percentile(blk, 50) - 1
            if (blk > 200).mean() > 0.9:  # background-dominated block
                vals.append(float(r[bg].mean()))
                pos.append((i, j))
    if len(vals) < 20:
        return 0.0, 0
    v = np.array(vals)
    med = np.median(v)
    if med < 1.2:  # heavily compressed or smoothed: no usable noise floor to compare against
        return 0.0, 0
    low = v < med * 0.35
    n = int(low.sum())
    # clustered flat patches (neighbours in the grid) are the signature of a whited-out edit
    pset = {p for p, l in zip(pos, low) if l}
    clustered = sum(1 for (i, j) in pset if any(((i + di, j + dj) in pset) for di, dj in ((0, 1), (1, 0), (0, -1), (-1, 0))))
    frac = clustered / len(v)
    return float(min(1.0, frac * 25)), clustered


def digit_height_score(words) -> tuple:
    digs = [w for w in words if sum(c.isdigit() for c in w["text"]) >= 2 and w["conf"] > 40]
    if len(digs) < 6:
        return 0.0, None
    hs = np.array([w["h"] for w in digs])
    med = np.median(hs)
    mad = np.median(np.abs(hs - med)) * 1.4826 + 0.6
    z = np.abs(hs - med) / mad
    worst = int(np.argmax(z))
    s = float(min(1.0, max(0.0, (z[worst] - 3) / 5)))
    return s, digs[worst]["text"] if s > 0 else None


def metadata_signals(raw: bytes, img) -> dict:
    out = {"software": None, "editor": False, "generator": False, "has_camera": False, "notes": []}
    blob = []
    try:
        ex = img.getexif()
        sw = ex.get(305)
        if sw:
            out["software"] = str(sw)
            blob.append(str(sw))
        if ex.get(271) or ex.get(272):
            out["has_camera"] = True
        for v in img.info.values():
            if isinstance(v, (str,)):
                blob.append(v)
    except Exception:
        pass
    low = " ".join(blob).lower() + " " + raw[:4096].decode("latin-1", "ignore").lower()
    if any(e in low for e in EDITORS):
        out["editor"] = True
        out["notes"].append("Image was last saved by an image-editing application")
    if any(g in low for g in GENERATORS):
        out["generator"] = True
        out["notes"].append("Metadata indicates AI-generated or synthetic image content")
    return out


def analyze(img, raw: bytes, words) -> dict:
    ela, ela_hot = ela_score(img)
    noise, noise_cluster = noise_score(img)
    dig, dig_val = digit_height_score(words)
    meta = metadata_signals(raw, img)
    meta_s = 0.95 if meta["generator"] else (0.8 if meta["editor"] else 0.0)
    reasons = []
    if meta["notes"]:
        reasons += meta["notes"]
    if noise > 0.35:
        reasons.append("Flat, noise-free patch in the receipt background (typical of a whited-out edit)")
    if ela > 0.35:
        reasons.append("Error-level analysis shows regions with a different compression history")
    if dig > 0.35:
        reasons.append(f"Digit size inconsistent with the rest of the receipt near '{dig_val}'")
    comps = [meta_s, noise, ela, dig]
    score = max(comps) * 0.75 + (sum(comps) / 4) * 0.25 if max(comps) > 0.3 else max(comps) * 0.5
    return {
        "score": round(float(min(1.0, score)), 3),
        "signals": {"ela": round(ela, 3), "noise": round(noise, 3), "digit_height": round(dig, 3), "metadata": round(meta_s, 3)},
        "reasons": reasons,
        "metadata": {"software": meta["software"], "has_camera": meta["has_camera"]},
        "phash": phash(img),
        "dhash": dhash(img),
        "width": img.size[0],
        "height": img.size[1],
    }


def duplicate_kind(h1, f1, h2, f2):
    """Same logic the API uses. Images of different receipts look alike (same layout), so a
    perceptual-hash match must be confirmed by matching bill fields. Returns kind or None."""
    d = hamming(h1, h2)
    same_total = f1.get("total") is not None and f2.get("total") is not None and abs(f1["total"] - f2["total"]) < 1.0
    same_merchant = (f1.get("merchant") or "").lower() == (f2.get("merchant") or "").lower() and bool(f1.get("merchant"))
    same_invoice = bool(f1.get("invoice_no")) and f1.get("invoice_no") == f2.get("invoice_no")
    if d <= 10 and same_total and same_merchant:
        return "near"
    if same_invoice and same_merchant and same_total:
        return "fields"
    return None
