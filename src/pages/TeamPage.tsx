import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import { Home, Loader2, Pencil, Trash2, UserPlus } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import { route } from '../lib/paths';
import { hideSplash } from '../lib/splash';
import { ColorModeToggle, useAdminTheme } from '../lib/adminTheme';
import LoginForm from '../lib/LoginForm';
import { LoadFailed } from '../builder/liveSettings';
import { Modal } from '../builder/panels';
import { Field, Section, TextInput, Toggle } from '../builder/ui';
import { PASSWORD_MIN, ROLES, type Member, type Role } from '../shared/project';

/** Members of the studio; a member who isn't an administrator only changes their own password here. */
export default function TeamPage() {
  useAdminTheme(null);
  const [data, setData] = useState<Awaited<ReturnType<typeof api.team>> | null>(null);
  const [state, setState] = useState<'loading' | 'locked' | 'ready' | 'error'>('loading');
  const [error, setError] = useState('');
  const [edit, setEdit] = useState<Partial<Member> | null>(null);
  const load = useCallback(() => {
    api
      .team()
      .then(d => (setData(d), setState('ready')))
      .catch(e => {
        setError((e as Error).message);
        setState(e instanceof ApiError && e.status === 403 ? 'locked' : 'error');
      });
  }, []);
  useEffect(() => {
    hideSplash();
    document.title = 'اعضای استودیو';
    load();
  }, [load]);

  if (state === 'loading') return <div className="min-h-[100dvh] flex items-center justify-center admin-bg"><Loader2 className="w-8 h-8 animate-spin text-(color:--ad-ink)" /></div>;
  if (state === 'locked') return <div className="min-h-[100dvh] flex items-center justify-center admin-bg p-6"><LoginForm title="اعضای استودیو" onDone={load} /></div>;
  return (
    <div className="min-h-[100dvh] admin-bg text-slate-900">
      <header className="glass !border-x-0 !border-t-0 sticky top-0 z-30">
        <div className="max-w-3xl mx-auto px-4 h-14 flex items-center gap-3">
          <a href={route()} className="p-2 -mr-2 rounded-xl hover:bg-white/60 text-slate-600" title="صفحه اصلی"><Home className="w-5 h-5" /></a>
          <h1 className="font-black text-gradient-ad flex-1">اعضای استودیو</h1>
          <ColorModeToggle className="text-slate-600" />
        </div>
      </header>
      <main className="max-w-3xl mx-auto px-4 py-6 space-y-4">
        {state === 'error' && <LoadFailed message={error} onRetry={load} />}
        {data?.admin && (
          <Section title="حساب‌ها" description="هر نفر با نام کاربری و رمز خودش وارد می‌شود، پس معلوم است هر تغییر را چه کسی داده. رمز اصلی استودیو همیشه کار می‌کند؛ آن را فقط پیش مدیر نگه دارید.">
            <button onClick={() => setEdit({})} className="inline-flex items-center gap-1.5 rounded-xl btn-ad text-white text-sm font-bold px-4 py-2.5"><UserPlus className="w-4 h-4" /> عضو جدید</button>
            {!data.members.length && <p className="text-sm text-slate-500">هنوز عضوی اضافه نشده است.</p>}
            <ul className="divide-y divide-slate-200">
              {data.members.map(m => (
                <li key={m.id} className={`flex items-center gap-3 py-3 ${m.active ? '' : 'opacity-60'}`}>
                  <div className="flex-1 min-w-0">
                    <p className="font-bold">{m.name} {m.id === data.me && <span className="text-xs text-slate-500">(شما)</span>}</p>
                    <p className="text-xs text-slate-500"><span dir="ltr">{m.username}</span>، {ROLES[m.role].label}{!m.active && '، غیرفعال'}{m.mobile && <>، <span dir="ltr">{m.mobile}</span></>}</p>
                  </div>
                  <button onClick={() => setEdit(m)} className="p-2 rounded-xl hover:bg-slate-100" aria-label={`ویرایش ${m.name}`}><Pencil className="w-4 h-4" /></button>
                  {m.id !== data.me && (
                    <button
                      onClick={async () => {
                        if (!confirm(`حساب «${m.name}» حذف شود؟ دعوتنامه‌هایش می‌مانند. اگر شاید برگردد، به‌جای حذف آن را غیرفعال کنید.`)) return;
                        try {
                          await api.removeMember(m.id);
                          load();
                        } catch (e) {
                          alert((e as Error).message);
                        }
                      }}
                      className="p-2 rounded-xl text-rose-600 hover:bg-rose-50"
                      aria-label={`حذف ${m.name}`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </Section>
        )}
        {data?.me && <OwnPassword />}
      </main>
      {edit && <MemberForm member={edit} onClose={() => setEdit(null)} onSaved={() => (setEdit(null), load())} />}
    </div>
  );
}

function MemberForm({ member, onClose, onSaved }: { member: Partial<Member>; onClose: () => void; onSaved: () => void }) {
  const [m, setM] = useState({ name: '', username: '', mobile: '', role: 'designer' as Role, active: true, ...member, password: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.saveMember(member.id ?? '', m);
      onSaved();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }
  return (
    <Modal title={member.id ? `ویرایش ${member.name}` : 'عضو جدید'} onClose={onClose}>
      <form onSubmit={submit} className="space-y-4">
        <Field label="نام"><TextInput value={m.name} maxLength={60} onChange={e => setM({ ...m, name: e.target.value })} aria-label="نام" /></Field>
        <div className="grid sm:grid-cols-2 gap-4">
          <Field label="نام کاربری" hint="حروف انگلیسی کوچک و عدد"><TextInput ltr value={m.username} autoCapitalize="none" onChange={e => setM({ ...m, username: e.target.value })} aria-label="نام کاربری" /></Field>
          <Field label={member.id ? 'رمز جدید' : 'رمز'} hint={member.id ? 'خالی بماند، رمز فعلی حفظ می‌شود.' : `حداقل ${PASSWORD_MIN.toLocaleString('fa-IR')} نویسه`}><TextInput ltr type="text" autoComplete="off" value={m.password} onChange={e => setM({ ...m, password: e.target.value })} aria-label="رمز عضو" /></Field>
          <Field label="موبایل" hint="برای پیامک نظر کارفرما"><TextInput ltr inputMode="tel" value={m.mobile} onChange={e => setM({ ...m, mobile: e.target.value })} aria-label="موبایل" /></Field>
          <Field label="نقش" hint={ROLES[m.role].hint}>
            <select value={m.role} onChange={e => setM({ ...m, role: e.target.value as Role })} aria-label="نقش" className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5">
              {Object.entries(ROLES).map(([id, r]) => <option key={id} value={id}>{r.label}</option>)}
            </select>
          </Field>
        </div>
        {member.id && <Toggle checked={m.active} onChange={active => setM({ ...m, active })} label="حساب فعال است" />}
        {error && <p role="alert" className="text-sm text-rose-600">{error}</p>}
        <button disabled={busy} className="rounded-xl btn-ad text-white font-bold px-5 py-2.5 disabled:opacity-60">ذخیره</button>
      </form>
    </Modal>
  );
}

function OwnPassword() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  return (
    <Section title="تغییر رمز من">
      <form
        className="grid sm:grid-cols-2 gap-4"
        onSubmit={async e => {
          e.preventDefault();
          try {
            await api.changePassword(current, next);
            setMsg({ ok: true, text: 'رمز عوض شد. در دستگاه‌های دیگر باید دوباره وارد شوید.' });
            setCurrent('');
            setNext('');
          } catch (err) {
            setMsg({ ok: false, text: (err as Error).message });
          }
        }}
      >
        <Field label="رمز فعلی"><TextInput ltr type="password" autoComplete="current-password" value={current} onChange={e => setCurrent(e.target.value)} aria-label="رمز فعلی" /></Field>
        <Field label="رمز جدید"><TextInput ltr type="password" autoComplete="new-password" value={next} onChange={e => setNext(e.target.value)} aria-label="رمز جدید" /></Field>
        <div className="sm:col-span-2 flex flex-wrap items-center gap-3">
          <button disabled={!current || !next} className="rounded-xl btn-ink font-bold px-5 py-2.5 text-sm disabled:opacity-50">تغییر رمز</button>
          {msg && <span role="status" className={`text-sm font-bold ${msg.ok ? 'text-emerald-700' : 'text-rose-600'}`}>{msg.text}</span>}
        </div>
      </form>
    </Section>
  );
}
