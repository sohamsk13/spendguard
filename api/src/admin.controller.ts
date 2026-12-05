import { BadRequestException, Body, Controller, Get, Param, ParseIntPipe, Post, Put, UploadedFile, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { AuthGuard, AuthUser, Me, Roles } from './auth';
import { Db } from './db.service';
import { AiClient } from './ai.client';
import { Pipeline } from './pipeline.service';
import { Audit } from './audit.service';
import { ClaimsController } from './claims.controller';

@Controller()
@UseGuards(AuthGuard)
export class AdminController {
  constructor(private db: Db, private ai: AiClient, private pipe: Pipeline, private audit: Audit, private claims: ClaimsController) {}

  @Get('policy')
  async policy() {
    const p = await this.db.one('SELECT id, version, text, compiled, created_at FROM policies WHERE active ORDER BY version DESC LIMIT 1');
    if (p && !p.compiled) {
      try { p.compiled = await this.ai.json('/v1/policy/compile', { text: p.text }, 60000); await this.db.q('UPDATE policies SET compiled=$2 WHERE id=$1', [p.id, JSON.stringify(p.compiled)]); } catch { /* ai asleep */ }
    }
    return p;
  }

  @Put('policy')
  @Roles('finance')
  async putPolicy(@Me() u: AuthUser, @Body() b: { text: string }) {
    const text = String(b?.text || '').trim();
    if (text.length < 40 || text.length > 8000) throw new BadRequestException('Policy text must be 40 to 8000 characters');
    const compiled = await this.ai.json('/v1/policy/compile', { text }, 60000);
    if (!compiled.rules?.length) throw new BadRequestException('No enforceable rules found. Use numbered clauses like "2.1 Meals are reimbursable up to Rs. 1,000 per day."');
    const v = ((await this.db.one('SELECT max(version) AS v FROM policies')).v || 0) + 1;
    await this.db.q('UPDATE policies SET active=false');
    await this.db.q('INSERT INTO policies(version,text,compiled,created_by) VALUES($1,$2,$3,$4)', [v, text, JSON.stringify(compiled), u.id]);
    await this.audit.log(u.email, 'policy.updated', 'policy', v, { rules: compiled.rules.length });
    return { version: v, compiled };
  }

  @Get('eval/latest')
  @Roles('manager', 'finance')
  evalLatest() { return this.db.one('SELECT result, at FROM eval_runs ORDER BY id DESC LIMIT 1'); }

  @Post('eval/run')
  @Roles('finance')
  @Throttle({ default: { limit: 3, ttl: 60000 } })
  async evalRun(@Me() u: AuthUser) {
    const result = await this.ai.json('/v1/eval/run?per_type=6&force=true', {}, 120000);
    await this.db.q('INSERT INTO eval_runs(result) VALUES($1)', [JSON.stringify(result)]);
    await this.audit.log(u.email, 'eval.run', 'eval', 'fraud-suite', result.summary);
    return { result, at: new Date().toISOString() };
  }

  @Get('admin/queue')
  @Roles('finance')
  async queue() {
    return { counts: await this.pipe.counts(), dead_letters: await this.pipe.deadLetters(), failed_claims: await this.db.q("SELECT id, last_error, attempts FROM claims WHERE status='failed' ORDER BY id DESC LIMIT 20") };
  }

  @Get('admin/audit')
  @Roles('finance')
  async auditLog() {
    return { verify: await this.audit.verify(), rows: await this.db.q('SELECT id, at, actor, action, entity, entity_id, data, left(hash,12) AS hash FROM audit_log ORDER BY id DESC LIMIT 80') };
  }

  @Get('system/status')
  async status() {
    return { queue: await this.pipe.counts(), ai: await this.ai.health(), time: new Date().toISOString() };
  }
}
