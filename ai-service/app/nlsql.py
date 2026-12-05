"""Natural-language finance questions -> safe read-only SQL over the v_claims view.

Uses an LLM when configured; otherwise a deterministic intent parser. Either way the SQL
passes the same validator (single SELECT, allow-listed view, no comments or DDL).
"""
import re
from datetime import date
from . import llm

SCHEMA = "v_claims(claim_id, employee, team, category, merchant, amount, expense_date, status, risk, flagged, created_at)"
CATS = {"travel": "Travel", "cab": "Travel", "taxi": "Travel", "meal": "Meals", "food": "Meals", "dining": "Meals", "lodging": "Lodging", "hotel": "Lodging", "suppl": "Supplies"}
MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"]
BAD = re.compile(r"(;|--|/\*|\b(insert|update|delete|drop|alter|create|grant|truncate|copy|pg_|information_schema)\b)", re.I)


def validate(sql: str) -> str:
    s = sql.strip().rstrip(";")
    if not re.match(r"^select\b", s, re.I) or BAD.search(s):
        raise ValueError("Only a single read-only SELECT is allowed")
    tables = re.findall(r"\b(?:from|join)\s+([a-z_\.]+)", s, re.I)
    if any(t.lower() != "v_claims" for t in tables):
        raise ValueError("Only v_claims may be queried")
    if not re.search(r"\blimit\b", s, re.I):
        s += " LIMIT 50"
    return s


def _period(q: str, today: date):
    m = re.search(r"\bq([1-4])\b(?:\s*(20\d\d))?", q)
    if m:
        n, y = int(m.group(1)), int(m.group(2) or today.year)
        a, b = date(y, 3 * n - 2, 1), date(y + (n == 4), 1 if n == 4 else 3 * n + 1, 1)
        return f"expense_date >= '{a}' AND expense_date < '{b}'", f"Q{n} {y}"
    for i, mn in enumerate(MONTHS):
        if mn in q:
            y = today.year if i + 1 <= today.month else today.year - 1
            a = date(y, i + 1, 1)
            b = date(y + (i == 11), (i + 2) if i < 11 else 1, 1)
            return f"expense_date >= '{a}' AND expense_date < '{b}'", f"{mn.title()} {y}"
    if "last month" in q:
        return "expense_date >= date_trunc('month', CURRENT_DATE) - interval '1 month' AND expense_date < date_trunc('month', CURRENT_DATE)", "last month"
    if "this month" in q:
        return "expense_date >= date_trunc('month', CURRENT_DATE)", "this month"
    m = re.search(r"last (\d+) days", q)
    if m:
        return f"expense_date >= CURRENT_DATE - interval '{int(m.group(1))} days'", f"last {m.group(1)} days"
    return None, "all time"


def fallback(question: str, today: date | None = None):
    q = question.lower()
    today = today or date.today()
    where, label = _period(q, today)
    conds = [where] if where else []
    cat = next((v for k, v in CATS.items() if k in q), None)
    if cat:
        conds.append(f"category = '{cat}'")
    if re.search(r"flagged|suspicious|fraud|risky", q):
        conds.append("flagged = true")
    if re.search(r"rejected", q):
        conds.append("status = 'rejected'")
    m = re.search(r"\b(?:top|first)\s+(\d+)", q)
    n = int(m.group(1)) if m else (1 if re.search(r"who .*most|highest|biggest", q) else 5)
    w = ("WHERE " + " AND ".join(conds)) if conds else ""
    desc = f"{cat + ' ' if cat else ''}{'flagged ' if 'flagged = true' in conds else ''}spend, {label}"
    if re.search(r"how many|count|number of", q):
        return f"SELECT count(*) AS claims, COALESCE(sum(amount),0) AS total FROM v_claims {w}", f"Claim count and total, {desc}"
    if re.search(r"by team|per team|each team|which team", q):
        return f"SELECT team, count(*) AS claims, round(sum(amount),0) AS total FROM v_claims {w} GROUP BY team ORDER BY total DESC", f"Total by team, {desc}"
    if re.search(r"by category|per category|each category|breakdown", q):
        return f"SELECT category, count(*) AS claims, round(sum(amount),0) AS total FROM v_claims {w} GROUP BY category ORDER BY total DESC", f"Total by category, {desc}"
    if re.search(r"average|avg|mean", q):
        return f"SELECT category, round(avg(amount),0) AS avg_claim, count(*) AS claims FROM v_claims {w} GROUP BY category ORDER BY avg_claim DESC", f"Average claim by category, {desc}"
    if re.search(r"merchant|vendor", q):
        return f"SELECT merchant, count(*) AS claims, round(sum(amount),0) AS total FROM v_claims {w} GROUP BY merchant ORDER BY total DESC LIMIT {n}", f"Top merchants, {desc}"
    if re.search(r"who|employee|person|people|top", q):
        return f"SELECT employee, team, count(*) AS claims, round(sum(amount),0) AS total FROM v_claims {w} GROUP BY employee, team ORDER BY total DESC LIMIT {n}", f"Top employees by {desc}"
    return f"SELECT COALESCE(sum(amount),0) AS total, count(*) AS claims FROM v_claims {w}", f"Total {desc}"


def to_sql(question: str):
    if llm.enabled():
        out = llm.chat_json(
            f"Translate the finance question to ONE PostgreSQL SELECT over {SCHEMA}. Amounts are INR. Today is {date.today()}. Reply JSON {{\"sql\": str, \"explanation\": str}}. No other tables.",
            question,
        )
        if out and isinstance(out.get("sql"), str):
            try:
                return validate(out["sql"]), str(out.get("explanation", "")), "llm"
            except ValueError:
                pass
    sql, exp = fallback(question)
    return validate(sql), exp, "rules"
