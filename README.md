# SpendGuard

**Live demo: https://spendguard-web-sk13.onrender.com** — free tier, first load can take about a minute. Demo logins are below.

AI expense reimbursement that reviews every claim before a human does. An employee uploads a receipt. The system reads it, checks it against the company policy, looks for fraud, and routes only the risky claims to a person, with the reason and the policy clause.

All data in this repo is synthetic. Nothing comes from a real company.

![Dashboard](docs/dashboard.png)
![Review queue](docs/queue.png)

**Demo:** the button below the review queue submits nine synthetic receipts, one per fraud scenario, and the queue re-sorts by risk.

https://github.com/user-attachments/assets/5188ec6a-2c11-483c-9a52-a7a0cfe584f1


## What it catches

| Check | How |
| --- | --- |
| Duplicate receipts | SHA-256 for exact files; perceptual hash (DCT) confirmed by merchant and total for re-saved, resized or cropped copies |
| Edited or tampered receipts | Error-level analysis, background-noise inconsistency, digit-size inconsistency from OCR boxes, editor/generator metadata, and arithmetic checks (items to subtotal, subtotal + tax to total) |
| Amount mismatch | Claimed amount vs the total read from the receipt |
| Policy violations | Plain-English policy compiled into typed rules (caps, alcohol, weekend, GSTIN, submission window). Every violation cites the clause. |
| Impossible claims | Receipt city vs the employee's work calendar for that day |
| Bill splitting | Several claims at one merchant within 48h that together pass an approval limit |
| Spend anomalies | Isolation forest per category plus robust peer z-scores |
| Risky employees | 0 to 100 risk score from flag rate, rejections, weekend and round-number habits, spend vs peers |

## Architecture

```
React + TypeScript (Vite, Recharts)
        |  REST + SSE (live pipeline)
NestJS API  ---- BullMQ + Redis (retries, exponential backoff, dead-letter set)
  RBAC (employee / manager / finance), idempotency keys, rate limiting,
  hash-chained audit log, claims workflow, analytics, read-only NL-to-SQL
        |  HTTP
FastAPI AI service (Docker, tesseract OCR)
  extraction -> forensics -> policy RAG -> anomaly -> multi-agent decision
        |
PostgreSQL (claims, receipts, events, audit, policy versions)
```

Pipeline for each claim (a queued job, retried up to 3 times):

1. Extractor: OCR to schema-validated JSON with a confidence score. If `LLM_API_KEY` is set, an LLM fills gaps.
2. Forensics and cross-claim signals: duplicates, splits, calendar, amount.
3. Policy checker: clause retrieval (hashed TF-IDF cosine) plus compiled rules, with citations.
4. Anomaly detector.
5. Decider: low risk and under the auto-approval limit is auto-approved. Everything else goes to the human queue with a recommendation, confidence and an explanation.

Other features: policy editor (finance), "Ask finance" chat that turns questions into validated read-only SQL (LLM when configured, rule parser otherwise), employee risk board, audit trail with chain verification, and an eval suite.

## Eval suite

`POST /api/eval/run` (or the Eval page) generates labelled synthetic receipts (clean, duplicate, naive edit, careful edit, mismatch, policy violation) with a fixed seed and reports recall, precision and false-positive rate per scenario. The detectors are heuristics. A careful edit that keeps font and noise is caught by the arithmetic check, not by pixels. See `ai-service/app/evalrun.py`.

## Run locally

```bash
docker compose up --build        # web on :5173, api on :4000, ai on :8000
```

**Live demo:** https://spendguard-web-sk13.onrender.com (free tier, first load can take about a minute while services wake up).

Demo logins (password `demo1234`): `vikram@spendguard.demo` (finance), `anita@spendguard.demo` (manager), `priya@spendguard.demo` (employee). The "Run fraud demo" button submits nine synthetic receipts, one per scenario.

Without Docker: start Postgres and Redis, then

```bash
cd ai-service && pip install -r requirements.txt && uvicorn app.main:app --port 8000   # needs tesseract
cd api && npm i && npm run build && DATABASE_URL=... REDIS_URL=... AI_URL=http://localhost:8000 node dist/main.js
cd web && npm i && VITE_API_URL=http://localhost:4000 npm run dev
```

Tests: `cd ai-service && pytest`.

## Honest limits

- Fraud detectors are heuristics, tuned and measured on synthetic receipts only.
- Receipts are stored in Postgres (`bytea`) behind a small storage layer; swap in S3 for real volume.
- Receipt similarity uses perceptual hashes, and policy retrieval uses hashed TF-IDF vectors. No vector database is needed at this scale.
- Free hosting sleeps when idle, so the first request can take up to a minute.
