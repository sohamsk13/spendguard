import io
import os
import random
from datetime import date
from typing import Any, Optional
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel
from PIL import Image
from . import ocr, extract, forensics, policy, anomaly, decision, nlsql, synth, evalrun, llm

app = FastAPI(title="SpendGuard AI service", version="1.0")
_eval_cache: dict = {}
_policy_cache: dict = {}


def compiled(text: str):
    key = hash(text)
    if key not in _policy_cache:
        _policy_cache.clear()
        _policy_cache[key] = policy.compile_policy(text)
    return _policy_cache[key]


@app.get("/health")
def health():
    return {"ok": True, "llm": llm.enabled(), "llm_model": llm.MODEL if llm.enabled() else None, "llm_stats": llm.STATS, "version": app.version}


@app.post("/v1/analyze")
async def analyze(file: UploadFile = File(...)):
    raw = await file.read()
    if len(raw) > 8_000_000:
        raise HTTPException(413, "File too large")
    try:
        img = Image.open(io.BytesIO(raw))
        img.load()
    except Exception:
        raise HTTPException(422, "Not a readable image")
    text, words = ocr.run(img)
    f = extract.llm_refine(text, extract.parse(text))
    return {
        "ocr_text": text, "fields": f, "confidence": extract.confidence(f, words),
        "consistency": extract.consistency(f), "forensics": forensics.analyze(img, raw, words),
    }


class PolicyReq(BaseModel):
    text: str


@app.post("/v1/policy/compile")
def policy_compile(r: PolicyReq):
    c = compiled(r.text)
    return {"clauses": c["clauses"], "rules": c["rules"]}


class EvalPolicyReq(BaseModel):
    policy_text: str
    claim: dict


@app.post("/v1/policy/evaluate")
def policy_evaluate(r: EvalPolicyReq):
    return policy.evaluate(compiled(r.policy_text), r.claim)


class AnomalyReq(BaseModel):
    claim: dict
    history: list


@app.post("/v1/anomaly")
def anomaly_score(r: AnomalyReq):
    return anomaly.score_claim(r.claim, r.history)


class RiskReq(BaseModel):
    employees: list


@app.post("/v1/risk")
def risk(r: RiskReq):
    return {"employees": anomaly.risk_scores(r.employees)}


class DecideReq(BaseModel):
    claim: dict
    analysis: dict
    policy: dict
    anomaly: dict
    signals: dict


@app.post("/v1/decide")
def decide(r: DecideReq):
    return decision.decide(r.claim, r.analysis, r.policy, r.anomaly, r.signals)


class AskReq(BaseModel):
    question: str


@app.post("/v1/nlsql")
def ask(r: AskReq):
    try:
        sql, explanation, mode = nlsql.to_sql(r.question[:300])
    except ValueError as e:
        raise HTTPException(422, str(e))
    return {"sql": sql, "explanation": explanation, "mode": mode}


class SynthReq(BaseModel):
    kind: str = "clean"  # clean | alcohol | no_gstin | tampered | duplicate_of
    seed: int = 0
    category: Optional[str] = None
    amount_delta: float = 0.0
    expense_date: Optional[str] = None
    city: Optional[str] = None
    merchant: Optional[str] = None
    invoice: Optional[str] = None
    room_rate: Optional[float] = None


@app.post("/v1/synth/receipt")
def synth_receipt(r: SynthReq):
    rng = random.Random(r.seed)
    d = date.fromisoformat(r.expense_date) if r.expense_date else None
    items = [("Room charges night", 1, r.room_rate)] if r.room_rate else None
    spec = synth.make_spec(rng, category=r.category, alcohol=(r.kind == "alcohol"), no_gstin=(r.kind == "no_gstin"), d=d, city=r.city, merchant=r.merchant, invoice=r.invoice, items_override=items)
    img, box = synth.render(spec, rng)
    raw = synth.to_jpeg(img)
    claimed = spec["total"]
    if r.kind == "tampered":
        claimed = round(spec["total"] + (r.amount_delta or 600), 2)
        raw = synth.tamper(raw, spec, claimed, box, careful=False, rng=rng)
    elif r.kind == "duplicate_of":
        raw = synth.variant_duplicate(raw, rng)
    return Response(raw, media_type="image/jpeg", headers={"X-Claimed-Amount": str(claimed), "X-Merchant": spec["merchant"], "X-Category": spec["category"], "X-Date": spec["date"].isoformat(), "X-City": spec["city"]})


@app.post("/v1/eval/run")
def eval_run(per_type: int = 6, force: bool = False):
    per_type = max(2, min(per_type, 12))
    if force or per_type not in _eval_cache:
        _eval_cache[per_type] = evalrun.run(per_type)
    return _eval_cache[per_type]
