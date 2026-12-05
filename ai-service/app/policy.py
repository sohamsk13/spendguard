"""Plain-English policy -> machine rules, with clause-level RAG retrieval and citations.

compile_policy(): numbered clauses are parsed into typed rules (regex patterns; an LLM can
refine ambiguous clauses). retrieve(): hashed TF-IDF vectors + cosine similarity pick the
clauses most relevant to a claim, so every decision can cite policy text.
"""
import hashlib
import math
import re
from datetime import date
import numpy as np

DIM = 512
STOP = set("the a an of to and or in on for is are be by with any at as per must not under that this their it from".split())


def _tok(s):
    return [t for t in re.findall(r"[a-z]+", s.lower()) if t not in STOP and len(t) > 2]


def embed(text: str) -> np.ndarray:
    v = np.zeros(DIM, dtype=np.float32)
    toks = _tok(text)
    for t in toks + [a + "_" + b for a, b in zip(toks, toks[1:])]:
        h = int(hashlib.md5(t.encode()).hexdigest(), 16)
        v[h % DIM] += 1.0 if (h >> 100) & 1 else -1.0 if False else 1.0
    n = np.linalg.norm(v)
    return v / n if n else v


def amount(s: str):
    m = re.search(r"(?:rs\.?|inr|\u20b9)\s*([\d,]+(?:\.\d+)?)", s, re.I)
    return float(m.group(1).replace(",", "")) if m else None


def split_clauses(text: str):
    out, section = [], ""
    for raw in text.splitlines():
        l = raw.strip()
        if not l:
            continue
        m = re.match(r"^(\d+(?:\.\d+)*)[.)]?\s+(.*)$", l)
        if m:
            cid, body = m.group(1), m.group(2)
            if "." not in cid:
                section = body
                continue
            out.append({"id": cid, "text": body, "section": section})
    return out


CAT_WORDS = {"Meals": ["meal", "food", "dining"], "Travel": ["cab", "auto", "taxi", "travel", "fare"], "Lodging": ["hotel", "lodging", "stay"], "Supplies": ["suppl", "stationery"]}


def _cat(t):
    tl = t.lower()
    for c, ws in CAT_WORDS.items():
        if any(w in tl for w in ws):
            return c
    return None


def compile_policy(text: str) -> dict:
    clauses = split_clauses(text)
    rules = []
    for c in clauses:
        t, tl, cid = c["text"], c["text"].lower(), c["id"]
        amt = amount(t)
        base = {"clause_id": cid, "clause_text": t}
        if "gstin" in tl or "gst invoice" in tl:
            rules.append({**base, "id": f"R{cid}-gstin", "type": "gstin_required", "severity": "high"})
        m = re.search(r"within (\d+) days", tl)
        if m:
            rules.append({**base, "id": f"R{cid}-window", "type": "submission_window", "days": int(m.group(1)), "severity": "medium"})
        if "alcohol" in tl and "not" in tl:
            rules.append({**base, "id": f"R{cid}-alcohol", "type": "alcohol_ban", "severity": "high"})
        if "weekend" in tl and "not" in tl:
            rules.append({**base, "id": f"R{cid}-weekend", "type": "weekend_ban", "category": _cat(t) or "Meals", "severity": "medium"})
        if amt and re.search(r"up to|maximum|capped|limit", tl) and re.search(r"per (day|night|trip|person)", tl):
            per = re.search(r"per (?:person per )?(day|night|trip)", tl)
            rules.append({**base, "id": f"R{cid}-cap", "type": "cap", "category": _cat(t), "amount": amt, "per": per.group(1) if per else "claim", "severity": "medium"})
        if amt and "auto" in tl and "approv" in tl:
            rules.append({**base, "id": f"R{cid}-auto", "type": "auto_approve_limit", "amount": amt})
        elif amt and "approval" in tl and "above" in tl:
            lvl = "finance" if "finance" in tl else "manager"
            rules.append({**base, "id": f"R{cid}-approval", "type": "approval_threshold", "amount": amt, "level": lvl})
        if "splitting" in tl or "split" in tl:
            rules.append({**base, "id": f"R{cid}-split", "type": "split_prohibited", "severity": "high"})
        if "city" in tl and ("location" in tl or "scheduled" in tl):
            rules.append({**base, "id": f"R{cid}-location", "type": "location_match", "severity": "high"})
    return {"clauses": clauses, "rules": rules}


def retrieve(clauses, query: str, k=3):
    if not clauses:
        return []
    q = embed(query)
    scored = [(float(q @ embed(c["text"] + " " + c.get("section", ""))), c) for c in clauses]
    scored.sort(key=lambda x: -x[0])
    return [{"clause_id": c["id"], "text": c["text"], "score": round(s, 3)} for s, c in scored[:k] if s > 0.02]


def evaluate(compiled: dict, claim: dict) -> dict:
    rules, clauses = compiled["rules"], compiled["clauses"]
    cat = claim.get("category")
    amt = float(claim.get("amount") or 0)
    viol, auto_limit, approvals = [], None, []
    dt = date.fromisoformat(claim["expense_date"]) if claim.get("expense_date") else None
    sub = date.fromisoformat(claim["submitted_date"]) if claim.get("submitted_date") else date.today()

    def v(r, msg, sev=None):
        viol.append({"rule_id": r["id"], "type": r["type"], "clause_id": r["clause_id"], "clause_text": r["clause_text"], "severity": sev or r.get("severity", "medium"), "message": msg})

    for r in rules:
        t = r["type"]
        if t == "gstin_required" and not claim.get("has_gstin"):
            v(r, "The bill has no valid GSTIN, so it is not a valid GST invoice")
        elif t == "submission_window" and dt and (sub - dt).days > r["days"]:
            v(r, f"Submitted {(sub - dt).days} days after the expense; the window is {r['days']} days")
        elif t == "alcohol_ban" and claim.get("alcohol_items"):
            v(r, "Alcohol items found on the bill: " + ", ".join(sorted(set(claim["alcohol_items"]))))
        elif t == "weekend_ban" and dt and dt.weekday() >= 5 and (cat == r.get("category")) and not claim.get("preapproved"):
            v(r, f"{cat} expense dated {dt.strftime('%A')} ({dt.isoformat()}), a weekend")
        elif t == "cap" and (r.get("category") in (None, cat)):
            if r["per"] == "day":
                day_total = amt + float(claim.get("same_day_total") or 0)
                if day_total > r["amount"]:
                    v(r, f"Day total Rs. {day_total:,.0f} for {cat} exceeds the Rs. {r['amount']:,.0f} daily cap")
            elif amt > r["amount"]:
                v(r, f"Rs. {amt:,.0f} exceeds the Rs. {r['amount']:,.0f} per-{r['per']} cap for {cat}")
        elif t == "auto_approve_limit":
            auto_limit = r["amount"]
        elif t == "approval_threshold" and amt > r["amount"]:
            approvals.append(r["level"])
    query = f"{cat} expense Rs {amt:.0f} " + " ".join(claim.get("alcohol_items") or []) + (" weekend" if dt and dt.weekday() >= 5 else "") + ("" if claim.get("has_gstin") else " gstin invoice")
    return {
        "violations": viol,
        "auto_approve_limit": auto_limit,
        "approval_levels": sorted(set(approvals)),
        "citations": retrieve(clauses, query, 3),
    }
