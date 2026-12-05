import { BadRequestException, Body, Controller, ForbiddenException, Get, Headers, NotFoundException, Param, ParseIntPipe, Post, Query, Req, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { createHash, randomUUID } from 'crypto';
import { AuthGuard, AuthUser, Me, Roles } from './auth';
import { Db } from './db.service';
import { Pipeline } from './pipeline.service';
import { Events } from './events.service';
import { Audit } from './audit.service';

const LIST_COLS = `c.id, c.status, c.category, c.merchant, c.claimed_amount, c.receipt_total, c.expense_date, c.submitted_at, c.risk, c.confidence, c.recommended, c.flags, c.is_demo, u.name AS employee, u.team, c.employee_id`;

@Controller('claims')
@UseGuards(AuthGuard)
export class ClaimsController {
  constructor(private db: Db, private pipe: Pipeline, private ev: Events, private audit: Audit) {}

  scope(u: AuthUser, alias = 'c') {
    if (u.role === 'finance') return { sql: 'TRUE', params: [] as any[] };
    if (u.role === 'manager') return { sql: `u.team = $1`, params: [u.team] };
    return { sql: `${alias}.employee_id = $1`, params: [u.id] };
  }

  async createClaim(u: AuthUser, file: { buffer: Buffer; mimetype: string }, body: any, opts: { idem?: string; demo?: boolean; delayMs?: number } = {}) {
    const amount = Number(body.claimed_amount);
    if (!(amount > 0) || amount > 10_000_000) throw new BadRequestException('Enter the amount you are claiming');
    if (!file?.buffer?.length) throw new BadRequestException('Attach a receipt image');
    if (!/^image\/(jpeg|png|webp)$/.test(file.mimetype)) throw new BadRequestException('Receipt must be a JPEG, PNG or WebP image');
    if (opts.idem) {
      const ex = await this.db.one('SELECT id FROM claims WHERE employee_id=$1 AND idempotency_key=$2', [u.id, opts.idem]);
      if (ex) return { id: ex.id, duplicate_request: true };
    }
    const rid = randomUUID();
    const sha = createHash('sha256').update(file.buffer).digest('hex');
    await this.db.q('INSERT INTO receipts(id, sha256, mime, data) VALUES($1,$2,$3,$4)', [rid, sha, file.mimetype, file.buffer]);
    const date = /^\d{4}-\d{2}-\d{2}$/.test(body.expense_date || '') ? body.expense_date : null;
    const cat = ['Meals', 'Travel', 'Lodging', 'Supplies', 'Other'].includes(body.category) ? body.category : null;
    const row = await this.db.one('INSERT INTO claims(employee_id, status, claimed_amount, category, expense_date, description, receipt_id, idempotency_key, is_demo) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id',
      [u.id, 'submitted', amount, cat, date, String(body.description || '').slice(0, 300) || null, rid, opts.idem || null, !!opts.demo]);
    await this.ev.emit(row.id, 'submitted', 'done', 'Claim submitted and queued');
    await this.audit.log(u.email, 'claim.submitted', 'claim', row.id, { amount, sha256: sha.slice(0, 16) });
    await this.pipe.enqueue(row.id, opts.delayMs || 0);
    return { id: row.id };
  }

  @Post()
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 6 * 1024 * 1024 } }))
  create(@Me() u: AuthUser, @UploadedFile() file: Express.Multer.File, @Body() body: any, @Headers('idempotency-key') idem?: string) {
    return this.createClaim(u, file, body, { idem: idem?.slice(0, 80) });
  }

  @Get()
  async list(@Me() u: AuthUser, @Query('status') status?: string, @Query('limit') limit = '100') {
    const s = this.scope(u);
    const params = [...s.params];
    let where = s.sql;
    if (status) { params.push(status); where += ` AND c.status = $${params.length}`; }
    params.push(Math.min(Number(limit) || 100, 300));
    return this.db.q(`SELECT ${LIST_COLS} FROM claims c JOIN users u ON u.id=c.employee_id WHERE ${where} ORDER BY c.id DESC LIMIT $${params.length}`, params);
  }

  @Get('export')
  @Roles('manager', 'finance')
  async exportClaims(@Me() u: AuthUser, @Query('format') format = 'csv', @Query('status') status = 'approved', @Res() res: any) {
    const s = this.scope(u);
    const params = [...s.params];
    let where = s.sql;
    if (status !== 'all') { params.push(status); where += ` AND c.status = $${params.length}`; }
    const rows = await this.db.q(`SELECT ${LIST_COLS} FROM claims c JOIN users u ON u.id=c.employee_id WHERE ${where} ORDER BY c.id`, params);
    await this.audit.log(u.email, 'claims.export', 'claim', 'bulk', { format, status, rows: rows.length });
    const esc = (v: any) => { const t = v == null ? '' : String(v); return /[",\n]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
    const d = (v: any) => (v ? new Date(v).toISOString().slice(0, 10) : '');
    if (format === 'tally') {
      const x = (t: any) => String(t ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
      const vouchers = rows.map((r: any) => {
        const date = d(r.expense_date || r.submitted_at).replace(/-/g, '');
        const amt = Number(r.claimed_amount).toFixed(2);
        return `<TALLYMESSAGE><VOUCHER VCHTYPE="Payment" ACTION="Create"><DATE>${date}</DATE><VOUCHERTYPENAME>Payment</VOUCHERTYPENAME><VOUCHERNUMBER>SG-${r.id}</VOUCHERNUMBER><NARRATION>${x(r.employee)} - ${x(r.merchant || r.category)}</NARRATION>` +
          `<ALLLEDGERENTRIES.LIST><LEDGERNAME>${x(r.category || 'Other')} Expenses</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><AMOUNT>-${amt}</AMOUNT></ALLLEDGERENTRIES.LIST>` +
          `<ALLLEDGERENTRIES.LIST><LEDGERNAME>Employee Reimbursements</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><AMOUNT>${amt}</AMOUNT></ALLLEDGERENTRIES.LIST></VOUCHER></TALLYMESSAGE>`;
      }).join('');
      const xml = `<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA><REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME></REQUESTDESC><REQUESTDATA>${vouchers}</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`;
      return res.set({ 'Content-Type': 'application/xml', 'Content-Disposition': 'attachment; filename="spendguard-tally.xml"' }).send(xml);
    }
    const head = ['id', 'date', 'employee', 'team', 'category', 'merchant', 'claimed_amount', 'receipt_total', 'status', 'risk', 'flags'];
    const lines = rows.map((r: any) => [r.id, d(r.expense_date), r.employee, r.team, r.category, r.merchant, r.claimed_amount, r.receipt_total, r.status, r.risk, (r.flags || []).map((f: any) => f.code || f).join('|')].map(esc).join(','));
    res.set({ 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="spendguard-claims.csv"' }).send([head.join(','), ...lines].join('\n'));
  }

  @Get('queue')
  @Roles('manager', 'finance')
  async queue(@Me() u: AuthUser) {
    const s = this.scope(u);
    return this.db.q(`SELECT ${LIST_COLS} FROM claims c JOIN users u ON u.id=c.employee_id WHERE ${s.sql} AND c.status='needs_review' ORDER BY c.risk DESC NULLS LAST, c.id`, s.params);
  }

  private async getOwned(u: AuthUser, id: number) {
    const c = await this.db.one('SELECT c.*, u.name AS employee, u.team, u.email AS employee_email FROM claims c JOIN users u ON u.id=c.employee_id WHERE c.id=$1', [id]);
    if (!c) throw new NotFoundException('Claim not found');
    if (u.role === 'employee' && c.employee_id !== u.id) throw new ForbiddenException();
    if (u.role === 'manager' && c.team !== u.team) throw new ForbiddenException();
    return c;
  }

  @Get(':id')
  async get(@Me() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    const c = await this.getOwned(u, id);
    const events = await this.db.q('SELECT step, status, message, data, at FROM pipeline_events WHERE claim_id=$1 ORDER BY id', [id]);
    return { ...c, has_receipt: !!c.receipt_id, events };
  }

  @Get(':id/receipt')
  async receipt(@Me() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Res() res: any) {
    const c = await this.getOwned(u, id);
    if (!c.receipt_id) throw new NotFoundException('No receipt stored for this claim');
    const r = await this.db.one('SELECT mime, data FROM receipts WHERE id=$1', [c.receipt_id]);
    res.set({ 'Content-Type': r.mime || 'image/jpeg', 'Cache-Control': 'private, max-age=300' }).send(r.data);
  }

  @Get(':id/events')
  async sse(@Me() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Req() req: any, @Res() res: any) {
    await this.getOwned(u, id);
    res.set({ 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.flushHeaders?.();
    const send = (row: any) => res.write(`data: ${JSON.stringify({ step: row.step, status: row.status, message: row.message, data: row.data, at: row.at })}\n\n`);
    const topic = 'claim:' + id;
    const seen = new Set<number>();
    const handler = (row: any) => { if (!seen.has(row.id)) { seen.add(row.id); send(row); } };
    this.ev.bus.on(topic, handler);
    for (const row of await this.db.q('SELECT * FROM pipeline_events WHERE claim_id=$1 ORDER BY id', [id])) handler(row);
    const hb = setInterval(() => res.write(': hb\n\n'), 15000);
    req.on('close', () => { clearInterval(hb); this.ev.bus.off(topic, handler); });
  }

  @Post(':id/review')
  @Roles('manager', 'finance')
  async review(@Me() u: AuthUser, @Param('id', ParseIntPipe) id: number, @Body() b: { action: 'approve' | 'reject'; note?: string }) {
    const c = await this.getOwned(u, id);
    if (!['approve', 'reject'].includes(b?.action)) throw new BadRequestException('action must be approve or reject');
    if (c.employee_id === u.id) throw new ForbiddenException('You cannot review your own claim');
    if (c.status !== 'needs_review') throw new BadRequestException(`Claim is ${c.status}, not awaiting review`);
    const levels: string[] = c.decision?.approval_levels || [];
    if (b.action === 'approve' && levels.includes('finance') && u.role !== 'finance') throw new ForbiddenException('Claims above the finance threshold need finance approval');
    const status = b.action === 'approve' ? 'approved' : 'rejected';
    await this.db.q('UPDATE claims SET status=$2, reviewer_id=$3, review_note=$4, reviewed_at=now() WHERE id=$1', [id, status, u.id, String(b.note || '').slice(0, 400) || null]);
    await this.ev.emit(id, 'review', 'done', `${status} by ${u.name}${b.note ? ': ' + b.note : ''}`);
    await this.audit.log(u.email, 'claim.' + status, 'claim', id, { note: b.note || null, ai_recommended: c.recommended, agreed_with_ai: c.recommended === b.action });
    return { id, status };
  }

  @Post(':id/reprocess')
  @Roles('finance')
  async reprocess(@Me() u: AuthUser, @Param('id', ParseIntPipe) id: number) {
    await this.getOwned(u, id);
    await this.db.q("UPDATE claims SET status='submitted', decision=NULL, last_error=NULL WHERE id=$1", [id]);
    await this.ev.emit(id, 'pipeline', 'info', `Reprocess requested by ${u.name}`);
    await this.pipe.enqueue(id);
    await this.audit.log(u.email, 'claim.reprocess', 'claim', id);
    return { id };
  }
}
