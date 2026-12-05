"""Spending anomaly detection: isolation forest per category + robust peer z-scores."""
import math
import numpy as np
from sklearn.ensemble import IsolationForest


def _feat(r):
    a = float(r["amount"])
    return [math.log1p(a), int(r.get("dow", 0)), 1 if int(r.get("dow", 0)) >= 5 else 0, 1 if a >= 500 and a % 100 == 0 else 0]


def score_claim(claim: dict, history: list) -> dict:
    same = [h for h in history if h["category"] == claim["category"]]
    peers = [h for h in same if h["employee_id"] != claim["employee_id"]]
    out = {"score": 0.0, "peer_z": 0.0, "iforest": None, "reasons": [], "n_history": len(same)}
    if len(peers) >= 8:
        la = np.log1p([float(p["amount"]) for p in peers])
        med = np.median(la)
        mad = np.median(np.abs(la - med)) * 1.4826 + 0.15
        z = (math.log1p(float(claim["amount"])) - med) / mad
        out["peer_z"] = round(float(z), 2)
        if z > 2.5:
            out["reasons"].append(f"Amount is {z:.1f} robust deviations above the peer norm for {claim['category']}")
    if len(same) >= 25:
        X = np.array([_feat(h) for h in same])
        m = IsolationForest(n_estimators=120, contamination="auto", random_state=7).fit(X)
        raw = -m.score_samples(np.array([_feat(claim)]))[0]
        train = -m.score_samples(X)
        pct = float((train < raw).mean())
        out["iforest"] = round(pct, 3)
        if pct > 0.93:
            out["reasons"].append("Claim is in the most unusual 7% of historical claims for this category")
    comps = [min(1.0, max(0.0, (out["peer_z"] - 1.5) / 3.5))]
    if out["iforest"] is not None:
        comps.append(max(0.0, (out["iforest"] - 0.8) / 0.2))
    out["score"] = round(max(comps), 3)
    return out


def risk_scores(emps: list) -> list:
    """emps: aggregate rows per employee. Score 0-100 = weighted pattern risk vs peers."""
    if not emps:
        return []
    spend = np.array([e["total_spend"] for e in emps], dtype=float)
    med = np.median(spend)
    mad = np.median(np.abs(spend - med)) * 1.4826 + max(1.0, med * 0.1)
    out = []
    for e, s in zip(emps, spend):
        n = max(1, e["claims"])
        zspend = max(0.0, (s - med) / mad)
        factors = {
            "flagged_rate": min(1.0, e["flagged"] / n * 2.0),
            "rejected_rate": min(1.0, e["rejected"] / n * 3.0),
            "weekend_share": min(1.0, e["weekend"] / n * 2.0),
            "round_amount_share": min(1.0, e["round"] / n * 2.0),
            "spend_vs_peers": min(1.0, zspend / 3.0),
            "avg_anomaly": min(1.0, e["avg_anomaly"] * 1.2),
        }
        w = {"flagged_rate": .30, "rejected_rate": .15, "weekend_share": .10, "round_amount_share": .10, "spend_vs_peers": .15, "avg_anomaly": .20}
        sc = sum(factors[k] * w[k] for k in w)
        top = sorted(factors.items(), key=lambda kv: -kv[1] * w[kv[0]])[:3]
        out.append({"employee_id": e["employee_id"], "risk": round(sc * 100, 1), "factors": {k: round(v, 2) for k, v in factors.items()}, "drivers": [k for k, v in top if v > 0.2]})
    return out
