import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import * as bcrypt from 'bcryptjs';
import { Db } from './db.service';
import { AiClient } from './ai.client';
import { DEFAULT_POLICY } from './default-policy';

function rng(seed: number) { let s = seed; return () => ((s = (s * 1664525 + 1013904223) % 4294967296) / 4294967296); }

const USERS = [
  ['vikram@spendguard.demo', 'Vikram Shah', 'finance', 'Finance', 'Pune'],
  ['anita@spendguard.demo', 'Anita Rao', 'manager', 'Engineering', 'Pune'],
  ['karan@spendguard.demo', 'Karan Bedi', 'manager', 'Sales', 'Mumbai'],
  ['meera@spendguard.demo', 'Meera Joshi', 'manager', 'Operations', 'Pune'],
  ['priya@spendguard.demo', 'Priya Sharma', 'employee', 'Engineering', 'Pune'],
  ['rohan@spendguard.demo', 'Rohan Mehta', 'employee', 'Engineering', 'Pune'],
  ['rahul@spendguard.demo', 'Rahul Verma', 'employee', 'Engineering', 'Pune'],
  ['dev@spendguard.demo', 'Dev Malhotra', 'employee', 'Engineering', 'Pune'],
  ['neha@spendguard.demo', 'Neha Kulkarni', 'employee', 'Sales', 'Mumbai'],
  ['arjun@spendguard.demo', 'Arjun Nair', 'employee', 'Sales', 'Mumbai'],
  ['sanya@spendguard.demo', 'Sanya Iyer', 'employee', 'Operations', 'Pune'],
  ['isha@spendguard.demo', 'Isha Patil', 'employee', 'Operations', 'Pune'],
];
const MERCH: Record<string, string[]> = {
  Meals: ['Shree Dosa Corner', 'Curry Leaf Kitchen', 'The Bombay Canteen Cafe', 'Andhra Meals Restaurant', 'Punjab Grill Dhaba'],
  Travel: ['CityCab Rides', 'QuickRide Cab Services', 'Metro Taxi Co'],
  Lodging: ['Hotel Sunrise Residency', 'Lakeview Suites Hotel'],
  Supplies: ['Office Mart Stationery', 'Techzone Electronics Store'],
};
const RANGE: Record<string, [number, number]> = { Meals: [140, 720], Travel: [120, 950], Lodging: [3200, 5800], Supplies: [180, 1800] };

@Injectable()
export class Seeder implements OnModuleInit {
  log = new Logger('Seeder');
  constructor(private db: Db, private ai: AiClient) {}

  async onModuleInit() {
    await this.db.migrate();
    const n = (await this.db.one('SELECT count(*)::int AS n FROM users')).n;
    if (n > 0) return;
    this.log.log('Seeding demo company (synthetic data only)...');
    const hash = await bcrypt.hash(process.env.DEMO_PASSWORD || 'demo1234', 8);
    for (const [email, name, role, team, city] of USERS)
      await this.db.q('INSERT INTO users(email,name,role,team,home_city,password_hash) VALUES($1,$2,$3,$4,$5,$6)', [email, name, role, team, city, hash]);
    await this.db.q('INSERT INTO policies(version, text, compiled) VALUES(1, $1, NULL)', [DEFAULT_POLICY]);
    this.ai.json('/v1/policy/compile', { text: DEFAULT_POLICY }, 60000).then((c) => this.db.q('UPDATE policies SET compiled=$1 WHERE version=1', [JSON.stringify(c)])).catch(() => this.log.warn('policy compile deferred'));
    await this.db.q(`INSERT INTO work_schedule(employee_id, day, city) SELECT u.id, d::date, u.home_city FROM users u, generate_series(CURRENT_DATE-170, CURRENT_DATE+14, interval '1 day') d WHERE extract(isodow from d) < 6 AND u.role <> 'finance'`);
    await this.history();
    this.log.log('Seed complete');
  }

  private async history() {
    const users = await this.db.q("SELECT id, email, name FROM users WHERE role <> 'finance'");
    const r = rng(42);
    const pick = <T,>(a: T[]) => a[Math.floor(r() * a.length)];
    const today = new Date();
    const rows: any[] = [];
    const iso = (d: Date) => d.toISOString().slice(0, 10);
    const mk = (u: any, daysAgo: number, cat: string, amount: number, o: any = {}) => {
      const d = new Date(today.getTime() - daysAgo * 86400000);
      const risky = !!o.flags;
      const flags = o.flags || [];
      const status = o.status || (amount <= 2000 && !risky && r() < 0.55 ? 'auto_approved' : 'approved');
      const risk = risky ? Math.round(50 + r() * 42) : Math.round(2 + r() * 22);
      rows.push({
        employee_id: u.id, status, category: cat, merchant: o.merchant || pick(MERCH[cat]), claimed_amount: amount, receipt_total: amount, expense_date: iso(d),
        submitted_at: new Date(d.getTime() + 86400000 * (o.lag ?? 1)).toISOString(), flags: JSON.stringify(flags), risk, confidence: +(0.78 + r() * 0.2).toFixed(2),
        recommended: risky && status === 'rejected' ? 'reject' : 'approve', anomaly: JSON.stringify({ score: risky ? +(0.5 + r() * 0.4).toFixed(2) : +(r() * 0.25).toFixed(2) }),
        decision: JSON.stringify({ route: status === 'auto_approved' ? 'auto_approve' : 'human_review', recommended_action: risky ? 'reject' : 'approve', confidence: 0.9, risk_score: risk, flags, trace: [], summary: 'Historical claim from the seeded demo dataset (no receipt image).' }),
        city: null, is_demo: false, review_note: status === 'rejected' ? o.note || 'Rejected after review' : null,
      });
    };
    const F = (code: string, severity: string, title: string, detail: string) => ({ code, severity, title, detail, clause: null, evidence: {} });
    for (const u of users) {
      const bad = u.email.startsWith('rahul');
      const n = bad ? 34 : 17 + Math.floor(r() * 7);
      for (let i = 0; i < n; i++) {
        const daysAgo = 3 + Math.floor(r() * 140);
        const dow = new Date(today.getTime() - daysAgo * 86400000).getUTCDay();
        if (!bad && (dow === 0 || dow === 6)) continue;
        const cat = pick(['Meals', 'Meals', 'Meals', 'Travel', 'Travel', 'Supplies', 'Lodging']);
        const [lo, hi] = RANGE[cat];
        let amount = Math.round((lo + (hi - lo) * Math.pow(r(), 1.6)) * 100) / 100;
        const o: any = {};
        if (bad && r() < 0.4) { amount = pick([1000, 1500, 2000, 2500, 3000]); o.flags = [F('SPEND_ANOMALY', 'medium', 'Unusual amount for this category', 'Round amount well above the peer norm')]; if (r() < 0.5) { o.status = 'rejected'; } }
        if (bad && (dow === 0 || dow === 6) && cat === 'Meals') o.flags = [...(o.flags || []), F('POLICY_WEEKEND_BAN', 'medium', 'Policy violation: weekend ban', 'Meal expense dated on a weekend')];
        mk(u, daysAgo, cat, amount, o);
      }
      if (bad) {
        for (const daysAgo of [18, 47, 83]) { // split bills just under the approval limit
          const m = 'Hotel Sunrise Residency';
          mk(u, daysAgo, 'Lodging', 4500, { merchant: m, flags: [F('SPLIT_BILL', 'high', 'Possible bill splitting', 'Two claims at the same merchant on the same day, each under the Rs. 5,000 limit')], status: 'rejected', note: 'Split hotel bill' });
          mk(u, daysAgo, 'Lodging', 4600, { merchant: m, flags: [F('SPLIT_BILL', 'high', 'Possible bill splitting', 'Two claims at the same merchant on the same day, each under the Rs. 5,000 limit')], status: 'rejected', note: 'Split hotel bill' });
        }
        mk(u, 2, 'Meals', 2400, { status: 'needs_review', flags: [F('POLICY_CAP', 'medium', 'Policy violation: cap', 'Day total exceeds the Rs. 1,000 meal cap'), F('SPEND_ANOMALY', 'medium', 'Unusual amount for this category', 'Far above peers')] });
      }
    }
    const some = users.filter((x) => !x.email.startsWith('rahul'));
    mk(some[2], 1, 'Meals', 1180, { status: 'needs_review', flags: [F('POLICY_CAP', 'medium', 'Policy violation: cap', 'Day total exceeds the Rs. 1,000 meal cap')] });
    mk(some[5], 2, 'Travel', 3900, { status: 'needs_review', flags: [F('SPEND_ANOMALY', 'medium', 'Unusual amount for this category', 'Amount is 4.1 robust deviations above the peer norm for Travel')] });
    mk(some[7], 1, 'Supplies', 2750, { status: 'needs_review', flags: [] });
    await this.db.q(`INSERT INTO claims(employee_id,status,category,merchant,claimed_amount,receipt_total,expense_date,submitted_at,flags,risk,confidence,recommended,anomaly,decision,city,is_demo,review_note)
      SELECT employee_id,status,category,merchant,claimed_amount,receipt_total,expense_date::date,submitted_at::timestamptz,flags::jsonb,risk,confidence,recommended,anomaly::jsonb,decision::jsonb,city,is_demo,review_note
      FROM jsonb_to_recordset($1::jsonb) AS x(employee_id int,status text,category text,merchant text,claimed_amount numeric,receipt_total numeric,expense_date text,submitted_at text,flags text,risk numeric,confidence numeric,recommended text,anomaly text,decision text,city text,is_demo boolean,review_note text)`, [JSON.stringify(rows)]);
    this.log.log(`seeded ${rows.length} historical claims`);
  }
}
