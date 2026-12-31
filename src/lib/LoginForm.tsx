import type React from 'react';
import { useEffect, useState } from 'react';
import { Lock } from 'lucide-react';
import { api, serverMeta, setAdminPassword, setSession } from './api';

/**
 * Sign in as a member (user name + own password) or with the studio's main password.
 * `adminOnly`: pages only administrators may open.
 */
export default function LoginForm({ title, note, adminOnly, onDone }: { title: string; note?: string; adminOnly?: boolean; onDone: () => void }) {
  const [team, setTeam] = useState<boolean | null>(null);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    serverMeta().then(m => setTeam(!!m.team));
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (username.trim()) {
        const member = await api.login(username, password);
        if (!adminOnly || member.role === 'admin') return onDone();
        setSession('');
        setError('این بخش فقط برای مدیر است.');
      } else {
        setSession('');
        setAdminPassword(password);
        if ((await api.auth()).admin) return onDone();
        setError('رمز نادرست است');
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
    setAdminPassword('');
  }

  if (team === null) return null; // the fields must not change under someone's fingers
  const input = 'w-full rounded-xl border border-slate-300 bg-white text-slate-900 px-3.5 py-2.5 outline-none focus:border-(color:--ad-ink)';
  return (
    <form onSubmit={submit} className="glass rounded-3xl p-8 w-full max-w-sm mx-auto text-center space-y-4 text-slate-900">
      <div className="mx-auto w-12 h-12 rounded-2xl bg-(color:--ad-ink)/15 text-(color:--ad-ink) flex items-center justify-center">
        <Lock className="w-6 h-6" />
      </div>
      <h1 className="font-black text-lg">{title}</h1>
      {note && <p className="text-xs text-slate-500 leading-relaxed">{note}</p>}
      {team && <input value={username} onChange={e => setUsername(e.target.value)} dir="ltr" autoComplete="username" autoCapitalize="none" placeholder="نام کاربری" aria-label="نام کاربری" className={input} />}
      <input type="password" value={password} onChange={e => setPassword(e.target.value)} autoComplete="current-password" placeholder={team ? 'رمز' : 'رمز مدیر'} aria-label="رمز" className={input} />
      {team && <p className="text-[11px] text-slate-500">با رمز اصلی استودیو، نام کاربری را خالی بگذارید.</p>}
      {error && (
        <p role="alert" className="text-sm text-rose-600">
          {error}
        </p>
      )}
      <button disabled={busy || !password} className="w-full rounded-xl btn-ad hover:brightness-110 disabled:opacity-60 text-white font-black py-3">
        ورود
      </button>
    </form>
  );
}
