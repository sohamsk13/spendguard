import { useEffect, useState } from 'react';
import { Bar, BarChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Play, Send, Save } from 'lucide-react';
import { api, inr, User } from '../api';
import { Risk } from './Claims';
import { Avatar } from '../ui';

export function Employees() {
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { api('/analytics/employees').then(setRows).catch((e) => setErr(e.message)); }, []);
  const label: any = { flagged_rate: 'Flagged claims', rejected_rate: 'Rejected claims', weekend_share: 'Weekend claims', round_amount_share: 'Round amounts', spend_vs_peers: 'High spend vs peers', avg_anomaly: 'Unusual amounts' };
  return (
    <>
      <div className="top"><div><div className="crumb">Workspace</div><h1>Employee risk</h1><div className="sub">Risk score 0 to 100 from claim patterns compared with peers: flag rate, rejections, weekend and round-number habits, spend and anomaly scores.</div></div></div>
      {err && <div className="err">{err}</div>}
      <div className="card">{!rows ? <div className="empty"><span className="spin" /></div> : (
        <table><thead><tr><th>Employee</th><th>Team</th><th className="right">Spend</th><th className="right">Claims</th><th className="right">Flagged</th><th>Risk</th><th>Main drivers</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.employee_id}><td><div className="person"><Avatar name={r.name} size="sm" /><b>{r.name}</b></div></td><td>{r.team}</td><td className="right">{inr(r.total_spend)}</td><td className="right">{r.claims}</td><td className="right">{r.flagged}</td><td style={{ width: 160 }}><Risk v={r.risk} /></td>
            <td>{(r.drivers || []).map((d: string) => <span key={d} className="chip medium" style={{ marginRight: 4 }}>{label[d] || d}</span>)}{!(r.drivers || []).length && <span className="muted">Normal pattern</span>}</td></tr>)}</tbody></table>)}</div>
    </>
  );
}

const SUGGEST = ['Who spent the most on travel in Q3?', 'Total spend by team last 120 days', 'How many flagged claims this month?', 'Top 5 employees by spend', 'Average claim by category', 'Which merchants have the most spend?'];
export function Ask() {
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [thread, setThread] = useState<any[]>([]);
  const ask = async (text: string) => {
    if (!text.trim()) return; setBusy(true); setQ('');
    try { const r = await api('/analytics/ask', { method: 'POST', body: JSON.stringify({ question: text }) }); setThread((t) => [{ ...r }, ...t]); }
    catch (e: any) { setThread((t) => [{ question: text, error: e.message }, ...t]); }
    setBusy(false);
  };
  return (
    <>
      <div className="top"><div><div className="crumb">Workspace</div><h1>Ask finance</h1><div className="sub">Plain-English questions become safe, read-only SQL over claims. You always see the query that ran.</div></div></div>
      <div className="card"><div className="row"><input value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && ask(q)} placeholder="Who spent the most on travel in Q3?" /><button className="btn primary" disabled={busy} onClick={() => ask(q)}>{busy ? <span className="spin" /> : <Send size={16} />} Ask</button></div>
        <div className="suggest" style={{ marginTop: 12 }}>{SUGGEST.map((s) => <button key={s} onClick={() => ask(s)}>{s}</button>)}</div></div>
      {thread.map((t, i) => (
        <div className="card" key={i} style={{ marginTop: 16 }}><b>{t.question}</b>
          {t.error ? <div className="err">{t.error}</div> : <>
            <div className="muted" style={{ marginTop: 4 }}>{t.explanation} · scope: {t.scope} · via {t.mode === 'llm' ? 'LLM' : 'rule parser'}</div>
            {t.rows.length === 0 ? <div className="empty">No matching claims.</div> : <>
              <table style={{ marginTop: 10 }}><thead><tr>{t.columns.map((c: string) => <th key={c}>{c}</th>)}</tr></thead><tbody>{t.rows.map((r: any, n: number) => <tr key={n}>{t.columns.map((c: string) => <td key={c}>{['total', 'avg_claim'].includes(c) ? inr(r[c]) : String(r[c])}</td>)}</tr>)}</tbody></table>
              {t.rows.length > 1 && t.columns.includes('total') && <ResponsiveContainer width="100%" height={Math.max(120, t.rows.length * 30)}><BarChart data={t.rows.map((r: any) => ({ name: r[t.columns[0]], total: Number(r.total) }))} layout="vertical" margin={{ left: 60 }}><XAxis type="number" hide /><YAxis type="category" dataKey="name" width={150} tick={{ fontSize: 12 }} /><Tooltip formatter={(v: any) => inr(v)} /><Bar isAnimationActive={false} dataKey="total" fill="#5b4bf5" radius={6} barSize={12} /></BarChart></ResponsiveContainer>}</>}
            <div className="sql">{t.sql}</div></>}
        </div>))}
    </>
  );
}

export function PolicyPage({ user }: { user: User }) {
  const [p, setP] = useState<any>(null);
  const [text, setText] = useState('');
  const [msg, setMsg] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { api('/policy').then((r) => { setP(r); setText(r.text); }); }, []);
  const save = async () => { setBusy(true); setMsg(null); try { await api('/policy', { method: 'PUT', body: JSON.stringify({ text }) }); const r = await api('/policy'); setP(r); setMsg({ ok: 'Saved. New claims use this version.' }); } catch (e: any) { setMsg({ err: e.message }); } setBusy(false); };
  if (!p) return <div className="empty"><span className="spin" /></div>;
  const rules = p.compiled?.rules || [];
  return (
    <>
      <div className="top"><div><div className="crumb">Workspace</div><h1>Expense policy</h1><div className="sub">Written in plain English. AI turns each numbered clause into an enforceable rule and cites the clause on every decision. Version {p.version}.</div></div></div>
      <div className="grid g2" style={{ gridTemplateColumns: '1fr 1fr' }}>
        <div className="card"><h3>Policy text</h3><textarea rows={22} value={text} onChange={(e) => setText(e.target.value)} readOnly={user.role !== 'finance'} style={{ fontFamily: 'ui-monospace,monospace', fontSize: 13 }} />
          {user.role === 'finance' ? <div style={{ marginTop: 12 }}><button className="btn primary" disabled={busy} onClick={save}>{busy ? <span className="spin" /> : <Save size={16} />} Compile and save</button></div> : <div className="muted" style={{ marginTop: 8 }}>Only finance can edit the policy.</div>}
          {msg?.err && <div className="err">{msg.err}</div>}{msg?.ok && <div className="ok">{msg.ok}</div>}</div>
        <div className="card"><h3>Compiled rules ({rules.length})</h3>{rules.map((r: any) => (
          <div key={r.id} style={{ padding: '9px 0', borderBottom: '1px solid #f0f1f6' }}><span className="chip low">{r.type.replace(/_/g, ' ')}</span> <span className="muted">clause {r.clause_id}</span>{r.amount != null && <b> Rs. {Number(r.amount).toLocaleString('en-IN')}</b>}{r.per && <span className="muted"> per {r.per}</span>}{r.category && <span className="muted"> · {r.category}</span>}{r.days && <b> {r.days} days</b>}
            <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>{r.clause_text}</div></div>))}
          {!rules.length && <div className="muted">Rules appear once the AI service wakes up. Reload in a few seconds.</div>}</div>
      </div>
    </>
  );
}

const TYPE_LABEL: any = { clean: 'Clean receipts (should NOT flag)', duplicate: 'Duplicates (re-saved, resized)', tamper_naive: 'Edited total (obvious edit)', tamper_careful: 'Edited total (careful edit)', amount_mismatch: 'Claimed more than receipt', policy_violation: 'Policy violations' };
export function EvalPage({ user }: { user: User }) {
  const [r, setR] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => { api('/eval/latest').then((x) => setR(x)).catch(() => undefined); }, []);
  const run = async () => { setBusy(true); setErr(''); try { setR(await api('/eval/run', { method: 'POST' }).then((x) => ({ result: x.result, at: x.at }))); } catch (e: any) { setErr(e.message); } setBusy(false); };
  const res = r?.result;
  return (
    <>
      <div className="top"><div><div className="crumb">Workspace</div><h1>Fraud-catch eval suite</h1><div className="sub">Labelled synthetic receipts, seeded and reproducible. Measures what the detectors really catch, including the cases they miss.</div></div>
        {user.role === 'finance' && <button className="btn primary" disabled={busy} onClick={run}>{busy ? <span className="spin" /> : <Play size={16} />} {busy ? 'Running (about 30s)...' : 'Run evaluation'}</button>}</div>
      {err && <div className="err">{err}</div>}
      {!res ? <div className="card empty">No run yet. {user.role === 'finance' ? 'Press "Run evaluation".' : 'Ask finance to run it.'}</div> : <>
        <div className="grid g5" style={{ gridTemplateColumns: 'repeat(4,1fr)' }}>
          {[['Recall', res.summary.recall], ['Precision', res.summary.precision], ['False-positive rate', res.summary.false_positive_rate], ['F1', res.summary.f1]].map(([l, v]: any) => <div className="card kpi" key={l}><div className="l">{l}</div><div className="v">{Math.round(v * 100)}%</div><div className="s">{res.summary.fraud_samples} fraud samples</div></div>)}
        </div>
        <div className="card" style={{ marginTop: 16 }}><h3>Detection by scenario</h3>
          {Object.entries(res.per_type).map(([k, v]: any) => <div key={k} style={{ marginBottom: 14 }}><div className="row"><b>{TYPE_LABEL[k] || k}</b><span className="sp" /><span>{v.caught}/{v.n} {k === 'clean' ? 'false alarms' : 'caught'}</span></div><div className="bar"><i style={{ width: (k === 'clean' ? v.rate : v.rate) * 100 + '%', background: k === 'clean' ? 'linear-gradient(90deg,#f59e0b,#ef4444)' : undefined }} /></div></div>)}
          <div className="muted">{res.note} Seed {res.seed}, took {res.seconds}s.</div></div></>}
    </>
  );
}

export function SystemPage() {
  const [q, setQ] = useState<any>(null);
  const [a, setA] = useState<any>(null);
  useEffect(() => { api('/admin/queue').then(setQ); api('/admin/audit').then(setA); }, []);
  return (
    <>
      <div className="top"><div><div className="crumb">Workspace</div><h1>Audit trail and queue</h1><div className="sub">Every decision is logged in a hash-chained, append-only audit log. Background work runs on a retrying job queue.</div></div></div>
      <div className="grid g2" style={{ gridTemplateColumns: '1fr 2fr' }}>
        <div className="card"><h3>Job queue</h3>{!q ? <span className="spin" /> : <>
          <div className="kv"><span>Mode</span><b>{q.counts.mode}</b>{['waiting', 'active', 'delayed', 'completed', 'failed'].map((k) => q.counts[k] != null && <><span key={k}>{k}</span><b>{q.counts[k]}</b></>)}</div>
          <h3 style={{ marginTop: 18 }}>Dead-letter set</h3>{q.dead_letters.length === 0 ? <div className="muted">Empty. All jobs succeeded within 3 attempts.</div> : q.dead_letters.map((d: any) => <div key={d.id} className="flag"><b>Claim SG-{d.claim_id}</b><div className="d">{d.reason}</div></div>)}</>}</div>
        <div className="card"><h3>Audit log {a && <span className={'chip ' + (a.verify.ok ? 'green' : 'red')}>{a.verify.ok ? `chain verified (${a.verify.checked} entries)` : 'CHAIN BROKEN at ' + a.verify.broken_at}</span>}</h3>
          {!a ? <span className="spin" /> : <table><thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Entity</th><th>Hash</th></tr></thead><tbody>{a.rows.map((r: any) => <tr key={r.id}><td className="muted">{new Date(r.at).toLocaleString()}</td><td>{r.actor}</td><td><span className="chip gray">{r.action}</span></td><td>{r.entity} {r.entity_id}</td><td className="muted" style={{ fontFamily: 'monospace' }}>{r.hash}</td></tr>)}</tbody></table>}</div>
      </div>
    </>
  );
}
