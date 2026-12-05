const PALETTE = ['#5b4bf5', '#0f9d6b', '#e0364a', '#d98a0b', '#2f6bf0', '#8b5cf6', '#0e8fa3', '#c2410c'];
export const Avatar = ({ name, size }: { name?: string; size?: 'sm' }) => {
  const n = name || '?';
  const initials = n.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
  let h = 0; for (const ch of n) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return <span className={'av' + (size ? ' ' + size : '')} style={{ background: PALETTE[h % PALETTE.length] }}>{initials}</span>;
};
