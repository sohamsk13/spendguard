import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Bot, CheckCircle2, FileSearch, Gavel, ScanText, ShieldAlert, UploadCloud, Scale, ArrowLeft, Search, Sparkles, CircleCheck } from 'lucide-react';
import { Avatar } from '../ui';
import { API, api, download, auth, inr, inr2, receiptUrl, STATUS, User } from '../api';
import { DemoButton, FLAG_LABEL } from './Dashboard';

export const Status = ({ s }: { s: string }) => <span className={'chip ' + (STATUS[s]?.cls || 'gray')}>{STATUS[s]?.label || s}</span>;
export const Risk = ({ v }: { v: number | null }) => {
  if (v == null) return <span className="muted">-</span>;
  const c = v >= 70 ? '#e0364a' : v >= 40 ? '#d98a0b' : '#0f9d6b';
  return <div className="risk"><i><b style={{ width: v + '%', background: c }} /></i><span style={{ color: c, fontWeight: 700 }}>{Math.round(v)}</span></div>;
};

export function Claims({ user, queue }: { user: User; queue?: boolean }) {
  const nav = useNavigate();
  const [rows, setRows] = useState<any[] | null>(null);
  const [tab, setTab] = useState('all');
  const [q, setQ] = useState('');
  const load = useCallback(() => api(queue ? '/claims/queue' : '/claims').then(setRows), [queue]);
  useEffect(() => { setRows(null); load(); const t = setInterval(load, 4000); return () => clearInterval(t); }, [load]);
  const staff = user.role !== 'employee';
  const TABS: [string, string, (c: any) => boolean][] = [['all', 'All', () => true], ['needs_review', 'Needs review', (c) => c.status === 'needs_review'], ['approved', 'Approved', (c) => ['approved', 'auto_approved'].includes(c.status)], ['rejected', 'Rejected', (c) => c.status === 'rejected'], ['processing', 'In progress', (c) => ['submitted', 'processing'].includes(c.status)]];
  const active = TABS.find((t) => t[0] === tab)![2];
  const shown = (rows || []).filter((c) => active(c) && (!q || (`SG-${c.id} ${c.merchant || ''} ${c.employee || ''} ${c.category || ''}`).toLowerCase().includes(q.toLowerCase())));
  return (
    <>
      <div className="top">
        <div><div className="crumb">{queue ? 'Overview' : 'Expenses'}</div><h1>{queue ? 'Review queue' : staff ? 'All claims' : 'My claims'}</h1><div className="sub">{queue ? 'Sorted by AI risk score. Open a claim to see why it was flagged.' : 'Newest first. Statuses update live while the AI works.'}</div></div>
        <div className="row">{!staff && <><Link to="/new" className="btn primary"><UploadCloud size={16} /> Upload a receipt</Link><span className="demo-warn inline">Demo only: synthetic data, no real receipts.</span></>}{staff && !queue && <><button className="btn ghost" onClick={() => download('/claims/export?format=csv&status=all', 'spendguard-claims.csv')}>Export CSV</button><button className="btn ghost" onClick={() => download('/claims/export?format=tally&status=approved', 'spendguard-tally.xml')}>Export Tally</button></>}<DemoButton onDone={load} /></div>
      </div>
      <div className="card flush">
        {!queue && rows && <div className="tabs">{TABS.map(([k, l, f]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}<em>{rows.filter(f).length}</em></button>)}<span className="sp" /><label className="search" style={{ margin: '8px 0' }}><Search size={15} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search merchant, employee, SG-id" aria-label="Search claims" /></label></div>}
        {!rows ? <div className="empty"><span className="spin" /></div> : shown.length === 0 ? <div className="empty">{rows.length === 0 ? 'Nothing here yet. Run the fraud demo to see the AI work.' : 'No claims match this filter.'}</div> : (
          <table><thead><tr><th>Claim</th>{staff && <th>Employee</th>}<th>Merchant</th><th>Category</th><th className="right">Claimed</th><th>Risk</th><th>Flags</th><th>Status</th></tr></thead>
            <tbody>{shown.map((c) => (
              <tr key={c.id} className="click" onClick={() => nav('/claims/' + c.id)}>
                <td className="muted" style={{ fontVariantNumeric: 'tabular-nums' }}>SG-{c.id}</td>{staff && <td><div className="person"><Avatar name={c.employee} size="sm" /><div><b>{c.employee}</b><small>{c.team}</small></div></div></td>}
                <td><b style={{ fontWeight: 600 }}>{c.merchant || <span className="muted">Reading...</span>}</b><div className="muted" style={{ fontSize: 12 }}>{c.expense_date ? String(c.expense_date).slice(0, 10) : ''}</div></td><td><span className="tag">{c.category || '-'}</span></td>
                <td className="right amt">{inr(c.claimed_amount)}</td><td><Risk v={c.risk == null ? null : +c.risk} /></td>
                <td style={{ maxWidth: 230 }}>{(c.flags || []).slice(0, 2).map((f: any) => <span key={f.code} className={'tag ' + f.severity}>{FLAG_LABEL[f.code] || f.code}</span>)}{(c.flags || []).length > 2 && <span className="muted">+{c.flags.length - 2}</span>}</td>
                <td><Status s={c.status} /></td></tr>))}</tbody></table>)}
      </div>
    </>
  );
}

export function NewClaim() {
  const nav = useNavigate();
  const [file, setFile] = useState<File | null>(null);
  const [amount, setAmount] = useState('');
  const [cat, setCat] = useState('');
  const [date, setDate] = useState('');
  const [desc, setDesc] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const ref = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [preview, setPreview] = useState('');
  const pick = (f?: File | null) => {
    setErr('');
    if (!f) { setFile(null); setPreview(''); return; }
    if (!/^image\/(jpeg|png|webp)$/.test(f.type)) { setErr('Receipt must be a JPEG, PNG or WebP image'); return; }
    if (f.size > 6 * 1024 * 1024) { setErr('Image is larger than 6 MB'); return; }
    setFile(f); setPreview(URL.createObjectURL(f));
  };
  const idem = useRef(crypto.randomUUID());
  const submit = async () => {
    setBusy(true); setErr('');
    try {
      const fd = new FormData(); fd.append('file', file!); fd.append('claimed_amount', amount); if (cat) fd.append('category', cat); if (date) fd.append('expense_date', date); if (desc) fd.append('description', desc);
      const r = await api('/claims', { method: 'POST', body: fd, headers: { 'Idempotency-Key': idem.current } });
      nav('/claims/' + r.id);
    } catch (e: any) { setErr(e.message); setBusy(false); }
  };
  return (
    <>
      <div className="top"><div><div className="crumb">Expenses</div><h1>New claim</h1><div className="sub">Upload the bill and enter what you are claiming. The AI does the rest.</div></div></div>
      <div className="card" style={{ maxWidth: 680 }}>
        <div className="demo-warn" role="note">Demo with synthetic data. Do not upload real receipts or personal or financial data.</div>
        <div className="drop" style={over ? { borderColor: '#5b4bf5', background: '#f1efff' } : undefined} onClick={() => ref.current?.click()} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); pick(e.dataTransfer.files?.[0]); }}>
          {preview && <img src={preview} alt="Receipt preview" style={{ maxHeight: 220, maxWidth: '100%', borderRadius: 8 }} />}
          <UploadCloud size={30} color="#5b4bf5" /><div><b>{file ? file.name : 'Drop a receipt here or click to choose'}</b></div><div className="muted">JPEG, PNG or WebP, up to 6 MB</div>
          <input ref={ref} type="file" accept="image/jpeg,image/png,image/webp" hidden onChange={(e) => pick(e.target.files?.[0])} />
        </div>
        <label>Amount you are claiming (Rs.)</label><input type="number" min="1" max="1000000" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="e.g. 620" />
        <div className="row" style={{ alignItems: 'flex-start' }}><div className="sp"><label>Category (optional)</label><select value={cat} onChange={(e) => setCat(e.target.value)}><option value="">Let AI decide</option>{['Meals', 'Travel', 'Lodging', 'Supplies', 'Other'].map((c) => <option key={c}>{c}</option>)}</select></div><div className="sp"><label>Expense date (optional)</label><input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></div></div>
        <label>Note (optional)</label><input value={desc} onChange={(e) => setDesc(e.target.value)} maxLength={200} />
        {err && <div className="err">{err}</div>}
        <div style={{ marginTop: 16 }}><button className="btn primary" disabled={!file || !(+amount > 0) || busy} onClick={submit}>{busy && <span className="spin" />} Submit for AI review</button></div>
      </div>
    </>
  );
}

const STEPS: [string, string, any][] = [['submitted', 'Submitted', CheckCircle2], ['extract', 'Receipt extraction (OCR + schema)', ScanText], ['forensics', 'Image forensics', FileSearch], ['signals', 'Duplicates, splits, calendar, amount', ShieldAlert], ['policy', 'Policy check with clause retrieval', Scale], ['anomaly', 'Anomaly detection', Bot], ['decision', 'Multi-agent decision', Gavel]];
const AGENT_ICON: any = { Extractor: ScanText, 'Policy checker': Scale, 'Fraud analyst': ShieldAlert, Decider: Gavel };

export function ClaimDetail({ user }: { user: User }) {
  const { id } = useParams();
  const [c, setC] = useState<any>(null);
  const [events, setEvents] = useState<any[]>([]);
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api('/claims/' + id).then((r) => { setC(r); setEvents((e) => (e.length > r.events.length ? e : r.events)); }), [id]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    const es = new EventSource(`${API}/claims/${id}/events?token=${auth.token}`);
    es.onmessage = (m) => { const e = JSON.parse(m.data); setEvents((p) => (p.some((x) => x.at === e.at && x.step === e.step && x.status === e.status) ? p : [...p, e])); if (['complete', 'review'].includes(e.step) || e.status === 'error') load(); };
    return () => es.close();
  }, [id, load]);
  useEffect(() => { if (c && ['submitted', 'processing'].includes(c.status)) { const t = setInterval(load, 3000); return () => clearInterval(t); } }, [c?.status, load]);
  if (!c) return <div className="empty"><span className="spin" /></div>;
  const ex = c.extracted || {};
  const dec = c.decision;
  const review = async (action: string) => { setBusy(true); setErr(''); try { await api(`/claims/${id}/review`, { method: 'POST', body: JSON.stringify({ action, note }) }); await load(); } catch (e: any) { setErr(e.message); } setBusy(false); };
  const canReview = user.role !== 'employee' && c.status === 'needs_review';
  const stepState = (s: string) => { const es = events.filter((e) => e.step === s); return es.length ? es[es.length - 1] : null; };
  return (
    <>
      <div className="top">
        <div><Link to={user.role === 'employee' ? '/claims' : '/queue'} className="crumb" style={{ color: 'var(--muted)' }}><ArrowLeft size={14} /> Back to claims</Link>
          <h1>SG-{c.id} · {c.merchant || 'Analyzing receipt...'}</h1><div className="sub">{c.employee} · {c.team} · {inr2(c.claimed_amount)} claimed {c.description ? '· ' + c.description : ''}</div></div>
        <div className="row"><Status s={c.status} />{c.risk != null && <div style={{ width: 120 }}><Risk v={+c.risk} /></div>}</div>
      </div>
      <div className="stats"><div><small>Claimed</small><b>{inr2(c.claimed_amount)}</b></div><div><small>Receipt total</small><b>{inr2(c.receipt_total)}</b></div><div><small>Category</small><b>{ex.category || c.category || '-'}</b></div><div><small>Employee</small><b className="person" style={{ gap: 8 }}><Avatar name={c.employee} size="sm" />{c.employee}</b></div>{c.confidence != null && <div><small>AI confidence</small><b>{Math.round(c.confidence * 100)}%</b></div>}</div>
      {dec?.summary && <div className={'summary' + (c.status === 'auto_approved' || c.recommended === 'approve' ? ' good' : '')}><div className="ic">{c.status === 'auto_approved' || c.recommended === 'approve' ? <CircleCheck size={18} /> : <Sparkles size={18} />}</div><div><b>AI summary</b> {c.recommended && <span className="chip gray" style={{ marginLeft: 6 }}>recommends {c.recommended}</span>}<div style={{ marginTop: 4, color: 'var(--ink2)' }}>{dec.summary}</div></div></div>}
      <div className="grid gdet">
        <div className="grid" style={{ alignContent: 'start' }}>
          <div className="card"><h3>Why the AI flagged it ({(c.flags || []).length})</h3>
            {(c.flags || []).length === 0 && <div className="muted">{['submitted', 'processing'].includes(c.status) ? 'Analysis in progress...' : 'No flags. All checks passed.'}</div>}
            {(c.flags || []).map((f: any, i: number) => (
              <div key={i} className={'flag ' + f.severity}><div className="t"><span className={'chip ' + f.severity}>{f.severity}</span>{f.title}</div><div className="d">{f.detail}</div>
                {f.clause && <div className="cite"><b>Policy clause {f.clause.id}:</b> {f.clause.text}</div>}</div>))}
          </div>
          {dec?.trace?.length > 0 && <div className="card"><h3>Review agents</h3>{dec.trace.map((a: any) => { const I = AGENT_ICON[a.agent] || Bot; return (
            <div className="agent" key={a.agent}><div className="av2"><I size={17} /></div><div><b>{a.agent}</b> <span className="chip gray">{a.verdict}</span> <span className="muted">conf {Math.round(a.confidence * 100)}%</span><div className="muted" style={{ marginTop: 3 }}>{a.summary}</div>
              {a.citations?.length > 0 && <div className="cite" style={{ marginTop: 6 }}>{a.citations.map((x: any) => <div key={x.clause_id}><b>{x.clause_id}</b> {x.text}</div>)}</div>}</div></div>); })}</div>}
          <div className="card"><h3>Live pipeline</h3>
            <div className="tl">{STEPS.map(([k, label]) => { const s = stepState(k); return <div key={k} className={'it ' + (s ? (k === 'submitted' ? 'done' : s.status) : '')}><b>{label}</b><div className="muted">{s?.message || (['submitted', 'processing'].includes(c.status) ? 'Waiting...' : '')}</div></div>; })}
              {events.filter((e) => ['review', 'pipeline'].includes(e.step)).map((e, i) => <div key={i} className={'it ' + (e.status === 'error' ? 'error' : 'done')}><b>{e.step === 'review' ? 'Human review' : 'Pipeline'}</b><div className="muted">{e.message}</div></div>)}</div></div>
        </div>
        <div className="grid" style={{ alignContent: 'start' }}>
          {canReview && <div className="card decide"><h3>Your decision</h3><div className="muted">AI recommends: <b>{c.recommended}</b>.{(dec?.approval_levels || []).includes('finance') ? ' Needs finance approval.' : ''}</div>
            <label>Note (optional)</label><input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Reason, visible in the audit trail" />
            {err && <div className="err">{err}</div>}<div className="row" style={{ marginTop: 14 }}><button className="btn green" disabled={busy} onClick={() => review('approve')}>Approve</button><button className="btn red" disabled={busy} onClick={() => review('reject')}>Reject</button></div></div>}
          {c.review_note && <div className="card"><b>Reviewer note:</b> {c.review_note}</div>}
          {c.has_receipt ? <div className="card"><h3>Receipt</h3><img className="receipt" src={receiptUrl(c.id)} alt="receipt" /></div> : <div className="card muted">Historical seeded claim: no receipt image.</div>}
          <div className="card"><h3>Extracted by AI</h3>
            <div className="kv"><span>Merchant</span><b>{ex.merchant || '-'}</b><span>Date</span><b>{ex.date || '-'}</b><span>City</span><b>{ex.city || '-'}</b><span>GSTIN</span><b>{ex.gstin || 'none found'}</b><span>Invoice</span><b>{ex.invoice_no || '-'}</b><span>Subtotal</span><b>{inr2(ex.subtotal)}</b><span>Tax</span><b>{inr2(ex.tax)}</b><span>Receipt total</span><b>{inr2(c.receipt_total)}</b><span>Category</span><b>{ex.category || c.category || '-'}</b><span>OCR confidence</span><b>{ex.confidence != null ? Math.round(ex.confidence * 100) + '%' : '-'}</b></div>
            {ex.items?.length > 0 && <table style={{ marginTop: 10 }}><tbody>{ex.items.map((i: any, n: number) => <tr key={n}><td>{i.name}</td><td>x{i.qty}</td><td className="right">{inr2(i.amount)}</td></tr>)}</tbody></table>}
            {c.forensics && <div style={{ marginTop: 10 }} className="muted">Forensics: score {c.forensics.score}. ELA {c.forensics.signals?.ela}, noise {c.forensics.signals?.noise}, digit-size {c.forensics.signals?.digit_height}, metadata {c.forensics.signals?.metadata}.</div>}
          </div>
        </div>
      </div>
    </>
  );
}
