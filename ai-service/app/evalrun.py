"""Eval suite: measures fraud-catch rate on labelled synthetic receipts (reproducible seed)."""
import io
import random
import time
from datetime import date
from PIL import Image
from . import synth, ocr, extract, forensics, policy

DEFAULT_POLICY = open(__file__.replace("evalrun.py", "default_policy.txt")).read()
COMPILED = policy.compile_policy(DEFAULT_POLICY)


def analyze_raw(raw: bytes):
    img = Image.open(io.BytesIO(raw))
    text, words = ocr.run(img)
    f = extract.parse(text)
    return {"fields": f, "confidence": extract.confidence(f, words), "forensics": forensics.analyze(img, raw, words), "consistency": extract.consistency(f)}


def flagged_reasons(a, claimed, seen_hashes, comp=COMPILED):
    reasons = []
    f = a["fields"]
    if a["forensics"]["score"] >= 0.5:
        reasons.append("tamper")
    if not a["consistency"]["ok"]:
        reasons.append("arithmetic")
    if f.get("total") and claimed and abs(f["total"] - claimed) / max(claimed, 1) > 0.02:
        reasons.append("mismatch")
    ph = a["forensics"]["phash"]
    if any(forensics.duplicate_kind(ph, f, h, hf) for h, hf in seen_hashes):
        reasons.append("duplicate")
    pv = policy.evaluate(comp, {"category": f.get("category"), "amount": claimed, "expense_date": f.get("date"), "submitted_date": f.get("date"), "has_gstin": bool(f.get("gstin")), "alcohol_items": f.get("alcohol_items")})["violations"]
    if pv:
        reasons.append("policy")
    return reasons


def run(per_type: int = 6, seed: int = 11) -> dict:
    t0 = time.time()
    rng = random.Random(seed)
    clean_hashes, results = [], {k: {"n": 0, "caught": 0} for k in ("clean", "duplicate", "tamper_naive", "tamper_careful", "amount_mismatch", "policy_violation")}

    def mk(**kw):
        spec = synth.make_spec(rng, **kw)
        img, box = synth.render(spec, rng)
        return spec, box, synth.to_jpeg(img)

    def rec(kind, hit):
        results[kind]["n"] += 1
        results[kind]["caught"] += int(hit)

    # clean baseline (also the "already seen" pool for duplicates). Weekday meals under cap only.
    pool = []
    for _ in range(per_type):
        while True:
            spec, box, raw = mk(category=rng.choice(["Meals", "Travel", "Supplies"]), d=date(2026, 11, rng.choice([2, 3, 4, 5, 6, 9, 10, 11, 12, 13])))
            if spec["total"] < 1000:
                break
        a = analyze_raw(raw)
        rec("clean", bool(flagged_reasons(a, spec["total"], clean_hashes)))
        clean_hashes.append((a["forensics"]["phash"], a["fields"]))
        pool.append((spec, box, raw))
    for spec, box, raw in pool:
        a = analyze_raw(synth.variant_duplicate(raw, rng))
        rec("duplicate", "duplicate" in flagged_reasons(a, spec["total"], clean_hashes))
    for careful, key in ((False, "tamper_naive"), (True, "tamper_careful")):
        for spec, box, raw in pool:
            new = round(spec["total"] + rng.choice([300, 450, 800, 1200]), 2)
            tr = synth.tamper(raw, spec, new, box, careful=careful, rng=rng)
            a = analyze_raw(tr)
            r = flagged_reasons(a, new, [])
            rec(key, bool(set(r) & {"tamper", "arithmetic"}))
    for spec, box, raw in pool:
        a = analyze_raw(raw)
        r = flagged_reasons(a, round(spec["total"] * rng.choice([1.15, 1.3, 1.6]), 2), [])
        rec("amount_mismatch", "mismatch" in r)
    for i in range(per_type):
        kw = {"alcohol": True, "category": "Meals", "d": date(2026, 11, 10)} if i % 2 == 0 else {"no_gstin": True, "category": "Supplies", "d": date(2026, 11, 11)}
        spec, box, raw = mk(**kw)
        a = analyze_raw(raw)
        rec("policy_violation", "policy" in flagged_reasons(a, spec["total"], []))
    fraud_n = sum(v["n"] for k, v in results.items() if k != "clean")
    caught = sum(v["caught"] for k, v in results.items() if k != "clean")
    fp = results["clean"]["caught"]
    cn = results["clean"]["n"]
    precision = caught / (caught + fp) if caught + fp else 0
    recall = caught / fraud_n if fraud_n else 0
    for k, v in results.items():
        v["rate"] = round(v["caught"] / v["n"], 3) if v["n"] else 0
    return {
        "per_type": results,
        "summary": {"fraud_samples": fraud_n, "caught": caught, "recall": round(recall, 3), "precision": round(precision, 3),
                    "false_positive_rate": round(fp / cn, 3) if cn else 0,
                    "f1": round(2 * precision * recall / (precision + recall), 3) if precision + recall else 0},
        "seed": seed, "seconds": round(time.time() - t0, 1), "note": "Synthetic receipts, heuristic detectors. Careful edits that preserve noise and fonts are caught by arithmetic checks, not pixels.",
    }
