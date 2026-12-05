import { useEffect, useState } from 'react';
import { NavLink, Navigate, Route, Routes, useNavigate } from 'react-router-dom';
import { LayoutDashboard, Inbox, FileText, Users, MessageSquareText, ScrollText, FlaskConical, Activity, PlusCircle, LogOut, ShieldCheck, Wallet, UserCog, Briefcase } from 'lucide-react';
import { api, auth, User } from './api';
import Dashboard from './pages/Dashboard';
import { Claims, ClaimDetail, NewClaim } from './pages/Claims';
import { Employees, Ask, PolicyPage, EvalPage, SystemPage } from './pages/Other';

function Login() {
  const nav = useNavigate();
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
  return (
    <div className="login">
      <div className="hero">
        <div className="brand" style={{ padding: 0 }}><div className="logo"><ShieldCheck size={18} color="#fff" /></div> SpendGuard</div>
        <h1>Expense claims that check themselves.</h1>
        <p>Upload a receipt. AI reads it, checks it against your policy, hunts for duplicates, edits and split bills, and routes only the risky claims to a human, with the reason and the clause.</p>
        <div className="pills"><span>Multimodal extraction</span><span>Policy RAG with citations</span><span>Image forensics</span><span>Anomaly detection</span><span>Multi-agent review</span><span>Audit trail</span></div>
      </div>
      <div className="lbox">
        <h1 style={{ fontSize: 22 }}>Try the live demo</h1>
        <div className="demo-warn" role="note">Demo with synthetic data. Do not upload real receipts or personal or financial data.</div>
        <div className="sub">Pick a role. No signup. All data is synthetic.</div>
        {waking && <div className="muted row"><span className="spin" /> Waking the free-tier servers, up to a minute on first load...</div>}
        {demo.map((u) => (
          <button key={u.email} className="role" disabled={!!busy} onClick={() => go(u.email)}>
            <div className="ic">{icons[u.role]}</div>
            <div><b>{u.name} <span className="muted" style={{ fontWeight: 500 }}>({u.role})</span></b><small>{blurb[u.role]}</small></div>
            <span className="sp" />{busy === u.email && <span className="spin" />}
          </button>
        ))}
        {err && <div className="err">{err}</div>}
      </div>
    </div>
  );
}

function Shell({ user }: { user: User }) {
  const nav = useNavigate();
  const staff = user.role !== 'employee';
  const links = staff
    ? [['/', 'Dashboard', LayoutDashboard], ['/queue', 'Review queue', Inbox], ['/claims', 'All claims', FileText], ['/employees', 'Employee risk', Users], ['/ask', 'Ask finance', MessageSquareText], ['/policy', 'Policy', ScrollText], ['/eval', 'Eval suite', FlaskConical], ...(user.role === 'finance' ? [['/system', 'Audit & queue', Activity]] : [])]
    : [['/claims', 'My claims', FileText], ['/new', 'New claim', PlusCircle], ['/policy', 'Policy', ScrollText]];
  return (
    <div className="app">
      <aside className="side">
        <div className="brand"><div className="logo"><ShieldCheck size={18} color="#fff" /></div> SpendGuard</div>
        <nav className="nav">{links.map(([to, label, Icon]: any) => <NavLink key={to} to={to} end={to === '/'}><Icon size={18} />{label}</NavLink>)}</nav>
        <div className="me"><b>{user.name}</b><span>{user.role} · {user.team}</span><button onClick={() => { auth.clear(); nav('/'); location.reload(); }}><LogOut size={13} style={{ verticalAlign: -2 }} /> Switch role</button></div>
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
