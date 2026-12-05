import { Injectable } from '@nestjs/common';
import { createHash } from 'crypto';
import { Db } from './db.service';

/** Append-only audit log. Each row hashes the previous row, so tampering is detectable. */
@Injectable()
export class Audit {
  private chain: Promise<unknown> = Promise.resolve();
  constructor(private db: Db) {}
  log(actor: string, action: string, entity: string, entityId: string | number, data: any = {}) {
    const run = async () => {
      const prev = (await this.db.one('SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1'))?.hash || 'genesis';
      const at = new Date().toISOString();
      const hash = createHash('sha256').update(JSON.stringify([prev, at, actor, action, entity, String(entityId), data])).digest('hex');
      await this.db.q('INSERT INTO audit_log(at,actor,action,entity,entity_id,data,prev_hash,hash) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [at, actor, action, entity, String(entityId), JSON.stringify(data), prev, hash]);
    };
    this.chain = this.chain.then(run, run);
    return this.chain;
  }
  async verify() {
    const rows = await this.db.q('SELECT id, at, actor, action, entity, entity_id, data, prev_hash, hash FROM audit_log ORDER BY id');
    let prev = 'genesis';
    for (const r of rows) {
      const h = createHash('sha256').update(JSON.stringify([prev, new Date(r.at).toISOString(), r.actor, r.action, r.entity, r.entity_id, r.data])).digest('hex');
      if (r.prev_hash !== prev || h !== r.hash) return { ok: false, broken_at: r.id, checked: rows.length };
      prev = r.hash;
    }
    return { ok: true, checked: rows.length };
  }
}
