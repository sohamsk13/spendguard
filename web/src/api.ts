export const API = (import.meta.env.VITE_API_URL || 'http://localhost:4000').replace(/\/$/, '') + '/api';
export type User = { id: number; role: 'employee' | 'manager' | 'finance'; team: string; name: string; email: string };
export const auth = {
  get token() { return localStorage.getItem('sg_token') || ''; },
  get user(): User | null { try { return JSON.parse(localStorage.getItem('sg_user') || 'null'); } catch { return null; } },
  set(t: string, u: User) { localStorage.setItem('sg_token', t); localStorage.setItem('sg_user', JSON.stringify(u)); },
  clear() { localStorage.removeItem('sg_token'); localStorage.removeItem('sg_user'); },
};
export async function api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: any = { ...(init.headers || {}) };
  if (auth.token) headers.Authorization = `Bearer ${auth.token}`;
  if (init.body && !(init.body instanceof FormData)) headers['Content-Type'] = 'application/json';
  const r = await fetch(API + path, { ...init, headers });
  if (r.status === 401 && path !== '/auth/login') { auth.clear(); location.href = '/'; }
  if (!r.ok) {
    let m = r.statusText;
    try { const j = await r.json(); m = Array.isArray(j.message) ? j.message.join(', ') : j.message || m; } catch { /* */ }
    throw new Error(m);
  }
  return r.json();
}
export const inr = (n: number | string | null | undefined) => (n == null ? '-' : 'Rs. ' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 0 }));
export const inr2 = (n: any) => (n == null ? '-' : 'Rs. ' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
export const receiptUrl = (id: number) => `${API}/claims/${id}/receipt?token=${auth.token}`;
export const STATUS: Record<string, { label: string; cls: string }> = {
  submitted: { label: 'Queued', cls: 'gray' }, processing: { label: 'Analyzing', cls: 'blue' }, auto_approved: { label: 'Auto-approved', cls: 'green' },
  needs_review: { label: 'Needs review', cls: 'amber' }, approved: { label: 'Approved', cls: 'green' }, rejected: { label: 'Rejected', cls: 'red' }, failed: { label: 'Failed', cls: 'red' },
};

export async function download(path: string, filename: string) {
  const r = await fetch(API + path, { headers: { Authorization: `Bearer ${auth.token}` } });
  if (!r.ok) throw new Error('Export failed');
  const url = URL.createObjectURL(await r.blob());
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click(); URL.revokeObjectURL(url);
}
