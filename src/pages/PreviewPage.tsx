import type React from 'react';
import { useEffect, useMemo, useState } from 'react';
import { CircleCheck, Eye, MessageSquare, MousePointerClick, TriangleAlert, X } from 'lucide-react';
import InvitationView from '../invitation/InvitationView';
import { api, ApiError, setClientAuth, type Feedback } from '../lib/api';
import { AttachFiles, Conversation } from '../lib/Conversation';
import { PARTS, type Change } from '../shared/parts';
import type { Attachment } from '../shared/project';
import { decodeSafe, useDialog } from '../lib/browser';
import { hideSplash } from '../lib/splash';
import { local } from '../lib/storage';
import { ColorModeToggle, scopeClass, useColorMode } from '../lib/adminTheme';
import { adminPalette } from '../shared/color';
import { validateForPublish, type InvitationConfig } from '../shared/invitation';

/** Read-only preview of a draft for the client: missing items in red, plus comments / approval. */
export default function PreviewPage({ id }: { id: string }) {
  const [config, setConfig] = useState<InvitationConfig | null>(null);
  const [revision, setRevision] = useState(0);
  const [published, setPublished] = useState(false);
  const [error, setError] = useState<'denied' | 'network' | null>(null);
  const [panel, setPanel] = useState(false);
  const [view, setView] = useState<{ approved: boolean; feedback: Feedback[]; changes: Change[]; changesSince: string }>({ approved: false, feedback: [], changes: [], changesSince: '' });
  /** Choosing the part of the page a comment is about */
  const [picking, setPicking] = useState(false);
  const [part, setPart] = useState('');
  const token = decodeSafe(window.location.hash.slice(1));
  const params = new URLSearchParams(window.location.search);

  useEffect(() => {
    document.title = 'پیش‌نمایش دعوتنامه';
    setClientAuth({ id, token });
    api
      .preview(id, token)
      .then(r => {
        setConfig(r.config);
        setRevision(r.revision);
        setPublished(r.published);
        setView({ approved: r.approved, feedback: r.feedback, changes: r.changes, changesSince: r.changesSince });
      })
      .catch(e => setError(e instanceof ApiError && e.status === 404 ? 'denied' : 'network'))
      .finally(hideSplash);
  }, [id, token]);

  // Kept here: the panel closes while the client points at a part.
  const [message, setMessage] = useState('');
  const [files, setFiles] = useState<Attachment[]>([]);
  const missing = useMemo(() => (config ? validateForPublish(config).length : 0), [config]);
  // The client's panel follows the light/dark choice, in the invitation's own palette.
  // Only the panel: the invitation itself is always shown as designed.
  const { mode } = useColorMode();
  const p = config?.theme.primary;
  const a = config?.theme.accent;
  const palette = useMemo(() => adminPalette(p && a ? { primary: p, accent: a } : null, mode) as React.CSSProperties, [p, a, mode]);
  const scope = scopeClass(mode, 'light');

  if (error) {
    return (
      <div className="min-h-[100dvh] flex flex-col items-center justify-center gap-3 bg-slate-900 text-white p-6 text-center">
        <p className="text-2xl font-black">{error === 'denied' ? 'پیش‌نمایش در دسترس نیست' : 'ارتباط برقرار نشد'}</p>
        <p className="text-slate-400">{error === 'denied' ? 'لینک را بررسی کنید یا از طراح دعوتنامه لینک جدید بگیرید.' : 'اتصال اینترنت را بررسی کنید.'}</p>
        {error === 'network' && (
          <button onClick={() => window.location.reload()} className="mt-2 rounded-xl bg-white text-slate-900 font-bold px-5 py-2.5">
            تلاش دوباره
          </button>
        )}
      </div>
    );
  }
  if (!config) return null;
  return (
    <>
      <InvitationView
        config={config}
        onPick={picking ? p => (setPart(p), setPicking(false), setPanel(true)) : undefined}
        showMissing guestName={params.get('to') || ''} initialLang={params.get('lang') === 'en' ? 'en' : 'fa'} />
      <div className="fixed bottom-0 inset-x-0 z-[150] flex flex-col items-center gap-2 p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pointer-events-none" dir="rtl">
        {picking ? (
          <div style={palette} className={`${scope} pointer-events-auto flex items-center gap-3 rounded-2xl bg-white text-slate-900 px-4 py-2.5 text-xs font-bold shadow-xl`}>
            روی بخشی که باید عوض شود بزنید؛ برای صفحه‌های بعد از دکمه‌های خود دعوتنامه استفاده کنید.
            <button onClick={() => (setPicking(false), setPanel(true))} className="font-black text-rose-600 whitespace-nowrap">انصراف</button>
          </div>
        ) : (
          <div className="flex gap-2">
            <button onClick={() => setPicking(true)} style={palette} className={`${scope} pointer-events-auto inline-flex items-center gap-2 rounded-full bg-white text-slate-900 px-4 py-2 text-xs font-black shadow-xl`}>
              <MousePointerClick className="w-4 h-4" /> نظر روی یک بخش
            </button>
            <button onClick={() => setPanel(true)} style={palette} className={`${scope} pointer-events-auto inline-flex items-center gap-2 rounded-full bg-white text-slate-900 px-4 py-2 text-xs font-black shadow-xl`}>
              <MessageSquare className="w-4 h-4" /> نظرها و تأیید
              {view.changes.length > 0 && <span className="rounded-full btn-ad text-white px-1.5">{view.changes.length.toLocaleString('fa-IR')} تغییر</span>}
            </button>
          </div>
        )}
        <div className={`no-invert pointer-events-auto flex items-center gap-2 rounded-full px-4 py-2 text-xs font-bold shadow-xl ${missing ? 'bg-red-600 text-white' : 'bg-slate-900/90 text-white'}`}>
          {missing ? <TriangleAlert className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          {[view.approved ? 'این نسخه را تأیید کرده‌اید' : published ? 'پیش‌نمایش آخرین تغییرات — دعوتنامه منتشر شده است' : 'پیش‌نمایش — هنوز منتشر نشده', missing ? `${missing.toLocaleString('fa-IR')} مورد هنوز تکمیل نشده (کادر قرمز)` : ''].filter(Boolean).join(' — ')}
        </div>
      </div>
      {panel && <FeedbackPanel scope={scope} palette={palette} id={id} token={token} revision={revision} missing={missing} part={part} setPart={setPart} message={message} setMessage={setMessage} files={files} setFiles={setFiles} view={view} setView={setView} onPick={() => (setPanel(false), setPicking(true))} onClose={() => setPanel(false)} />}
    </>
  );
}

function FeedbackPanel({
  scope,
  palette,
  id,
  token,
  revision,
  missing,
  part,
  setPart,
  message,
  setMessage,
  files,
  setFiles,
  view,
  setView,
  onPick,
  onClose,
}: {
  scope: string;
  palette: React.CSSProperties;
  id: string;
  token: string;
  revision: number;
  missing: number;
  part: string;
  setPart: (p: string) => void;
  message: string;
  setMessage: (m: string) => void;
  files: Attachment[];
  setFiles: React.Dispatch<React.SetStateAction<Attachment[]>>;
  view: { approved: boolean; feedback: Feedback[]; changes: Change[]; changesSince: string };
  setView: (v: { approved: boolean; feedback: Feedback[]; changes: Change[]; changesSince: string }) => void;
  onPick: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(() => local.get('feedback-name') || '');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<'' | 'comment' | 'approved' | 'outdated'>('');
  const [error, setError] = useState('');
  const dialog = useDialog<HTMLDivElement>(onClose);
  const input = 'w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-(color:--ad-ink)';

  async function send(approved: boolean) {
    if (!approved && !message.trim() && !files.length) return setError('متن نظر را بنویسید یا فایلی اضافه کنید.');
    if (approved && !confirm('این نسخه از دعوتنامه را تأیید می‌کنید؟')) return;
    setBusy(true);
    setError('');
    try {
      local.set('feedback-name', name);
      const r = await api.sendFeedback(id, token, { name: name.trim(), message: message.trim(), approved, revision, part, files });
      setDone(r.outdated && approved ? 'outdated' : approved ? 'approved' : 'comment');
      setView({ ...view, approved: r.approved, feedback: r.feedback });
      setMessage('');
      setFiles([]);
      setPart('');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className={`${scope} fixed inset-0 z-[200] bg-black/50 backdrop-blur-sm flex items-end sm:items-center justify-center p-3`} style={palette} dir="rtl" onClick={onClose}>
      <div {...dialog} aria-label="نظر شما درباره دعوتنامه" onClick={e => e.stopPropagation()} className="outline-none w-full max-w-lg max-h-[88dvh] overflow-y-auto bg-white rounded-3xl shadow-2xl p-5 space-y-3 text-slate-800">
        <div className="flex items-center justify-between">
          <h2 className="font-black text-lg flex-1">نظر شما درباره دعوتنامه</h2>
          <ColorModeToggle className="text-slate-500" />
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100" aria-label="بستن">
            <X className="w-5 h-5" />
          </button>
        </div>
        {done && (
          <div role="status" className={`rounded-2xl border p-4 text-sm flex gap-2 ${done === 'outdated' ? 'bg-amber-50 border-amber-200 text-amber-800' : 'bg-emerald-50 border-emerald-200 text-emerald-800'}`}>
            <CircleCheck className="w-5 h-5 shrink-0" />
            {done === 'approved' ? 'تأیید شما ثبت شد و استودیو آن را می‌بیند.' : done === 'comment' ? 'نظر شما ثبت شد. می‌توانید نظر دیگری هم بنویسید.' : 'در همین فاصله دعوتنامه تغییر کرده است؛ صفحه را تازه کنید و نسخه جدید را تأیید کنید.'}
          </div>
        )}
        {view.changes.length > 0 && (
          <details className="rounded-2xl bg-slate-50 border border-slate-200 p-3 text-sm" open>
            <summary className="font-bold cursor-pointer">تغییرات از {new Date(view.changesSince).toLocaleDateString('fa-IR', { day: 'numeric', month: 'long' })} (آخرین نظر شما)</summary>
            <ul className="mt-2 space-y-1.5 max-h-48 overflow-y-auto">
              {view.changes.map((c, i) => (
                <li key={i} className="leading-relaxed">
                  <b>{c.label}</b>
                  {c.after || c.before ? <>: {c.before && <del className="text-slate-500 break-words">{c.before.slice(0, 160)}</del>} {c.before && c.after && '← '}<span className="break-words whitespace-pre-line">{c.after ? c.after.slice(0, 400) : 'پاک شد'}</span></> : ' عوض شد'}
                </li>
              ))}
            </ul>
          </details>
        )}
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <label className="flex-1 min-w-40">
            <span className="sr-only">درباره کدام بخش</span>
            <select value={part} onChange={e => setPart(e.target.value)} className={input}>
              <option value="">درباره کل دعوتنامه</option>
              {Object.entries(PARTS).map(([k, p]) => <option key={k} value={k}>درباره {p.label}</option>)}
            </select>
          </label>
          <button type="button" onClick={onPick} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 text-xs font-bold px-3 py-2.5"><MousePointerClick className="w-4 h-4" /> انتخاب روی صفحه</button>
        </div>
        <input value={name} onChange={e => setName(e.target.value)} maxLength={120} placeholder="نام شما" aria-label="نام شما" className={input} />
        <textarea value={message} onChange={e => setMessage(e.target.value)} maxLength={2000} rows={3} aria-label="متن نظر" placeholder="مثلاً: شماره غرفه را ۱۲ بنویسید" className={`${input} leading-relaxed`} />
        <AttachFiles files={files} onChange={setFiles} />
        {error && <p role="alert" className="text-xs font-bold text-rose-600">{error}</p>}
        <div className="flex flex-wrap gap-2">
          <button disabled={busy} onClick={() => send(false)} className="flex-1 rounded-xl btn-ink text-sm font-bold py-3 disabled:opacity-60">
            ارسال نظر
          </button>
          <button disabled={busy || view.approved} onClick={() => send(true)} className="no-invert flex-1 rounded-xl bg-emerald-600 text-white text-sm font-bold py-3 disabled:opacity-60">
            {view.approved ? 'این نسخه تأیید شده' : 'تأیید نهایی این نسخه'}
          </button>
        </div>
        {missing > 0 && <p className="text-[11px] text-amber-700 leading-relaxed">توجه: {missing.toLocaleString('fa-IR')} مورد هنوز تکمیل نشده و با کادر قرمز مشخص شده است. اگر بعداً کامل شود، نسخه تازه دوباره تأیید می‌خواهد.</p>}
        {view.feedback.length > 0 && (
          <div className="space-y-2 border-t border-slate-200 pt-3">
            <p className="font-bold text-sm">نظرهای قبلی و پاسخ‌ها</p>
            <Conversation side="client" feedback={view.feedback} revision={revision} onReply={async (f, m) => setView({ ...view, feedback: (await api.replyAsClient(id, token, f.id, { name, message: m })).feedback })} />
          </div>
        )}
      </div>
    </div>
  );
}
