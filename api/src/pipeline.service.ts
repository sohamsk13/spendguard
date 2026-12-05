import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Queue, Worker, Job } from 'bullmq';
import IORedis from 'ioredis';
import { cfg } from './config';
import { Db } from './db.service';
import { AiClient } from './ai.client';
import { Events } from './events.service';
import { Audit } from './audit.service';

export const hamming = (a: string, b: string) => {
  let d = Math.abs((a || '').length - (b || '').length);
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) d++;
  return d;
};
const pyDow = (iso: string) => (new Date(iso + 'T00:00:00Z').getUTCDay() + 6) % 7; // Monday = 0

const ATTEMPTS = 3;

@Injectable()
export class Pipeline implements OnModuleInit, OnModuleDestroy {
  log = new Logger('Pipeline');
  mode: 'bullmq' | 'inline' = 'inline';
  queue?: Queue;
  worker?: Worker;
  conn?: IORedis;
  constructor(private db: Db, private ai: AiClient, private ev: Events, private audit: Audit) {}

  async onModuleInit() {
    if (!cfg.redis) return this.log.warn('REDIS_URL not set: running pipeline inline (no queue)');
    try {
      const conn = new IORedis(cfg.redis, { maxRetriesPerRequest: null, connectTimeout: 6000, retryStrategy: () => null, tls: cfg.redis.startsWith('rediss') ? {} : undefined });
      conn.on('error', () => undefined);
      await conn.ping();
      this.conn = conn;
      const connection = new IORedis(cfg.redis, { maxRetriesPerRequest: null, tls: cfg.redis.startsWith('rediss') ? {} : undefined });
      connection.on('error', (e) => this.log.warn('redis: ' + e.message));
      this.queue = new Queue('claims', { connection: conn, defaultJobOptions: { attempts: ATTEMPTS, backoff: { type: 'exponential', delay: 4000 }, removeOnComplete: 200, removeOnFail: false } });
      this.worker = new Worker('claims', (job: Job) => this.process(job.data.claimId, job.attemptsMade + 1), { connection, concurrency: 2 });
      this.worker.on('failed', async (job, err) => {
        if (job && job.attemptsMade >= ATTEMPTS) await this.fail(job.data.claimId, err.message, true);
      });
      this.mode = 'bullmq';
      this.log.log('BullMQ queue "claims" ready (attempts=3, exponential backoff, failed jobs kept as dead-letter set)');
    } catch (e: any) {
      this.log.warn('Redis unavailable (' + e.message + '): running pipeline inline');
    }
  }
  async onModuleDestroy() {
    await this.worker?.close();
    await this.queue?.close();
    this.conn?.disconnect();
  }

  async enqueue(claimId: number, delayMs = 0) {
    if (this.queue) {
      await this.queue.add('process', { claimId }, { jobId: `claim-${claimId}-${Date.now()}`, delay: delayMs });
      return;
    }
    const run = async () => {
      for (let n = 1; n <= ATTEMPTS; n++) {
        try { return await this.process(claimId, n); } catch (e: any) {
          if (n === ATTEMPTS) return this.fail(claimId, e.message, true);
          await new Promise((r) => setTimeout(r, 3000 * 2 ** (n - 1)));
        }
      }
    };
    setTimeout(() => void run(), delayMs);
  }

  async counts() {
    if (!this.queue) return { mode: this.mode };
    return { mode: this.mode, ...(await this.queue.getJobCounts('waiting', 'active', 'delayed', 'completed', 'failed')) };
  }
  async deadLetters() {
    if (!this.queue) return [];
    const jobs = await this.queue.getFailed(0, 20);
    return jobs.map((j) => ({ id: j.id, claim_id: j.data.claimId, reason: j.failedReason, attempts: j.attemptsMade, at: j.finishedOn }));
  }

  async fail(claimId: number, msg: string, final: boolean) {
    await this.db.q("UPDATE claims SET status = CASE WHEN $2 THEN 'failed' ELSE status END, last_error = $3 WHERE id = $1", [claimId, final, msg.slice(0, 500)]);
    await this.ev.emit(claimId, 'pipeline', 'error', final ? `Processing failed after ${ATTEMPTS} attempts: ${msg.slice(0, 160)}. Moved to the dead-letter set.` : `Attempt failed, retrying: ${msg.slice(0, 120)}`);
    if (final) await this.audit.log('system', 'claim.failed', 'claim', claimId, { error: msg.slice(0, 200) });
  }

  async process(claimId: number, attempt: number) {
    const c = await this.db.one('SELECT * FROM claims WHERE id = $1', [claimId]);
    if (!c) return;
    if (['approved', 'rejected', 'auto_approved', 'needs_review'].includes(c.status) && c.decision) return; // idempotent: already processed
    try {
      await this.run(c, attempt);
    } catch (e: any) {
      await this.db.q('UPDATE claims SET last_error=$2 WHERE id=$1', [claimId, String(e.message).slice(0, 500)]);
      if (attempt < ATTEMPTS) await this.fail(claimId, e.message, false);
      throw e;
    }
  }

  private async run(c: any, attempt: number) {
    const id = c.id;
    await this.db.q("UPDATE claims SET status='processing', attempts=$2 WHERE id=$1", [id, attempt]);
    if (attempt > 1) await this.ev.emit(id, 'pipeline', 'info', `Retry attempt ${attempt} of ${ATTEMPTS}`);
    const rec = await this.db.one('SELECT * FROM receipts WHERE id=$1', [c.receipt_id]);

    // 1. Extraction + forensics
    await this.ev.emit(id, 'extract', 'running', 'Reading the receipt (OCR + structured extraction)');
    const a = await this.ai.analyze(rec.data, rec.mime || 'image/jpeg');
    const f = a.fields || {};
    const expense = c.expense_date ? String(c.expense_date).slice(0, 10) : f.date || new Date().toISOString().slice(0, 10);
    await this.db.q('UPDATE receipts SET phash=$2, dhash=$3 WHERE id=$1', [rec.id, a.forensics.phash, a.forensics.dhash]);
    await this.db.q('UPDATE claims SET extracted=$2, forensics=$3, receipt_total=$4, merchant=COALESCE($5,merchant), category=COALESCE(category,$6), expense_date=$7, city=$8 WHERE id=$1',
      [id, JSON.stringify({ ...f, confidence: a.confidence, consistency: a.consistency }), JSON.stringify(a.forensics), f.total ?? null, f.merchant ?? null, f.category ?? null, expense, f.city ?? null]);
    await this.ev.emit(id, 'extract', 'done', `${f.merchant || 'Unknown merchant'}, Rs. ${f.total ?? '?'} on ${f.date || '?'} (confidence ${Math.round((a.confidence || 0) * 100)}%)`, { merchant: f.merchant, total: f.total, date: f.date, items: f.items?.length, confidence: a.confidence });
    await this.ev.emit(id, 'forensics', 'done', a.forensics.score >= 0.5 ? `Tamper score ${a.forensics.score}: ${a.forensics.reasons[0] || 'suspicious'}` : `Image forensics clean (score ${a.forensics.score})`, { score: a.forensics.score, signals: a.forensics.signals });

    const cur = await this.db.one('SELECT * FROM claims WHERE id=$1', [id]);
    const claimed = Number(cur.claimed_amount);
    const receiptTotal = f.total != null ? Number(f.total) : null;
    const policyRow = await this.db.one('SELECT * FROM policies WHERE active ORDER BY version DESC LIMIT 1');
    const approvalLimit = Math.min(...[5000, ...((policyRow?.compiled?.rules || []).filter((r: any) => r.type === 'approval_threshold' && r.level === 'manager').map((r: any) => r.amount))]);

    // 2. Cross-claim signals
    await this.ev.emit(id, 'signals', 'running', 'Checking duplicates, split bills, calendar and amounts');
    const sig: any = {};
    if (receiptTotal != null && Math.abs(claimed - receiptTotal) > Math.max(1, 0.02 * receiptTotal))
      sig.mismatch = { claimed, receipt: receiptTotal, diff_pct: (Math.abs(claimed - receiptTotal) / receiptTotal) * 100 };
    const cands = await this.db.q(
      `SELECT c.id, c.extracted->>'invoice_no' AS inv, c.receipt_total, c.merchant, r.sha256, r.phash FROM claims c JOIN receipts r ON r.id=c.receipt_id
       WHERE c.id < $1 AND c.status <> 'failed' AND (r.sha256 = $2 OR (lower(c.merchant)=lower($3) AND abs(c.receipt_total - $4) < 1) OR (c.extracted->>'invoice_no' = $5 AND $5 IS NOT NULL)) ORDER BY c.id LIMIT 20`,
      [id, rec.sha256, f.merchant || '', receiptTotal ?? -1, f.invoice_no || null]);
    for (const k of cands) {
      const d = hamming(a.forensics.phash, k.phash || '');
      const sameMerchTotal = (k.merchant || '').toLowerCase() === (f.merchant || '').toLowerCase() && receiptTotal != null && Math.abs(Number(k.receipt_total) - receiptTotal) < 1;
      if (k.sha256 === rec.sha256) { sig.duplicate = { kind: 'exact', of_claim_id: k.id, distance: 0 }; break; }
      if (d <= 10 && sameMerchTotal) { sig.duplicate = { kind: 'near', of_claim_id: k.id, distance: d }; break; }
      if (sameMerchTotal && k.inv && k.inv === f.invoice_no) sig.duplicate = { kind: 'fields', of_claim_id: k.id, distance: d };
    }
    if (cur.merchant) {
      const others = await this.db.q(
        `SELECT id, claimed_amount FROM claims WHERE employee_id=$1 AND id<>$2 AND lower(merchant)=lower($3) AND status NOT IN ('rejected','failed') AND expense_date BETWEEN $4::date - 1 AND $4::date + 1`,
        [cur.employee_id, id, cur.merchant, expense]);
      const total = others.reduce((s: number, o: any) => s + Number(o.claimed_amount), 0) + claimed;
      if (others.length >= 1 && total > approvalLimit && claimed <= approvalLimit && others.every((o: any) => Number(o.claimed_amount) <= approvalLimit))
        sig.split = { count: others.length + 1, total, limit: approvalLimit, window_hours: 48, claim_ids: others.map((o: any) => o.id) };
    }
    const sched = await this.db.one('SELECT city FROM work_schedule WHERE employee_id=$1 AND day=$2', [cur.employee_id, expense]);
    if (sched && f.city && sched.city.toLowerCase() !== String(f.city).toLowerCase()) sig.impossible = { receipt_city: f.city, calendar_city: sched.city, date: expense };
    await this.ev.emit(id, 'signals', 'done', Object.keys(sig).length ? `Signals raised: ${Object.keys(sig).join(', ')}` : 'No duplicate, split, calendar or amount signals', { signals: Object.keys(sig) });

    // 3. Policy (RAG + rules)
    await this.ev.emit(id, 'policy', 'running', 'Checking the claim against company policy clauses');
    const sameDay = await this.db.one(`SELECT COALESCE(sum(claimed_amount),0) AS t FROM claims WHERE employee_id=$1 AND id<>$2 AND expense_date=$3 AND category=$4 AND status NOT IN ('rejected','failed')`, [cur.employee_id, id, expense, cur.category]);
    const pol = await this.ai.json('/v1/policy/evaluate', {
      policy_text: policyRow.text,
      claim: { category: cur.category, amount: claimed, expense_date: expense, submitted_date: new Date().toISOString().slice(0, 10), has_gstin: !!f.gstin, alcohol_items: f.alcohol_items || [], same_day_total: Number(sameDay.t) },
    });
    await this.db.q('UPDATE claims SET policy_result=$2 WHERE id=$1', [id, JSON.stringify(pol)]);
    await this.ev.emit(id, 'policy', 'done', pol.violations.length ? `${pol.violations.length} policy violation(s): ${pol.violations.map((v: any) => 'clause ' + v.clause_id).join(', ')}` : 'Compliant with all policy clauses', { citations: pol.citations });

    // 4. Anomaly
    await this.ev.emit(id, 'anomaly', 'running', 'Scoring against spending history and peers');
    const hist = await this.db.q(`SELECT employee_id, category, claimed_amount::float AS amount, expense_date::text AS d FROM claims WHERE id<>$1 AND status <> 'failed' AND expense_date IS NOT NULL ORDER BY id DESC LIMIT 600`, [id]);
    const an = await this.ai.json('/v1/anomaly', { claim: { employee_id: cur.employee_id, category: cur.category || 'Other', amount: claimed, dow: pyDow(expense) }, history: hist.map((h: any) => ({ employee_id: h.employee_id, category: h.category, amount: h.amount, dow: pyDow(h.d) })) });
    await this.db.q('UPDATE claims SET anomaly=$2 WHERE id=$1', [id, JSON.stringify(an)]);
    await this.ev.emit(id, 'anomaly', 'done', an.score >= 0.5 ? `Anomaly score ${an.score}: ${an.reasons[0] || ''}` : `Within normal range (score ${an.score})`, { score: an.score });

    // 5. Multi-agent decision
    await this.ev.emit(id, 'decision', 'running', 'Review agents deliberating: extractor, policy, fraud analyst, decider');
    const analysis = { fields: f, confidence: a.confidence, consistency: a.consistency, forensics: a.forensics };
    const dec = await this.ai.json('/v1/decide', { claim: { amount: claimed, category: cur.category }, analysis, policy: pol, anomaly: an, signals: sig });
    const status = dec.route === 'auto_approve' ? 'auto_approved' : 'needs_review';
    await this.db.q('UPDATE claims SET decision=$2, flags=$3, risk=$4, confidence=$5, recommended=$6, status=$7 WHERE id=$1',
      [id, JSON.stringify(dec), JSON.stringify(dec.flags), dec.risk_score, dec.confidence, dec.recommended_action, status]);
    await this.ev.emit(id, 'decision', 'done', status === 'auto_approved' ? 'Auto-approved' : `Sent to human review. Risk ${dec.risk_score}/100, recommended: ${dec.recommended_action}`, { route: dec.route, risk: dec.risk_score });
    await this.audit.log('system', status === 'auto_approved' ? 'claim.auto_approved' : 'claim.flagged_for_review', 'claim', id, { risk: dec.risk_score, flags: dec.flags.map((x: any) => x.code), confidence: dec.confidence });
    await this.ev.emit(id, 'complete', 'done', status);
  }
}
