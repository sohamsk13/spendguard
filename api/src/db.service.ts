import { Injectable, Global, Module, OnModuleDestroy } from '@nestjs/common';
import { Pool, types } from 'pg';

// keep DATE columns as plain 'YYYY-MM-DD' strings (no timezone shifting)
types.setTypeParser(1082, (v: string) => v);
import { cfg } from './config';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS users(
  id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL,
  team TEXT NOT NULL, home_city TEXT NOT NULL DEFAULT 'Pune', password_hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS policies(
  id SERIAL PRIMARY KEY, version INT NOT NULL, text TEXT NOT NULL, compiled JSONB, active BOOLEAN DEFAULT TRUE,
  created_by INT, created_at TIMESTAMPTZ DEFAULT now());
CREATE TABLE IF NOT EXISTS receipts(
  id UUID PRIMARY KEY, sha256 TEXT NOT NULL, mime TEXT, data BYTEA NOT NULL, phash TEXT, dhash TEXT, created_at TIMESTAMPTZ DEFAULT now());
CREATE INDEX IF NOT EXISTS receipts_sha ON receipts(sha256);
CREATE TABLE IF NOT EXISTS claims(
  id SERIAL PRIMARY KEY, employee_id INT NOT NULL REFERENCES users(id), status TEXT NOT NULL DEFAULT 'submitted',
  category TEXT, merchant TEXT, claimed_amount NUMERIC(12,2) NOT NULL, receipt_total NUMERIC(12,2),
  expense_date DATE, submitted_at TIMESTAMPTZ DEFAULT now(), description TEXT, city TEXT,
  receipt_id UUID REFERENCES receipts(id), extracted JSONB, forensics JSONB, policy_result JSONB, anomaly JSONB,
  decision JSONB, flags JSONB DEFAULT '[]', risk NUMERIC(5,1), confidence NUMERIC(4,2), recommended TEXT,
  reviewer_id INT, review_note TEXT, reviewed_at TIMESTAMPTZ, idempotency_key TEXT, is_demo BOOLEAN DEFAULT FALSE,
  attempts INT DEFAULT 0, last_error TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS claims_idem ON claims(employee_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS claims_emp_date ON claims(employee_id, expense_date);
CREATE TABLE IF NOT EXISTS pipeline_events(
  id SERIAL PRIMARY KEY, claim_id INT NOT NULL, step TEXT NOT NULL, status TEXT NOT NULL, message TEXT, data JSONB, at TIMESTAMPTZ DEFAULT now());
CREATE INDEX IF NOT EXISTS pe_claim ON pipeline_events(claim_id, id);
CREATE TABLE IF NOT EXISTS work_schedule(employee_id INT NOT NULL, day DATE NOT NULL, city TEXT NOT NULL, PRIMARY KEY(employee_id, day));
CREATE TABLE IF NOT EXISTS audit_log(
  id SERIAL PRIMARY KEY, at TIMESTAMPTZ DEFAULT now(), actor TEXT NOT NULL, action TEXT NOT NULL, entity TEXT, entity_id TEXT,
  data JSONB, prev_hash TEXT, hash TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS eval_runs(id SERIAL PRIMARY KEY, result JSONB NOT NULL, at TIMESTAMPTZ DEFAULT now());
CREATE OR REPLACE VIEW v_claims AS
  SELECT c.id AS claim_id, u.name AS employee, u.team AS team, COALESCE(c.category,'Other') AS category,
         COALESCE(c.merchant,'Unknown') AS merchant, c.claimed_amount AS amount, c.expense_date AS expense_date,
         c.status AS status, COALESCE(c.risk,0) AS risk, (jsonb_array_length(COALESCE(c.flags,'[]'::jsonb)) > 0) AS flagged,
         c.submitted_at AS created_at
  FROM claims c JOIN users u ON u.id = c.employee_id;
`;

@Injectable()
export class Db implements OnModuleDestroy {
  pool = new Pool({
    connectionString: cfg.db,
    ssl: /localhost|127\.0\.0\.1/.test(cfg.db) ? undefined : { rejectUnauthorized: false },
    max: 8,
  });
  q<T = any>(text: string, params: any[] = []) {
    return this.pool.query(text, params).then((r) => r.rows as T[]);
  }
  one<T = any>(text: string, params: any[] = []) {
    return this.q<T>(text, params).then((r) => r[0]);
  }
  /** Read-only, time-limited execution for LLM/NL generated SQL. */
  async readonly(sql: string) {
    const c = await this.pool.connect();
    try {
      await c.query('BEGIN READ ONLY');
      await c.query("SET LOCAL statement_timeout = '3000'");
      const r = await c.query(sql);
      await c.query('ROLLBACK');
      return { columns: r.fields.map((f) => f.name), rows: r.rows };
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      throw e;
    } finally {
      c.release();
    }
  }
  async migrate() {
    await this.pool.query(SCHEMA);
  }
  onModuleDestroy() {
    return this.pool.end();
  }
}

@Global()
@Module({ providers: [Db], exports: [Db] })
export class DbModule {}
