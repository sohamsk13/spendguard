import { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { LayoutDashboard, Inbox, FileText, Users, MessageSquareText, ScrollText, FlaskConical, Activity, PlusCircle, LogOut, ShieldCheck, Wallet, UserCog, Briefcase, Sparkles, ArrowRight, ScanText, Scale, FileSearch, Copy, Gavel, Bot } from 'lucide-react';
import { Avatar } from './ui';
import { api, auth, User } from './api';
import Dashboard from './pages/Dashboard';
import { Claims, ClaimDetail, NewClaim } from './pages/Claims';
import { Employees, Ask, PolicyPage, EvalPage, SystemPage } from './pages/Other';

function Login() {
  const [demo, setDemo] = useState<any[]>([]);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [waking, setWaking] = useState(true);
  useEffect(() => { api('/auth/demo-users').then((d) => { setDemo(d); setWaking(false); }).catch(() => setTimeout(() => location.reload(), 8000)); }, []);
  const go = async (email: string) => {
    setBusy(email); setErr('');
    try { const r = await api('/auth/login', { method: 'POST', body: JSON.stringify({ email, password: 'demo1234' }) }); auth.set(r.token, r.user); window.location.assign(r.user.role === 'employee' ? '/claims' : '/'); }
    catch (e: any) { setErr(e.message); setBusy(''); }
  };
  const icons: any = { finance: <Wallet size={20} />, manager: <UserCog size={20} />, employee: <Briefcase size={20} /> };
  const blurb: any = { finance: 'Company-wide spend, fraud queue, policy, eval suite and audit trail', manager: 'Team spend and the review queue with AI recommendations', employee: 'Upload a receipt and watch the AI review it live' };
  const feats: [any, string, string][] = [
    [<ScanText size={20} />, 'Multimodal extraction', 'Reads merchant, GSTIN, line items, tax and total straight from the receipt photo, with a confidence score.'],
    [<Scale size={20} />, 'Policy RAG with citations', 'Your written policy becomes enforceable rules. Every flag cites the exact clause it came from.'],
    [<FileSearch size={20} />, 'Image forensics', 'Error-level analysis, noise and digit-size checks catch edited totals and re-saved copies.'],
    [<Copy size={20} />, 'Duplicates and split bills', 'Perceptual hashing and field matching find resubmitted bills and expenses split to dodge limits.'],
    [<Activity size={20} />, 'Anomaly detection', 'An isolation forest scores each claim against peer behavior so odd spend stands out.'],
    [<Gavel size={20} />, 'Multi-agent review', 'Extractor, policy checker, fraud analyst and decider reach a verdict you can inspect agent by agent.'],
  ];
  const steps: [string, string][] = [['Upload', 'Employee drops in a receipt and the amount claimed.'], ['Analyze', 'AI extracts, checks forensics, duplicates and policy.'], ['Route', 'Clean claims auto-approve. Risky ones go to a human.'], ['Audit', 'Every decision lands in a hash-chained audit log.']];
  return (
    <div className="land">
      <header className="lhero">
        <div className="lnav">
          <div className="brand" style={{ padding: 0 }}><div className="logo"><ShieldCheck size={17} color="#fff" /></div> SpendGuard</div>
          <div className="links"><a href="#features">Features</a><a href="#how">How it works</a><a href="#product">Product</a></div>
          <a href="#demo" className="btn ghost sm">Try the demo</a>
        </div>
        <div className="in">
          <div>
            <span className="eyebrow"><Sparkles size={14} /> AI expense review for finance teams</span>
            <h1>Expense claims that <em>check themselves.</em></h1>
            <p className="lede">Upload a receipt. AI reads it, checks it against your policy, hunts for duplicates, edits and split bills, and routes only the risky claims to a human, with the reason and the clause.</p>
            <div className="row"><a href="#demo" className="btn primary lg">Try the live demo <ArrowRight size={16} /></a><a href="#how" className="btn ghost lg">See how it works</a></div>
            <div className="lstats"><div><b>14</b><span>fraud and policy checks</span></div><div><b>4</b><span>review agents</span></div><div><b>100%</b><span>decisions audit-logged</span></div></div>
          </div>
          <div className="demo-card" id="demo">
            <h2>Try the live demo</h2>
            <div className="muted" style={{ marginTop: 4 }}>Pick a role. No signup. All data is synthetic.</div>
            <div className="demo-warn" role="note">Demo with synthetic data. Do not upload real receipts or personal or financial data.</div>
            {waking && <div className="muted row"><span className="spin" /> Waking the free-tier servers, up to a minute on first load...</div>}
            {demo.map((u) => (
              <button key={u.email} className="role" disabled={!!busy} onClick={() => go(u.email)}>
                <div className="ic">{icons[u.role]}</div>
                <div><b>{u.name} <span className="muted" style={{ fontWeight: 500 }}>({u.role})</span></b><small>{blurb[u.role]}</small></div>
                <span className="sp" />{busy === u.email ? <span className="spin" /> : <ArrowRight size={18} className="go" />}
              </button>
            ))}
            {err && <div className="err">{err}</div>}
          </div>
        </div>
      </header>
      <section className="lsec" id="product">
        <h2>See why a claim was flagged</h2><div className="lead">Every verdict comes with the evidence, the policy clause and the agent that raised it.</div>
        <div className="mock">
          <div className="l">
            <div className="row"><b style={{ fontSize: 17 }}>SG-229 · Curry Leaf Kitchen</b><span className="sp" /><span className="chip amber">Needs review</span></div>
            <div className="muted" style={{ margin: '4px 0 16px' }}>Engineering · Rs. 593.24 claimed</div>
            <div className="flag high"><div className="t"><span className="chip high">high</span>Near-duplicate receipt image</div><div className="d">Looks like claim 227 (perceptual hash distance 2).</div></div>
            <div className="flag critical"><div className="t"><span className="chip critical">critical</span>Receipt image shows signs of editing</div><div className="d">Error-level analysis shows regions with a different compression history.</div></div>
            <div className="flag"><div className="t"><span className="chip medium">medium</span>Policy violation: cap</div><div className="d">Day total Rs. 1,186 for Meals exceeds the daily cap.</div><div className="cite"><b>Clause 2.1:</b> Meals are reimbursable up to Rs. 1,000 per person per day.</div></div>
          </div>
          <div className="r">
            <h3>Review agents</h3>
            {[['Extractor', 'ok', 'Read 2 line items, total Rs. 593.24.'], ['Policy checker', 'violations', 'Day total exceeds the Rs. 1,000 cap.'], ['Fraud analyst', 'suspicious', 'Near-duplicate and edited image.'], ['Decider', 'human_review', 'Recommends reject, 99% confidence.']].map(([a, v, t]) => <div className="agent" key={a}><div className="av2"><Bot size={17} /></div><div><b>{a}</b> <span className="chip gray">{v}</span><div className="muted">{t}</div></div></div>)}
          </div>
        </div>
      </section>
      <section className="lsec" id="features"><h2>Everything a finance team checks by hand</h2><div className="lead">Six detectors and one decision layer, running on every claim before a person sees it.</div>
        <div className="feats">{feats.map(([i, t, d]) => <div className="feat" key={t}><div className="ico">{i}</div><h4>{t}</h4><p>{d}</p></div>)}</div></section>
      <section className="lsec" id="how"><h2>From receipt to decision in seconds</h2><div className="lead">Humans only handle the claims that need judgment.</div>
        <div className="steps">{steps.map(([t, d]) => <div className="step" key={t}><b>{t}</b><span>{d}</span></div>)}</div></section>
      <div className="lcta"><div><h2>Watch the AI review a claim live</h2><p>Pick the employee role, upload a synthetic receipt and follow the pipeline.</p></div><a href="#demo" className="btn lg" style={{ background: '#fff', color: '#12102e' }}>Try the live demo <ArrowRight size={16} /></a></div>
      <footer className="lfoot"><span>SpendGuard, an AI expense fraud detection demo. Synthetic data only.</span><a href="https://github.com/sohamsk13/spendguard" target="_blank" rel="noreferrer">GitHub</a></footer>
    </div>
  );
}

function Shell({ user }: { user: User }) {
  const nav = useNavigate();
  const staff = user.role !== 'employee';
  const [pending, setPending] = useState(0);
  useEffect(() => { if (!staff) return; const f = () => api('/claims/queue').then((r) => setPending(r.length)).catch(() => undefined); f(); const t = setInterval(f, 8000); return () => clearInterval(t); }, [staff]);
  const groups: [string, any[][]][] = staff
    ? [['Overview', [['/', 'Dashboard', LayoutDashboard], ['/queue', 'Review queue', Inbox], ['/claims', 'All claims', FileText]]],
       ['Insights', [['/employees', 'Employee risk', Users], ['/ask', 'Ask finance', MessageSquareText]]],
       ['Governance', [['/policy', 'Policy', ScrollText], ['/eval', 'Eval suite', FlaskConical], ...(user.role === 'finance' ? [['/system', 'Audit & queue', Activity]] : [])]]]
    : [['Expenses', [['/claims', 'My claims', FileText], ['/new', 'New claim', PlusCircle], ['/policy', 'Policy', ScrollText]]]];
  return (
    <div className="app">
      <aside className="side">
        <div className="brand"><div className="logo"><ShieldCheck size={17} color="#fff" /></div> SpendGuard</div>
        {groups.map(([g, links]) => <div key={g}><div className="navgroup">{g}</div><nav className="nav">{links.map(([to, label, Icon]: any) => <NavLink key={to} to={to} end={to === '/'}><Icon size={18} />{label}{to === '/queue' && pending > 0 && <span className="badge">{pending}</span>}</NavLink>)}</nav></div>)}
        <div className="me"><div className="who"><Avatar name={user.name} /><div><b>{user.name}</b><span className="r">{user.role} · {user.team}</span></div></div><button onClick={() => { auth.clear(); nav('/'); location.reload(); }}><LogOut size={13} style={{ verticalAlign: -2 }} /> Switch role</button></div>
      </aside>
      <main className="main">
        <Routes>
          <Route path="/" element={staff ? <Dashboard user={user} /> : <Navigate to="/claims" />} />
          <Route path="/queue" element={<Claims user={user} queue />} />
          <Route path="/claims" element={<Claims user={user} />} />
          <Route path="/claims/:id" element={<ClaimDetail user={user} />} />
          <Route path="/new" element={<NewClaim />} />
          <Route path="/employees" element={<Employees />} />
          <Route path="/ask" element={<Ask />} />
          <Route path="/policy" element={<PolicyPage user={user} />} />
          <Route path="/eval" element={<EvalPage user={user} />} />
          <Route path="/system" element={<SystemPage />} />
          <Route path="*" element={<Navigate to="/" />} />
        </Routes>
      </main>
    </div>
  );
}

export default function App() {
  const user = auth.user;
  return user && auth.token ? <Shell user={user} /> : <Login />;
}
