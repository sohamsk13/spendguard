"""Receipt field extraction: OCR text -> structured JSON, validated against a schema.

Regex/heuristics first; if an LLM is configured it fills gaps. The result always
carries a confidence so the decision agent can route low-confidence receipts to a human.
"""
import re
from datetime import date
from . import llm

CITIES = ["Pune", "Mumbai", "Bengaluru", "Bangalore", "Delhi", "Hyderabad", "Chennai", "Kolkata", "Ahmedabad", "Goa"]
GSTIN_RE = re.compile(r"\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b")
AMT = r"([0-9]{1,3}(?:,[0-9]{2,3})+(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)"
MONTHS = {m: i + 1 for i, m in enumerate(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"])}
ALCOHOL = ["beer", "whisky", "whiskey", "vodka", "rum ", "wine", "brandy", "gin ", "tequila", "cocktail", "lager", "scotch", "old monk", "kingfisher", "budweiser", "breezer"]
CATS = [
    ("Travel", ["uber", "ola ", "ola cab", "cab", "taxi", "rapido", "metro", "irctc", "airlines", "indigo", "air india", "fuel", "petrol"]),
    ("Lodging", ["hotel", "inn", "resort", "lodge", "stay", "suites", "residency"]),
    ("Meals", ["restaurant", "cafe", "caf\u00e9", "kitchen", "dhaba", "bistro", "bar", "pizza", "biryani", "sweets", "diner", "eatery", "tiffin", "food", "dosa", "grill"]),
    ("Supplies", ["stationery", "mart", "store", "electronics", "books", "office"]),
]


def num(s: str) -> float:
    return float(s.replace(",", ""))


def parse_date(text: str):
    for m in re.finditer(r"\b(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})\b", text):
        d, mo, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
        y += 2000 if y < 100 else 0
        try:
            return date(y, mo, d).isoformat()
        except ValueError:
            continue
    for m in re.finditer(r"\b(\d{1,2})[ \-]([A-Za-z]{3})[a-z]*[ ,\-]+(\d{4})\b", text):
        mo = MONTHS.get(m.group(2).lower())
        if mo:
            try:
                return date(int(m.group(3)), mo, int(m.group(1))).isoformat()
            except ValueError:
                continue
    return None


def classify(merchant: str, items: list):
    blob = f" {merchant} ".lower()
    for cat, kws in CATS:
        if any(k in blob for k in kws):
            return cat
    blob2 = " ".join(i["name"].lower() for i in items)
    if any(k in blob2 for k in ["room", "night"]):
        return "Lodging"
    if any(k in blob2 for k in ["ride", "fare", "trip"]):
        return "Travel"
    return "Other"


def parse(text: str) -> dict:
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    merchant = next((l for l in lines if sum(c.isalpha() for c in l) >= 4 and not re.search(r"invoice|receipt|tax", l, re.I)), None)
    gstin = None
    g = GSTIN_RE.search(text.upper().replace(" ", ""))
    if g:
        gstin = g.group(0)
    else:  # tolerate OCR noise: a GSTIN label followed by ~15 alphanumerics
        m = re.search(r"GSTIN\s*[:\-]?\s*(\S+)", text, re.I)
        if m:
            tok = re.sub(r"[^A-Za-z0-9]", "", m.group(1)).upper()
            if len(tok) >= 13:
                gstin = tok
    invoice = None
    m = re.search(r"(?:invoice|inv|bill|receipt)\s*(?:no\.?|#|number)?\s*[:\-]?\s*([A-Z0-9][A-Z0-9\-/]{3,})", text, re.I)
    if m:
        invoice = m.group(1).upper()
    total = None
    for pat in (r"grand\s*total", r"total\s*amount|amount\s*payable|net\s*(?:amount|payable)|total\s*due", r"^\W*total\b"):
        for l in reversed(lines):
            if re.search(pat, l, re.I) and not re.search(r"sub\s*-?total|cgst|sgst|igst|gst", l, re.I):
                nums = re.findall(AMT, l)
                nums = [n for n in nums if re.search(r"\d", n)]
                if nums:
                    total = num(nums[-1])
                    break
        if total is not None:
            break
    tax = 0.0
    parts = {}
    for l in lines:
        m = re.search(r"\b(cgst|sgst|igst|gst)\b", l, re.I)
        if m and not re.search(r"gstin|gst\s*no", l, re.I):
            nums = re.findall(r"\d[\d,]*\.\d{2}", l)
            if nums:
                parts[m.group(1).lower()] = parts.get(m.group(1).lower(), 0) + num(nums[-1])
    tax = sum(parts.values())
    # OCR sometimes drops one half of a CGST/SGST pair; the halves are always equal
    if ("cgst" in parts) != ("sgst" in parts) and "igst" not in parts and "gst" not in parts:
        tax = 2 * (parts.get("cgst") or parts.get("sgst"))
    subtotal = None
    for l in lines:
        if re.search(r"sub\s*-?total", l, re.I):
            nums = re.findall(r"\d[\d,]*\.\d{2}", l)
            if nums:
                subtotal = num(nums[-1])
    items = []
    for l in lines:
        m = re.match(r"^(.+?)\s+(?:x\s*)?(\d{1,2})\s+([\d,]+\.\d{2})$", l)
        if m and not re.search(r"total|gst|tax|round", m.group(1), re.I):
            items.append({"name": m.group(1).strip(), "qty": int(m.group(2)), "amount": num(m.group(3))})
    city = next((c for c in CITIES if re.search(c, text, re.I)), None)
    if city == "Bangalore":
        city = "Bengaluru"
    low = " ".join(i["name"].lower() for i in items) + " " + (text.lower() if not items else "")
    alcohol = [a.strip() for a in ALCOHOL if a in low + " "]
    fields = {
        "merchant": merchant, "date": parse_date(text), "total": total, "tax": round(tax, 2) if tax else None,
        "subtotal": subtotal, "gstin": gstin, "invoice_no": invoice, "city": city, "items": items,
        "category": classify(merchant or "", items), "alcohol_items": alcohol,
    }
    return fields


def confidence(fields: dict, words: list) -> float:
    core = [bool(fields.get("merchant")), bool(fields.get("date")), fields.get("total") is not None]
    ocr = (sum(w["conf"] for w in words) / len(words) / 100) if words else 0.0
    return round(0.65 * (sum(core) / 3) + 0.35 * ocr, 3)


def llm_refine(text: str, fields: dict) -> dict:
    if not llm.enabled():
        return fields
    out = llm.chat_json(
        "Extract receipt fields. Reply JSON with keys merchant, date (YYYY-MM-DD), total (number), tax (number), gstin, invoice_no, city, category (Meals|Travel|Lodging|Supplies|Other). Use null if absent. Never invent values.",
        text[:3000],
    )
    if not out:
        return fields
    merged = dict(fields)
    for k in ("merchant", "date", "gstin", "invoice_no", "city"):
        if not merged.get(k) and isinstance(out.get(k), str):
            merged[k] = out[k]
    for k in ("total", "tax"):
        if merged.get(k) is None and isinstance(out.get(k), (int, float)):
            merged[k] = float(out[k])
    if merged.get("category") == "Other" and out.get("category") in ("Meals", "Travel", "Lodging", "Supplies"):
        merged["category"] = out["category"]
    merged["llm_assisted"] = True
    return merged


def consistency(fields: dict) -> dict:
    """Receipts must add up: items -> subtotal, subtotal + tax -> total."""
    issues = []
    t, st, tax = fields.get("total"), fields.get("subtotal"), fields.get("tax")
    if t is not None and st is not None and tax is not None and abs(st + tax - t) > max(1.5, 0.005 * t):
        issues.append(f"Subtotal {st:,.2f} + tax {tax:,.2f} = {st + tax:,.2f}, but the printed total is {t:,.2f}")
    items = fields.get("items") or []
    if st is not None and len(items) >= 1:
        s = sum(i["amount"] for i in items)
        if abs(s - st) > max(1.5, 0.005 * st):
            issues.append(f"Line items add up to {s:,.2f}, but the subtotal is {st:,.2f}")
    return {"ok": not issues, "issues": issues}
