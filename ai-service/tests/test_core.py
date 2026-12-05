import random
from datetime import date
from app import policy, extract, nlsql, anomaly, decision
P = open("app/default_policy.txt").read()


def test_policy_compiles_all_rule_types():
    c = policy.compile_policy(P)
    types = {r["type"] for r in c["rules"]}
    assert {"gstin_required", "submission_window", "alcohol_ban", "weekend_ban", "cap", "auto_approve_limit", "approval_threshold", "split_prohibited", "location_match"} <= types


def test_policy_violations_cite_clauses():
    c = policy.compile_policy(P)
    r = policy.evaluate(c, {"category": "Meals", "amount": 900, "expense_date": "2026-11-14", "submitted_date": "2026-11-16", "has_gstin": False, "alcohol_items": ["beer"], "same_day_total": 300})
    ids = {v["clause_id"] for v in r["violations"]}
    assert {"1.1", "2.2", "2.3", "2.1"} <= ids


def test_nlsql_blocks_writes_and_templates_work():
    sql, _ = nlsql.fallback("who spent the most on travel in Q3", date(2026, 12, 5))
    assert "Travel" in sql and "2026-07-01" in sql
    for bad in ("DROP TABLE users", "select * from users", "select 1; select 2"):
        try:
            nlsql.validate(bad)
            assert False
        except ValueError:
            pass


def test_consistency_catches_edited_total():
    f = {"total": 1456.24, "subtotal": 625.0, "tax": 31.24, "items": []}
    assert not extract.consistency(f)["ok"]


def test_anomaly_flags_outlier():
    rng = random.Random(1)
    hist = [{"employee_id": i % 6, "category": "Meals", "amount": rng.uniform(150, 600), "dow": rng.randint(0, 4)} for i in range(80)]
    s = anomaly.score_claim({"employee_id": 99, "category": "Meals", "amount": 9000, "dow": 6}, hist)
    assert s["score"] > 0.5


def test_decider_auto_approves_clean_small_claim():
    a = {"confidence": 0.95, "fields": {"merchant": "X", "date": "2026-11-10", "total": 300, "items": []}, "consistency": {"ok": True, "issues": []}, "forensics": {"score": 0.0, "reasons": [], "signals": {}}}
    out = decision.decide({"amount": 300}, a, {"violations": [], "auto_approve_limit": 2000, "approval_levels": [], "citations": []}, {"score": 0.0}, {})
    assert out["route"] == "auto_approve"
    out = decision.decide({"amount": 300}, a, {"violations": [], "auto_approve_limit": 2000, "approval_levels": []}, {"score": 0}, {"duplicate": {"kind": "exact", "of_claim_id": 3}})
    assert out["route"] == "human_review" and out["recommended_action"] == "reject"
