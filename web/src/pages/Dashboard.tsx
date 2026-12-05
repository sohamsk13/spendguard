import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { Sparkles, Wallet, ShieldAlert, CheckCheck, Inbox, Ban } from 'lucide-react';
import { api, inr, STATUS, User } from '../api';
import { Avatar } from '../ui';

const COLORS = ['#5b4bf5', '#8b5cf6', '#06b6d4', '#f59e0b', '#10b981', '#ef4444'];
export const FLAG_LABEL: Record<string, string> = { DUPLICATE_EXACT: 'Exact duplicate', DUPLICATE_NEAR: 'Near duplicate', DUPLICATE_FIELDS: 'Same bill details', AMOUNT_MISMATCH: 'Amount mismatch', SPLIT_BILL: 'Split bill', IMPOSSIBLE_CLAIM: 'Impossible location', TAMPERED_RECEIPT: 'Tampered image', ARITHMETIC_INCONSISTENT: 'Bill does not add up', SPEND_ANOMALY: 'Spend anomaly', POLICY_ALCOHOL_BAN: 'Alcohol', POLICY_WEEKEND_BAN: 'Weekend claim', POLICY_CAP: 'Over cap', POLICY_GSTIN_REQUIRED: 'No GSTIN', POLICY_SUBMISSION_WINDOW: 'Late submission' };

export function DemoButton({ onDone }: { onDone?: () => void }) {
  const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  return (
    <>
      <button className="btn primary" disabled={busy} onClick={async () => { setBusy(true); setErr(''); try { await api('/demo/scenarios', { method: 'POST' }); onDone?.(); nav('/claims'); } catch (e: any) { setErr(e.message); } setBusy(false); }}>
        {busy ? <span className="spin" /> : <Sparkles size={16} />} Run fraud demo (9 synthetic receipts)
      </button>
      {JSON.parse(localStorage.getItem('sg_user') || '{}').role === 'finance' && (
        <button className="btn ghost" disabled={busy} onClick={async () => { if (!confirm('Delete all demo claims?')) return; setBusy(true); setErr(''); try { await api('/demo/reset', { method: 'POST' }); onDone?.(); } catch (e: any) { setErr(e.message); } setBusy(false); }}>Reset demo data</button>
      )}
      {err && <div className="err">{err}</div>}
    </>
  );
}

export default function Dashboard({ user }: { user: User }) {
  const [d, setD] = useState<any>(null);
  const [days, setDays] = useState(120);
  const [err, setErr] = useState('');
  const nav = useNavigate();
  useEffect(() => { setD(null); api('/analytics/overview?days=' + days).then(setD).catch((e) => setErr(e.message)); }, [days]);
  if (err) return <div className="err">{err}</div>;
  if (!d) return <div className="empty"><span className="spin" /> Loading dashboard...</div>;
  const k = d.kpi;
  return (
    <>
      <div className="top">
        <div><div className="crumb">Overview</div><h1>{d.scope} spend overview</h1><div className="sub">Last {days} days. Every claim reviewed by AI before a human sees it.</div></div>
        <div className="row"><select style={{ width: 150 }} value={days} onChange={(e) => setDays(+e.target.value)}><option value={30}>Last 30 days</option><option value={120}>Last 120 days</option><option value={365}>Last 12 months</option></select><DemoButton /></div>
      </div>
      <div className="grid g5">
        <div className="card kpi hot"><div className="ico"><Wallet size={17} /></div><div className="l">Total spend</div><div className="v">{inr(k.total_spend)}</div><div className="s">{k.claims} claims</div></div>
        <div className="card kpi amber"><div className="ico"><ShieldAlert size={17} /></div><div className="l">Flagged by AI</div><div className="v">{k.claims ? Math.round((k.flagged / k.claims) * 100) : 0}%</div><div className="s">{k.flagged} claims with flags</div></div>
        <div className="card kpi green"><div className="ico"><CheckCheck size={17} /></div><div className="l">Auto-approved</div><div className="v">{k.claims ? Math.round((k.auto_approved / k.claims) * 100) : 0}%</div><div className="s">no human time spent</div></div>
        <div className="card kpi link" onClick={() => nav('/queue')}><div className="ico"><Inbox size={17} /></div><div className="l">Awaiting review</div><div className="v">{k.pending_review}</div><div className="s">{inr(k.at_risk_amount)} high risk</div></div>
        <div className="card kpi red"><div className="ico"><Ban size={17} /></div><div className="l">Rejected</div><div className="v">{inr(k.rejected_amount)}</div><div className="s">stopped before payout</div></div>
      </div>
      <div className="grid g2" style={{ marginTop: 16 }}>
        <div className="card"><h3>Weekly spend vs flagged spend</h3>
          <ResponsiveContainer width="100%" height={260}><AreaChart data={d.trend}><defs><linearGradient id="a" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#5b4bf5" stopOpacity={0.28} /><stop offset="100%" stopColor="#5b4bf5" stopOpacity={0} /></linearGradient></defs>
            <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#eef0f5" /><XAxis dataKey="week" tick={{ fontSize: 11 }} /><YAxis tick={{ fontSize: 11 }} tickFormatter={(v) => (v >= 1000 ? v / 1000 + 'k' : v)} /><Tooltip formatter={(v: any) => inr(v)} />
            <Area isAnimationActive={false} dataKey="spend" name="Spend" stroke="#5b4bf5" fill="url(#a)" strokeWidth={2.5} /><Area isAnimationActive={false} dataKey="flagged" name="Flagged" stroke="#ef4444" fill="#ef444414" strokeWidth={2} /></AreaChart></ResponsiveContainer></div>
        <div className="card"><h3>Spend by category</h3>
          <ResponsiveContainer width="100%" height={260}><PieChart><Pie isAnimationActive={false} data={d.by_category} dataKey="value" nameKey="name" innerRadius={62} outerRadius={92} paddingAngle={4} cornerRadius={5} stroke="none">{d.by_category.map((_: any, i: number) => <Cell key={i} fill={COLORS[i % COLORS.length]} />)}</Pie><Tooltip formatter={(v: any) => inr(v)} /></PieChart></ResponsiveContainer>
          <div className="row" style={{ justifyContent: 'center', gap: 14 }}>{d.by_category.map((c: any, i: number) => <span key={c.name} className="muted"><b style={{ color: COLORS[i % COLORS.length] }}>●</b> {c.name}</span>)}</div></div>
      </div>
      <div className="grid g3" style={{ marginTop: 16 }}>
        <div className="card"><h3>What the AI caught</h3>
          {d.flag_types.length === 0 && <div className="muted">No flags in this period.</div>}
          <ResponsiveContainer width="100%" height={Math.max(120, d.flag_types.length * 34)}><BarChart data={d.flag_types.map((f: any) => ({ ...f, name: FLAG_LABEL[f.code] || f.code }))} layout="vertical" margin={{ left: 40 }}><XAxis type="number" hide /><YAxis type="category" dataKey="name" tick={{ fontSize: 12 }} width={130} /><Tooltip /><Bar isAnimationActive={false} dataKey="n" fill="#8b5cf6" radius={6} barSize={12} /></BarChart></ResponsiveContainer></div>
        <div className="card"><h3>Spend by team</h3>
          {d.by_team.map((t: any) => <div key={t.name} style={{ marginBottom: 12 }}><div className="row"><b>{t.name}</b><span className="sp" /><span>{inr(t.value)}</span></div><div className="bar"><i style={{ width: (t.value / d.by_team[0].value) * 100 + '%' }} /></div></div>)}</div>
        <div className="card"><h3>Top spenders</h3>
          <table><tbody>{d.top_employees.map((e: any) => <tr key={e.name}><td><div className="person"><Avatar name={e.name} size="sm" /><div><b>{e.name}</b><small>{e.team}</small></div></div></td><td className="right amt">{inr(e.spend)}<div className="muted" style={{ fontWeight: 400, fontSize: 12 }}>{e.claims} claims</div></td></tr>)}</tbody></table></div>
      </div>
      <div className="card" style={{ marginTop: 16 }}><h3>Claim status mix</h3><div className="row">{d.by_status.map((s: any) => <span key={s.name} className={'chip ' + (STATUS[s.name]?.cls || 'gray')}>{STATUS[s.name]?.label || s.name}: {s.value}</span>)}</div></div>
    </>
  );
}
