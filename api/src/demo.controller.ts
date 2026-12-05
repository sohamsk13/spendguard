import { Controller, Post, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard, AuthUser, Me, Roles } from './auth';
import { Db } from './db.service';
import { AiClient } from './ai.client';
import { ClaimsController } from './claims.controller';
import { Audit } from './audit.service';

const ymd = (d: Date) => d.toISOString().slice(0, 10);
function weekdayAgo(n: number) { const d = new Date(); let c = 0; while (c < n) { d.setUTCDate(d.getUTCDate() - 1); if (![0, 6].includes(d.getUTCDay())) c++; } return ymd(d); }
function lastSaturday() { const d = new Date(); do { d.setUTCDate(d.getUTCDate() - 1); } while (d.getUTCDay() !== 6); return ymd(d); }

@Controller('demo')
@UseGuards(AuthGuard)
export class DemoController {
  constructor(private db: Db, private ai: AiClient, private claims: ClaimsController, private audit: Audit) {}

  /** Deletes all claims created by the fraud demo so the next run starts clean. */
  @Post('reset')
  @Roles('finance')
  async reset(@Me() u: AuthUser) {
    const ids = (await this.db.q('SELECT id, receipt_id FROM claims WHERE is_demo = TRUE')) as any[];
    if (ids.length) {
      await this.db.q('DELETE FROM pipeline_events WHERE claim_id = ANY($1::int[])', [ids.map((r) => r.id)]);
      await this.db.q('DELETE FROM claims WHERE is_demo = TRUE');
      await this.db.q('DELETE FROM receipts WHERE id = ANY($1::uuid[])', [ids.map((r) => r.receipt_id).filter(Boolean)]);
    }
    await this.audit.log(u.email, 'demo.reset', 'claim', 'demo', { deleted: ids.length });
    return { deleted: ids.length };
  }

  /** Creates one claim per fraud scenario from synthetic receipts, as the signed-in user. */
  @Post('scenarios')
  @Throttle({ default: { limit: 3, ttl: 120000 } })
  async run(@Me() u: AuthUser) {
    const me = await this.db.one('SELECT home_city FROM users WHERE id=$1', [u.id]);
    const city = me?.home_city || 'Pune';
    await this.db.q(`INSERT INTO work_schedule(employee_id, day, city) SELECT $1, d::date, $2 FROM generate_series(CURRENT_DATE-30, CURRENT_DATE+1, interval '1 day') d WHERE extract(isodow from d) < 6 AND NOT EXISTS (SELECT 1 FROM work_schedule w WHERE w.employee_id=$1 AND w.day=d::date)`, [u.id, city]);
    const base = Math.floor(Math.random() * 90000) + 1000;
    const out: any[] = [];
    const synth = async (body: any, maxTotal = 100000) => {
      for (let i = 0; i < 8; i++) {
        const r = await this.ai.synth({ ...body, seed: body.seed + i * 7919 });
        const amt = Number(r.headers.get('x-claimed-amount'));
        if (amt <= maxTotal) return { ...r, seed: body.seed + i * 7919, amt };
      }
      throw new Error('could not synthesise a receipt');
    };
    const submit = async (label: string, r: any, claimed: number, date: string, extra: any = {}, delayMs = 0) => {
      const res = await this.claims.createClaim(u, { buffer: r.buf, mimetype: 'image/jpeg' }, { claimed_amount: claimed, expense_date: date, description: label, ...extra }, { demo: true, delayMs });
      out.push({ label, claim_id: res.id });
    };
    const d1 = weekdayAgo(2), d2 = weekdayAgo(3), d3 = weekdayAgo(4), d4 = weekdayAgo(5), d5 = weekdayAgo(6), d6 = weekdayAgo(7);
    const clean = await synth({ kind: 'clean', seed: base, category: 'Meals', city, expense_date: d1 }, 900);
    await submit('Team lunch (clean receipt, should auto-approve)', clean, clean.amt, d1);
    const tam = await synth({ kind: 'tampered', seed: base + 1, category: 'Travel', city, expense_date: d2, amount_delta: 700 }, 1500);
    await submit('Cab fare with an edited total', tam, tam.amt, d2);
    const dup = await this.ai.synth({ kind: 'duplicate_of', seed: clean.seed, category: 'Meals', city, expense_date: d1 });
    await submit('Same lunch bill submitted again (re-saved copy)', dup, clean.amt, d1, {}, 25000);
    const alc = await synth({ kind: 'alcohol', seed: base + 2, category: 'Meals', city, expense_date: d3 }, 900);
    await submit('Dinner with alcohol on the bill', alc, alc.amt, d3);
    const mis = await synth({ kind: 'clean', seed: base + 3, category: 'Travel', city, expense_date: d4 });
    await submit('Cab claimed for more than the receipt shows', mis, Math.round(mis.amt * 1.45), d4);
    const imp = await synth({ kind: 'clean', seed: base + 4, category: 'Travel', city: city === 'Mumbai' ? 'Pune' : 'Mumbai', expense_date: d5 });
    await submit('Cab receipt from a city you were not working in', imp, imp.amt, d5);
    const wk = lastSaturday();
    const wke = await synth({ kind: 'clean', seed: base + 5, category: 'Meals', city, expense_date: wk }, 900);
    await submit('Saturday meal claim', wke, wke.amt, wk);
    const h1 = await this.ai.synth({ kind: 'clean', seed: base + 6, category: 'Lodging', city: 'Pune', merchant: 'Hotel Sunrise Residency', expense_date: d6, room_rate: 4200, invoice: `INV${base}1` });
    await submit('Hotel night, part 1', h1, Number(h1.headers.get('x-claimed-amount')), d6);
    const h2 = await this.ai.synth({ kind: 'clean', seed: base + 7, category: 'Lodging', city: 'Pune', merchant: 'Hotel Sunrise Residency', expense_date: d6, room_rate: 4300, invoice: `INV${base}2` });
    await submit('Hotel night, part 2 (same hotel, same day)', h2, Number(h2.headers.get('x-claimed-amount')), d6, {}, 25000);
    return { created: out };
  }
}
