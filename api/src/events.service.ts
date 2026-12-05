import { Injectable } from '@nestjs/common';
import { EventEmitter } from 'events';
import { Db } from './db.service';

@Injectable()
export class Events {
  bus = new EventEmitter();
  constructor(private db: Db) { this.bus.setMaxListeners(200); }
  async emit(claimId: number, step: string, status: 'running' | 'done' | 'error' | 'info', message: string, data: any = null) {
    const row = await this.db.one('INSERT INTO pipeline_events(claim_id, step, status, message, data) VALUES($1,$2,$3,$4,$5) RETURNING *', [claimId, step, status, message, data ? JSON.stringify(data) : null]);
    this.bus.emit('claim:' + claimId, row);
    return row;
  }
}
