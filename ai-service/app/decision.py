"""Multi-agent review pipeline: extractor -> policy checker -> fraud analyst -> decider.

Each agent is a pure function that emits a structured verdict, so the whole trace is stored
and shown in the UI. The decider routes: auto-approve (low risk, high confidence), human
queue (everything uncertain or risky), with a recommended action and a confidence score.
"""
from . import llm

SEV_W = {"critical": 1.0, "high": 0.75, "medium": 0.45, "low": 0.2}


def build_flags(sig: dict, analysis: dict, policy: dict, anomaly: dict) -> list:
    flags = []

    def add(code, sev, title, detail, clause=None, evidence=None):
        flags.append({"code": code, "severity": sev, "title": title, "detail": detail, "clause": clause, "evidence": evidence or {}})

    d = sig.get("duplicate")
    if d:
        if d["kind"] == "exact":
            add("DUPLICATE_EXACT", "critical", "Same receipt file already submitted", f"Identical file to claim {d['of_claim_id']} (same SHA-256).", evidence=d)
        elif d["kind"] == "near":
            add("DUPLICATE_NEAR", "high", "Near-duplicate receipt image", f"Looks like claim {d['of_claim_id']} (perceptual hash distance {d['distance']}). Resized, cropped or re-saved copy.", evidence=d)
        else:
            add("DUPLICATE_FIELDS", "high", "Same bill details submitted before", f"Invoice, merchant and amount match claim {d['of_claim_id']}.", evidence=d)
    mm = sig.get("mismatch")
    if mm:
        sev = "high" if mm["diff_pct"] > 10 else "medium"
        add("AMOUNT_MISMATCH", sev, "Claimed amount differs from the receipt", f"Claimed Rs. {mm['claimed']:,.2f} but the receipt total is Rs. {mm['receipt']:,.2f} (difference {mm['diff_pct']:.0f}%).", evidence=mm)
    sp = sig.get("split")
    if sp:
        add("SPLIT_BILL", "high", "Possible bill splitting", f"{sp['count']} claims at the same merchant within {sp['window_hours']}h total Rs. {sp['total']:,.0f}, each under the Rs. {sp['limit']:,.0f} approval limit.", evidence=sp)
    im = sig.get("impossible")
    if im:
        add("IMPOSSIBLE_CLAIM", "high", "Expense location conflicts with the work calendar", f"Receipt city is {im['receipt_city']}, but the calendar places the employee in {im['calendar_city']} on {im['date']}.", evidence=im)
    if analysis.get("forensics", {}).get("score", 0) >= 0.5:
        f = analysis["forensics"]
        add("TAMPERED_RECEIPT", "critical" if f["score"] >= 0.75 else "high", "Receipt image shows signs of editing", "; ".join(f["reasons"]) or "Image forensics score is high.", evidence={"score": f["score"], "signals": f["signals"]})
    cons = analysis.get("consistency") or {}
    if cons and not cons.get("ok", True):
        add("ARITHMETIC_INCONSISTENT", "high", "Receipt amounts do not add up", "; ".join(cons["issues"]), evidence=cons)
    for v in policy.get("violations", []):
        add("POLICY_" + v["type"].upper(), v["severity"], "Policy violation: " + v["type"].replace("_", " "), v["message"], clause={"id": v["clause_id"], "text": v["clause_text"]})
    if anomaly.get("score", 0) >= 0.5:
        add("SPEND_ANOMALY", "medium", "Unusual amount for this category", "; ".join(anomaly.get("reasons") or ["Statistical outlier"]), evidence={"peer_z": anomaly.get("peer_z"), "iforest": anomaly.get("iforest")})
    return flags


def decide(claim: dict, analysis: dict, policy: dict, anomaly: dict, sig: dict) -> dict:
    flags = build_flags(sig, analysis, policy, anomaly)
    ext_conf = analysis.get("confidence", 0.0)
    trace = []
    miss = [k for k in ("merchant", "date", "total") if not analysis.get("fields", {}).get(k)]
    trace.append({"agent": "Extractor", "verdict": "ok" if ext_conf >= 0.7 and not miss else "uncertain", "confidence": ext_conf,
                  "summary": f"Read {len(analysis.get('fields', {}).get('items', []))} line items, total Rs. {analysis.get('fields', {}).get('total')}." + (f" Missing: {', '.join(miss)}." if miss else "")})
    pv = policy.get("violations", [])
    trace.append({"agent": "Policy checker", "verdict": "violations" if pv else "compliant", "confidence": 0.9,
                  "summary": ("; ".join(f"[{v['clause_id']}] {v['message']}" for v in pv)) if pv else "No policy rule broken.",
                  "citations": policy.get("citations", [])})
    fraud_flags = [f for f in flags if not f["code"].startswith("POLICY_")]
    fraud = max([SEV_W[f["severity"]] for f in fraud_flags], default=0.0)
    fraud = min(1.0, fraud + 0.08 * max(0, len(fraud_flags) - 1))
    trace.append({"agent": "Fraud analyst", "verdict": "suspicious" if fraud >= 0.5 else "clean", "confidence": round(0.6 + 0.4 * fraud, 2),
                  "summary": "; ".join(f["title"] for f in fraud_flags) or "No duplicate, tamper, mismatch, split or location signals."})
    pol = max([SEV_W[v["severity"]] for v in pv], default=0.0)
    risk = round(100 * min(1.0, max(fraud, 0.8 * pol, anomaly.get("score", 0) * 0.6, 1 - ext_conf if ext_conf < 0.7 else 0)), 1)
    amount = float(claim.get("amount") or 0)
    limit = policy.get("auto_approve_limit") or 0
    levels = policy.get("approval_levels", [])
    if risk >= 75 or any(f["severity"] == "critical" for f in flags):
        action, route = "reject", "human_review"
    elif any(v["severity"] == "high" for v in pv):
        action, route = "reject", "human_review"
    elif flags or ext_conf < 0.7 or amount > limit:
        action, route = ("approve" if risk < 45 else "reject"), "human_review"
    else:
        action, route = "approve", "auto_approve"
    conf = round(min(0.99, 0.5 + abs(risk - 40) / 100 + (0.15 if ext_conf >= 0.8 else 0)), 2)
    if route == "auto_approve":
        conf = round(min(0.99, 0.75 + 0.2 * ext_conf), 2)
    reasons = [f["title"] for f in flags[:4]]
    if route == "auto_approve":
        summary = "Low risk and within the auto-approval limit. Approved automatically."
    elif not flags and amount > limit:
        summary = f"Clean claim but above the Rs. {limit:,.0f} auto-approval limit, so a manager confirms." + (f" Needs {' and '.join(levels)} approval." if levels else "")
    else:
        summary = f"Sent to human review (risk {risk:.0f}/100). Recommended: {action}. " + ("; ".join(reasons) if reasons else "Low extraction confidence.")
    if llm.enabled() and flags:
        out = llm.chat_json("You are an expense auditor. Reply JSON {\"summary\": str} with a 2 sentence plain explanation for the finance reviewer. Use only the facts given.", str({"flags": [(f["title"], f["detail"]) for f in flags], "risk": risk, "recommended": action}))
        if out and isinstance(out.get("summary"), str):
            summary = out["summary"]
    trace.append({"agent": "Decider", "verdict": route, "confidence": conf, "summary": summary})
    return {"route": route, "recommended_action": action, "confidence": conf, "risk_score": risk, "flags": flags, "trace": trace, "summary": summary, "approval_levels": levels}
