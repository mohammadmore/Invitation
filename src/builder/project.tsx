import { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, MessageCircle, RefreshCw } from 'lucide-react';
import { api } from '../lib/api';
import { useCopy } from '../lib/browser';
import { clientUrl, previewUrl } from '../lib/paths';
import { AttachFiles, Files } from '../lib/Conversation';
import { asset } from '../lib/paths';
import { BRIEF_FIELDS, EMPTY_BRIEF, STAGES, type Activity, type Brief, type BriefKey, type Manage, type Member, type StageId } from '../shared/project';
import type { InvitationConfig } from '../shared/invitation';
import { jalaliRangeLabel } from '../shared/calendar';
import JalaliDatePicker, { jalaliLabel } from './JalaliDatePicker';
import { Modal, when } from './panels';
import { Field, ImageUpload, Section, TextArea, TextInput, Toggle } from './ui';

// ------------------------------------------------------------------ who, when, where it stands

export function ManageModal({ id, manage, activity, onChange, onClose }: { id: string; manage: Manage; activity: Activity[]; onChange: (r: { manage: Manage; activity: Activity[] }) => void; onClose: () => void }) {
  const [members, setMembers] = useState<Member[] | null>(null);
  const [note, setNote] = useState(manage.note);
  const [error, setError] = useState('');
  useEffect(() => {
    // (someone who only has the edit link doesn't see the members)
    api.team().then(t => setMembers(t.members)).catch(() => setMembers([]));
  }, []);
  const save = async (patch: Parameters<typeof api.saveManage>[1]) => {
    setError('');
    try {
      onChange(await api.saveManage(id, patch));
    } catch (e) {
      setError(`ذخیره نشد: ${(e as Error).message}`);
    }
  };
  const owner = members?.find(m => m.id === manage.ownerId);
  return (
    <Modal title="مدیریت کار" onClose={onClose}>
      {error && <p role="alert" className="text-sm text-rose-600">{error}</p>}
      <Field label="وضعیت">
        <div className="flex flex-wrap gap-1.5">
          {STAGES.map(s => (
            <button key={s.id} type="button" aria-pressed={manage.stage === s.id} onClick={() => save({ stage: s.id })} className={`rounded-full px-3 py-1.5 text-xs font-bold ${manage.stage === s.id ? 'btn-ad text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>
              {s.label}
            </button>
          ))}
        </div>
      </Field>
      <div className="grid sm:grid-cols-2 gap-3">
        {!!members?.length && (
          <Field label="مسئول" hint="پیام‌های کارفرما به موبایل مسئول پیامک می‌شود.">
            <select value={owner ? manage.ownerId : ''} onChange={e => save({ ownerId: e.target.value })} aria-label="مسئول" className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5">
              <option value="">بدون مسئول</option>
              {members.filter(m => m.active || m.id === manage.ownerId).map(m => (
                <option key={m.id} value={m.id}>{m.name}</option>
              ))}
            </select>
          </Field>
        )}
        <Field label="مهلت تحویل">
          <JalaliDatePicker value={manage.due} onChange={due => save({ due })} placeholder="بدون مهلت" />
          {manage.due && <button type="button" onClick={() => save({ due: '' })} className="mt-1.5 text-xs font-bold text-rose-600">حذف مهلت</button>}
        </Field>
      </div>
      <Field label="یادداشت داخلی" hint="فقط اعضای استودیو و دارندگان لینک ویرایش می‌بینند؛ کارفرما نمی‌بیند.">
        <TextArea rows={3} maxLength={2000} value={note} onChange={e => setNote(e.target.value)} onBlur={() => note !== manage.note && save({ note })} />
      </Field>
      <div className="space-y-3">
        <Toggle checked={manage.requireApproval} onChange={requireApproval => save({ requireApproval })} label="انتشار فقط بعد از تأیید کارفرما" />
        <Toggle checked={manage.client.guests} onChange={guests => save({ client: { guests } })} label="کارفرما فهرست مهمانان و پاسخ‌ها را ببیند" />
        <Toggle checked={manage.client.report} onChange={report => save({ client: { report } })} label="کارفرما گزارش را ببیند" />
      </div>
      <div>
        <p className="text-sm font-bold text-slate-700 mb-2">کارهای انجام‌شده</p>
        <ul className="max-h-56 overflow-y-auto space-y-1.5 text-xs">
          {activity.map((a, i) => (
            <li key={i} className="flex flex-wrap gap-x-2 text-slate-600">
              <span className="text-slate-400">{when(a.at)}</span>
              <b>{a.by || 'با لینک ویرایش'}</b>
              <span>{a.what}</span>
            </li>
          ))}
        </ul>
        {!activity.length && <p className="text-xs text-slate-400">هنوز کاری ثبت نشده است.</p>}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ links for the client

export function ClientLinks({ id, clientToken, previewToken, stage, company, onTokens, onStage }: { id: string; clientToken: string; previewToken: string; stage: StageId; company: string; onTokens: (t: { clientToken: string; previewToken: string }) => void; onStage: (s: StageId) => void }) {
  const c = useCopy();
  const [error, setError] = useState('');
  const link = clientUrl(id, clientToken);
  const preview = previewUrl(id, previewToken);
  const message = `صفحه دعوتنامه ${company || 'شما'}:\n${link}\nپیش‌نمایش، ارسال اطلاعات و ثبت نظر یا تأیید از همین صفحه انجام می‌شود.`;
  /** The link went out: the ball is in the client's court. */
  const sent = () => (stage === 'design' || stage === 'changes') && onStage('client');
  const Row = ({ url, label, hint, k }: { url: string; label: string; hint: string; k: string }) => (
    <Field label={label} hint={hint}>
      <div className="flex flex-wrap gap-2">
        <input dir="ltr" readOnly value={url} aria-label={label} className="flex-1 min-w-[200px] rounded-xl border border-slate-300 bg-slate-50 px-3 py-2.5 text-xs font-mono" onFocus={e => e.target.select()} />
        <button type="button" onClick={() => (c.copy(url, k), sent())} className="inline-flex items-center gap-1.5 rounded-xl btn-ink text-xs font-bold px-3 py-2.5">
          {c.copied(k) ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />} {c.label('کپی لینک', k)}
        </button>
        <a href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 text-xs font-bold px-3 py-2.5 hover:bg-slate-50">
          <ExternalLink className="w-4 h-4" /> باز کردن
        </a>
      </div>
    </Field>
  );
  return (
    <>
      <Row k="client" url={link} label="صفحه کارفرما" hint="وضعیت کار، ارسال لوگو و اطلاعات، نظر و تأیید، فهرست مهمانان و گزارش. کارفرما نمی‌تواند چیزی را ویرایش یا حذف کند." />
      <Row k="preview" url={preview} label="فقط پیش‌نمایش" hint="نسخه فعلی با کادر قرمز برای موارد ناقص؛ کارفرما روی هر بخش می‌زند و نظر می‌دهد." />
      <div className="flex flex-wrap items-center gap-3">
        <a href={`https://wa.me/?text=${encodeURIComponent(message)}`} onClick={sent} target="_blank" rel="noreferrer" className="no-invert inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 text-white text-xs font-bold px-3 py-2.5">
          <MessageCircle className="w-4 h-4" /> ارسال در واتس‌اپ
        </a>
        <button
          type="button"
          onClick={async () => {
            if (!confirm('هر دو لینک عوض شود؟ لینک‌هایی که قبلاً فرستاده‌اید دیگر باز نمی‌شوند.')) return;
            setError('');
            try {
              onTokens(await api.renewClientLinks(id));
            } catch (e) {
              setError((e as Error).message);
            }
          }}
          className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-500 hover:text-rose-600"
        >
          <RefreshCw className="w-4 h-4" /> تعویض لینک‌ها
        </button>
      </div>
      {error && <p role="alert" className="text-sm text-rose-600">{error}</p>}
    </>
  );
}

// ------------------------------------------------------------------ information from the client

const valueOf = (c: InvitationConfig, f: (typeof BRIEF_FIELDS)[number]) => String((c[f.path[0]] as unknown as Record<string, string>)[f.path[1]] ?? '');

/** What the client sent, with one tap to put it into the invitation. */
export function BriefSection({ id, brief, config, onApply, onChange }: { id: string; brief: Brief; config: InvitationConfig; onApply: (fn: (c: InvitationConfig) => InvitationConfig) => void; onChange: (b: Brief) => void }) {
  const [error, setError] = useState('');
  const sent = BRIEF_FIELDS.filter(f => brief.values[f.key]);
  const put = (keys: BriefKey[]) =>
    onApply(c => {
      const next = structuredClone(c);
      for (const f of BRIEF_FIELDS) if (keys.includes(f.key) && brief.values[f.key]) (next[f.path[0]] as unknown as Record<string, string>)[f.path[1]] = brief.values[f.key]!;
      if (keys.includes('startDate') || keys.includes('endDate')) next.event.dateLabel = jalaliRangeLabel(next.event.startDate, next.event.endDate);
      return next;
    });
  const blanks = sent.filter(f => !valueOf(config, f)).map(f => f.key);
  return (
    <Section title="اطلاعات ارسالی کارفرما" description={`${brief.name ? `${brief.name}، ` : ''}${when(brief.at)}`}>
      <ul className="divide-y divide-slate-200">
        {sent.map(f => {
          const v = brief.values[f.key]!;
          const same = valueOf(config, f) === v;
          return (
            <li key={f.key} className="flex items-start gap-3 py-2 text-sm">
              <span className="w-28 shrink-0 text-slate-500">{f.label}</span>
              <span className="flex-1 min-w-0 font-bold break-words whitespace-pre-line" dir="auto">
                {'image' in f ? <img src={asset(v)} alt={f.label} className="h-14 max-w-full object-contain rounded-lg bg-slate-200 p-1" /> : 'date' in f ? jalaliLabel(v) : v}
              </span>
              {same ? (
                <span className="text-xs font-bold text-emerald-700 whitespace-nowrap">وارد شده</span>
              ) : (
                <button type="button" onClick={() => put([f.key])} className="text-xs font-bold text-(color:--ad-ink) whitespace-nowrap hover:underline">{valueOf(config, f) ? 'جایگزین کن' : 'وارد کن'}</button>
              )}
            </li>
          );
        })}
      </ul>
      {brief.note && <p className="rounded-2xl bg-slate-50 p-3 text-sm whitespace-pre-line leading-relaxed">{brief.note}</p>}
      <Files files={brief.files} />
      <div className="flex flex-wrap gap-2">
        {blanks.length > 0 && (
          <button type="button" onClick={() => put(blanks)} className="rounded-xl btn-ad text-white text-xs font-bold px-3 py-2.5">
            وارد کردن همه در قسمت‌های خالی ({blanks.length.toLocaleString('fa-IR')})
          </button>
        )}
        <button
          type="button"
          onClick={async () => {
            setError('');
            try {
              onChange((await api.briefSeen(id, !brief.seen)).brief);
            } catch (e) {
              setError((e as Error).message);
            }
          }}
          className="rounded-xl border border-slate-300 text-xs font-bold px-3 py-2.5"
        >
          {brief.seen ? 'علامت‌گذاری به‌عنوان بررسی‌نشده' : 'بررسی شد'}
        </button>
      </div>
      {error && <p role="alert" className="text-sm text-rose-600">{error}</p>}
    </Section>
  );
}

/** The form on the client's page. */
export function BriefForm({ brief, onSend }: { brief: Brief; onSend: (b: Omit<Brief, 'at' | 'seen'>) => Promise<void> }) {
  const [form, setForm] = useState(() => ({ ...structuredClone(brief.at ? brief : EMPTY_BRIEF) }));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (key: BriefKey, v: string) => setForm(f => ({ ...f, values: { ...f.values, [key]: v } }));
  return (
    <form
      className="space-y-4"
      onSubmit={async e => {
        e.preventDefault();
        setBusy(true);
        setMsg(null);
        try {
          await onSend({ name: form.name, values: form.values, note: form.note, files: form.files });
          setMsg({ ok: true, text: 'اطلاعات برای استودیو ارسال شد. اگر چیزی عوض شد، همین‌جا اصلاح و دوباره ارسال کنید.' });
        } catch (err) {
          setMsg({ ok: false, text: (err as Error).message });
        } finally {
          setBusy(false);
        }
      }}
    >
      <p className="text-xs text-slate-500 leading-relaxed">هر چه آماده دارید وارد کنید؛ هیچ موردی اجباری نیست و بعداً می‌توانید کاملش کنید.</p>
      <Field label="نام شما">
        <TextInput value={form.name} maxLength={120} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} aria-label="نام شما" />
      </Field>
      <div className="grid sm:grid-cols-2 gap-4">
        {BRIEF_FIELDS.map(f => {
          const v = form.values[f.key] ?? '';
          if ('image' in f) return <ImageUpload key={f.key} label={f.label} value={v} onChange={x => set(f.key, x)} maxImageDim={1200} trim dark={f.key === 'logo'} />;
          return (
            <div key={f.key} className={'long' in f ? 'sm:col-span-2' : ''}>
              <Field label={f.label}>
                {'date' in f ? (
                  <JalaliDatePicker value={v} min={f.key === 'endDate' ? form.values.startDate : undefined} onChange={x => set(f.key, x)} />
                ) : 'long' in f ? (
                  <TextArea rows={5} maxLength={f.max} value={v} onChange={e => set(f.key, e.target.value)} aria-label={f.label} />
                ) : (
                  <TextInput ltr={'ltr' in f} maxLength={f.max} value={v} onChange={e => set(f.key, e.target.value)} aria-label={f.label} />
                )}
              </Field>
            </div>
          );
        })}
      </div>
      <Field label="توضیحات دیگر" hint="رنگ‌های سازمانی، نمونه‌ای که پسندیده‌اید، نکته‌ای که باید رعایت شود…">
        <TextArea rows={3} maxLength={3000} value={form.note} onChange={e => setForm(f => ({ ...f, note: e.target.value }))} aria-label="توضیحات دیگر" />
      </Field>
      <Field label="فایل‌ها" hint="لوگوی اصلی (AI، EPS، PDF)، کاتالوگ، عکس محصول. هر فایل حداکثر ۲۵ مگابایت.">
        <AttachFiles files={form.files} max={20} onChange={files => setForm(f => ({ ...f, files }))} />
      </Field>
      {msg && <p role="status" className={`text-sm font-bold ${msg.ok ? 'text-emerald-700' : 'text-rose-600'}`}>{msg.text}</p>}
      <button disabled={busy} className="rounded-2xl btn-ad text-white font-black px-6 py-3 disabled:opacity-60">{brief.at ? 'ارسال دوباره اطلاعات' : 'ارسال اطلاعات'}</button>
    </form>
  );
}
