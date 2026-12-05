import { BadRequestException, Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard, AuthUser, Me, Roles } from './auth';
import { Db } from './db.service';
import { AiClient } from './ai.client';

@Controller('analytics')
@UseGuards(AuthGuard)
@Roles('manager', 'finance')
export class AnalyticsController {
  riskCache: { at: number; key: string; data: any } | null = null;
  constructor(private db: Db, private ai: AiClient) {}

  private teamFilter(u: AuthUser, startIdx = 1) {
    return u.role === 'manager' ? { sql: `AND u.team = $${startIdx}`, params: [u.team] } : { sql: '', params: [] as any[] };
  }

  @Get('overview')
  async overview(@Me() u: AuthUser, @Query('days') days = '120') {
    const d = Math.min(Math.max(Number(days) || 120, 7), 400);
    const tf = this.teamFilter(u, 2);
    const base = `FROM claims c JOIN users u ON u.id=c.employee_id WHERE c.expense_date >= CURRENT_DATE - ($1::int * interval '1 day') AND c.status <> 'failed' ${tf.sql}`;
    const p = [d, ...tf.params];
    const [kpi, cat, team, trend, top, status, flagTypes] = await Promise.all([
      this.db.one(`SELECT COALESCE(sum(c.claimed_amount),0)::float AS total_spend, count(*)::int AS claims,
        count(*) FILTER (WHERE jsonb_array_length(COALESCE(c.flags,'[]'::jsonb))>0)::int AS flagged,
        count(*) FILTER (WHERE c.status='auto_approved')::int AS auto_approved,
        count(*) FILTER (WHERE c.status='needs_review')::int AS pending_review,
        COALESCE(sum(c.claimed_amount) FILTER (WHERE c.status='rejected'),0)::float AS rejected_amount,
        COALESCE(sum(c.claimed_amount) FILTER (WHERE c.status='needs_review' AND c.risk>=50),0)::float AS at_risk_amount,
        COALESCE(avg(c.risk),0)::float AS avg_risk ${base}`, p),
      this.db.q(`SELECT COALESCE(c.category,'Other') AS name, sum(c.claimed_amount)::float AS value ${base} GROUP BY 1 ORDER BY 2 DESC`, p),
      this.db.q(`SELECT u.team AS name, sum(c.claimed_amount)::float AS value, count(*)::int AS claims ${base} GROUP BY 1 ORDER BY 2 DESC`, p),
      this.db.q(`SELECT to_char(date_trunc('week', c.expense_date),'DD Mon') AS week, date_trunc('week', c.expense_date) AS wk, sum(c.claimed_amount)::float AS spend,
        COALESCE(sum(c.claimed_amount) FILTER (WHERE jsonb_array_length(COALESCE(c.flags,'[]'::jsonb))>0),0)::float AS flagged ${base} GROUP BY 1,2 ORDER BY 2`, p),
      this.db.q(`SELECT u.name, u.team, sum(c.claimed_amount)::float AS spend, count(*)::int AS claims ${base} GROUP BY 1,2 ORDER BY 3 DESC LIMIT 6`, p),
      this.db.q(`SELECT c.status AS name, count(*)::int AS value ${base} GROUP BY 1`, p),
      this.db.q(`SELECT f->>'code' AS code, count(*)::int AS n ${base.replace('WHERE', ', jsonb_array_elements(COALESCE(c.flags,\'[]\'::jsonb)) f WHERE')} GROUP BY 1 ORDER BY 2 DESC LIMIT 8`, p),
    ]);
    return { days: d, scope: u.role === 'manager' ? u.team : 'Company', kpi, by_category: cat, by_team: team, trend, top_employees: top, by_status: status, flag_types: flagTypes };
  }

  @Get('employees')
  async employees(@Me() u: AuthUser) {
    const key = u.role === 'manager' ? u.team : 'all';
    if (this.riskCache && this.riskCache.key === key && Date.now() - this.riskCache.at < 30000) return this.riskCache.data;
    const tf = this.teamFilter(u, 1);
    const rows = await this.db.q(`SELECT u.id AS employee_id, u.name, u.team, u.email, count(c.id)::int AS claims, COALESCE(sum(c.claimed_amount),0)::float AS total_spend,
        count(*) FILTER (WHERE jsonb_array_length(COALESCE(c.flags,'[]'::jsonb))>0)::int AS flagged,
        count(*) FILTER (WHERE c.status='rejected')::int AS rejected,
        count(*) FILTER (WHERE extract(isodow from c.expense_date) >= 6)::int AS weekend,
        count(*) FILTER (WHERE c.claimed_amount >= 500 AND c.claimed_amount % 100 = 0)::int AS round,
        COALESCE(avg((c.anomaly->>'score')::float),0)::float AS avg_anomaly
      FROM users u LEFT JOIN claims c ON c.employee_id=u.id AND c.status <> 'failed' WHERE u.role <> 'finance' ${tf.sql} GROUP BY u.id ORDER BY u.name`, tf.params);
    const risk = await this.ai.json('/v1/risk', { employees: rows });
    const by = new Map(risk.employees.map((r: any) => [r.employee_id, r]));
    const data = rows.map((r: any) => ({ ...r, ...(by.get(r.employee_id) as any) })).sort((a: any, b: any) => b.risk - a.risk);
    this.riskCache = { at: Date.now(), key, data };
    return data;
  }

  @Post('ask')
  @Throttle({ default: { limit: 20, ttl: 60000 } })
  async ask(@Me() u: AuthUser, @Body() b: { question: string }) {
    const question = String(b?.question || '').trim();
    if (question.length < 3) throw new BadRequestException('Ask a question about spend');
    const gen = await this.ai.json('/v1/nlsql', { question });
    let sql: string = gen.sql;
    if (u.role === 'manager') sql = `WITH v_claims AS (SELECT * FROM public.v_claims WHERE team = '${u.team.replace(/'/g, "''")}') ${sql}`;
    try {
      const r = await this.db.readonly(sql);
      return { question, sql: gen.sql, explanation: gen.explanation, mode: gen.mode, columns: r.columns, rows: r.rows.slice(0, 50), scope: u.role === 'manager' ? u.team : 'Company' };
    } catch (e: any) {
      throw new BadRequestException('Could not run that question: ' + String(e.message).slice(0, 120));
    }
  }
}
