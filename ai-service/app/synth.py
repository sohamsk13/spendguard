"""Synthetic receipt generator (no real data). Used for demos, seeding and the eval suite."""
import hashlib
import io
import random
from datetime import date, timedelta
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter

FD = "/usr/share/fonts/truetype/dejavu/"
MERCHANTS = {
    "Meals": [("Shree Dosa Corner", "Pune", "27"), ("Curry Leaf Kitchen", "Pune", "27"), ("The Bombay Canteen Cafe", "Mumbai", "27"), ("Andhra Meals Restaurant", "Hyderabad", "36"), ("Punjab Grill Dhaba", "Delhi", "07")],
    "Travel": [("CityCab Rides", "Pune", "27"), ("QuickRide Cab Services", "Mumbai", "27"), ("Metro Taxi Co", "Delhi", "07")],
    "Lodging": [("Hotel Sunrise Residency", "Pune", "27"), ("Lakeview Suites Hotel", "Mumbai", "27")],
    "Supplies": [("Office Mart Stationery", "Pune", "27"), ("Techzone Electronics Store", "Pune", "27")],
}
MENU = {
    "Meals": [("Masala Dosa", 90), ("Paneer Thali", 220), ("Veg Biryani", 180), ("Filter Coffee", 60), ("Chicken Curry", 260), ("Butter Naan", 45), ("Fresh Lime Soda", 70)],
    "Travel": [("Cab fare trip", 340), ("Airport ride fare", 780), ("Local trip fare", 210)],
    "Lodging": [("Room charges night", 4200), ("Room charges night", 5200)],
    "Supplies": [("Notebook A4", 80), ("Printer paper ream", 320), ("USB cable", 250)],
}
ALC_ITEMS = [("Kingfisher Beer", 220), ("Old Monk Rum 60ml", 190)]
TAX = {"Meals": 5, "Travel": 5, "Lodging": 12, "Supplies": 18}


def gstin(state, seed):
    r = random.Random(seed)
    L = "ABCDEFGHJKLMNPQRSTUVWXYZ"
    return f"{state}{''.join(r.choice(L) for _ in range(5))}{r.randint(1000,9999)}{r.choice(L)}1Z{r.choice('ABCDEFGHJKLMNPQRSTUVWXYZ0123456789')}"


def make_spec(rng, category=None, alcohol=False, no_gstin=False, items_override=None, d=None, city=None, merchant=None, invoice=None):
    category = category or rng.choice(["Meals", "Meals", "Travel", "Lodging", "Supplies"])
    cands = [m for m in MERCHANTS[category] if (city is None or m[1] == city) and (merchant is None or m[0] == merchant)] or MERCHANTS[category]
    name, city, st = rng.choice(cands)
    pool = MENU[category]
    items = []
    for nm, price in rng.sample(pool, k=min(len(pool), rng.randint(1, 3))):
        items.append((nm, rng.randint(1, 2) if category in ("Meals", "Supplies") else 1, price))
    if alcohol:
        nm, price = rng.choice(ALC_ITEMS)
        items.append((nm, 1, price))
    if items_override:
        items = items_override
    sub = sum(q * p for _, q, p in items)
    rate = TAX[category]
    half = round(sub * rate / 200, 2)
    total = round(sub + 2 * half, 2)
    d = d or (date(2026, 11, 1) + timedelta(days=rng.randint(0, 28)))
    return {
        "merchant": name, "city": city, "gstin": None if no_gstin else gstin(st, name), "category": category,
        "date": d, "invoice": invoice or f"INV{rng.randint(10000, 99999)}", "items": items, "rate": rate,
        "subtotal": sub, "half": half, "total": total,
    }


def render(spec, rng, total_override=None, font_total=None, noise=True, software=None, q=80):
    W = 420
    f = ImageFont.truetype(FD + "DejaVuSansMono.ttf", 15)
    fb = ImageFont.truetype(FD + "DejaVuSansMono-Bold.ttf", 17)
    lines = [(spec["merchant"].upper(), fb), (f"{spec['city']}, India", f)]
    if spec["gstin"]:
        lines.append((f"GSTIN: {spec['gstin']}", f))
    lines += [(f"Invoice No: {spec['invoice']}", f), (f"Date: {spec['date'].strftime('%d/%m/%Y')}", f), ("-" * 34, f)]
    for nm, q_, p in spec["items"]:
        lines.append((f"{nm[:18]:<18} {q_:>2} {q_ * p:>9,.2f}", f))
    lines += [("-" * 34, f), (f"{'Subtotal':<21} {spec['subtotal']:>10,.2f}", f),
              (f"{'CGST ' + str(spec['rate'] / 2) + '%':<21} {spec['half']:>10,.2f}", f),
              (f"{'SGST ' + str(spec['rate'] / 2) + '%':<21} {spec['half']:>10,.2f}", f)]
    total = spec["total"] if total_override is None else total_override
    lines.append(("TOTAL_ROW", fb))
    lines += [("-" * 34, f), ("Thank you! Visit again", f)]
    H = 40 + 28 * len(lines)
    img = Image.new("L", (W, H), 250)
    dr = ImageDraw.Draw(img)
    y = 22
    total_box = None
    for text, font in lines:
        if text == "TOTAL_ROW":
            s = f"{'TOTAL':<21} {total:>10,.2f}"
            dr.text((20, y), s, font=fb, fill=15)
            total_box = (20 + int(fb.getlength("TOTAL" + " " * 22)) - 6, y - 3, W - 14, y + 26)
        else:
            dr.text((20, y), text, font=font, fill=20)
        y += 28
    arr = np.asarray(img, dtype=np.float32)
    if noise:
        arr = arr + np.random.default_rng(rng.randint(0, 10**6)).normal(0, 3.2, arr.shape)
    img = Image.fromarray(np.clip(arr, 0, 255).astype("uint8")).filter(ImageFilter.GaussianBlur(0.5))
    return img.convert("RGB"), total_box


def to_jpeg(img, q=80, software=None):
    buf = io.BytesIO()
    ex = Image.Exif()
    if software:
        ex[305] = software
    img.save(buf, "JPEG", quality=q, exif=ex.tobytes())
    return buf.getvalue()


def tamper(raw: bytes, spec, new_total: float, box, careful=False, rng=None):
    """Edit the total. Naive: white-out + retype in a larger font, saved by an editor.
    Careful: same font, noise re-added, no editor tag."""
    img = Image.open(io.BytesIO(raw)).convert("RGB")
    x0, y0, x1, y1 = box
    dr = ImageDraw.Draw(img)
    dr.rectangle([x0, y0, x1, y1], fill=(250, 250, 250))
    size = 17 if careful else 21
    fb = ImageFont.truetype(FD + ("DejaVuSansMono-Bold.ttf" if careful else "DejaVuSans-Bold.ttf"), size)
    txt = f"{new_total:,.2f}"
    dr.text((x1 - 4 - fb.getlength(txt), y0 + (3 if careful else 1)), txt, font=fb, fill=(15, 15, 15))
    if careful:
        a = np.asarray(img, dtype=np.float32)
        r = np.random.default_rng((rng or random.Random(1)).randint(0, 10**6))
        patch = r.normal(0, 3.2, a[y0:y1, x0:x1].shape)
        a[y0:y1, x0:x1] += patch
        img = Image.fromarray(np.clip(a, 0, 255).astype("uint8"))
        return to_jpeg(img, q=80)
    return to_jpeg(img, q=90, software="Adobe Photoshop 24.1 (Windows)")


def variant_duplicate(raw: bytes, rng) -> bytes:
    """Resubmission of the same bill: re-scaled, re-compressed, slightly cropped screenshot."""
    img = Image.open(io.BytesIO(raw)).convert("RGB")
    w, h = img.size
    img = img.crop((rng.randint(0, 4), rng.randint(0, 4), w - rng.randint(0, 4), h - rng.randint(0, 4)))
    img = img.resize((int(img.size[0] * 0.9), int(img.size[1] * 0.9)), Image.LANCZOS)
    return to_jpeg(img, q=rng.randint(60, 75))


def sha(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()
