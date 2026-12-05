import { Injectable, Logger } from '@nestjs/common';
import { cfg } from './config';

/** HTTP client for the FastAPI AI service. Free-tier hosts sleep, so timeouts are generous. */
@Injectable()
export class AiClient {
  log = new Logger('AiClient');
  private async req(path: string, init: RequestInit, timeoutMs = 90000) {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const r = await fetch(cfg.ai + path, { ...init, signal: ctl.signal });
      if (!r.ok) throw new Error(`AI ${path} -> ${r.status} ${(await r.text()).slice(0, 200)}`);
      return r;
    } finally {
      clearTimeout(t);
    }
  }
  async json<T = any>(path: string, body: any, timeoutMs?: number): Promise<T> {
    const r = await this.req(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, timeoutMs);
    return r.json() as Promise<T>;
  }
  async analyze(buf: Buffer, mime: string) {
    const fd = new FormData();
    fd.append('file', new Blob([new Uint8Array(buf)], { type: mime }), 'receipt');
    const r = await this.req('/v1/analyze', { method: 'POST', body: fd });
    return r.json() as Promise<any>;
  }
  async synth(body: any) {
    const r = await this.req('/v1/synth/receipt', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { buf: Buffer.from(await r.arrayBuffer()), headers: r.headers };
  }
  async health() {
    try {
      const r = await this.req('/health', { method: 'GET' }, 4000);
      return await r.json();
    } catch {
      return null;
    }
  }
}
