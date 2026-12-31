import { useCallback, useEffect, useMemo, useState } from 'react';
import { Copy, Download, MessageCircle, Pencil, Send, Trash2, TriangleAlert, UserPlus } from 'lucide-react';
import { api, type AddedGuests, type GuestsView } from '../lib/api';
import { useCopy } from '../lib/browser';
import { guestUrl, route } from '../lib/paths';
import { readSheet } from '../lib/sheet';
import { DEFAULT_OUTREACH, guestsFromRows, guestState, MESSAGE_LABEL, MESSAGE_VARS, parseRows, type GuestView, type MessageKind, type Outreach } from '../shared/guests';
import { formatMobile, renderTemplate, smsParts } from '../shared/notify';
import { isShown, type InvitationConfig } from '../shared/invitation';
import { searchKey } from '../shared/text';
import { LiveConflict, LiveStatus, LoadFailed, useLiveSettings } from './liveSettings';
import { downloadFile, Modal, toCsv, when } from './panels';
import { Field, Section, TextArea, TextInput, Toggle } from './ui';

const fa = (n: number) => n.toLocaleString('fa-IR');

// ------------------------------------------------------------------ adding people

/** Paste a list or choose a spreadsheet; shows what was understood before anything is added. */
export function GuestImport({ onAdd }: { onAdd: (rows: string[][]) => Promise<AddedGuests> }) {
  const [text, setText] = useState('');
  const [sheet, setSheet] = useState<{ name: string; rows: string[][] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const rows = useMemo(() => sheet?.rows ?? parseRows(text), [sheet, text]);
  const people = useMemo(() => guestsFromRows(rows), [rows]);

  async function add() {
    setBusy(true);
    setMsg(null);
    try {
      const r = await onAdd(rows);
      setMsg({ ok: true, text: [`${fa(r.added)} مهمان اضافه شد`, r.skipped && `${fa(r.skipped)} نفر از قبل در فهرست بودند`, r.full && `${fa(r.full)} نفر به‌خاطر پر شدن فهرست اضافه نشدند`].filter(Boolean).join('؛ ') + '.' });
      setText('');
      setSheet(null);
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-3">
      {sheet ? (
        <p className="text-sm">
          فایل <b dir="auto">{sheet.name}</b>{' '}
          <button type="button" onClick={() => setSheet(null)} className="text-xs font-bold text-rose-600">حذف</button>
        </p>
      ) : (
        <TextArea rows={5} value={text} onChange={e => setText(e.target.value)} aria-label="فهرست مهمانان" placeholder={'هر مهمان در یک خط؛ نام، موبایل، شرکت:\nجناب آقای احمدی، 09121234567، شرکت نمونه\nسرکار خانم رضایی، 09351234567'} />
      )}
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center rounded-xl border border-slate-300 bg-white text-xs font-bold px-3 py-2.5 cursor-pointer focus-within:ring-2">
          انتخاب فایل اکسل یا CSV
          <input
            type="file"
            accept=".xlsx,.csv,.tsv,.txt"
            className="sr-only"
            onChange={async e => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              setMsg(null);
              try {
                setSheet({ name: file.name, rows: await readSheet(file) });
              } catch (err) {
                setMsg({ ok: false, text: (err as Error).message });
              }
            }}
          />
        </label>
        <button type="button" disabled={busy || !people.length} onClick={add} className="inline-flex items-center gap-1.5 rounded-xl btn-ad text-white text-xs font-bold px-4 py-2.5 disabled:opacity-50">
          <UserPlus className="w-4 h-4" /> افزودن {people.length > 0 && `${fa(people.length)} نفر`}
        </button>
      </div>
      {people.length > 0 && (
        <p className="text-xs text-slate-500 leading-relaxed">
          نمونه: {people.slice(0, 3).map(p => [p.name, p.phone, p.org].filter(Boolean).join(' / ')).join(' — ')}
          {people.some(p => !p.phone) && ` (${fa(people.filter(p => !p.phone).length)} نفر بدون شماره)`}
        </p>
      )}
      {msg && <p role="status" className={`text-sm font-bold ${msg.ok ? 'text-emerald-700' : 'text-rose-600'}`}>{msg.text}</p>}
    </div>
  );
}

// ------------------------------------------------------------------ the list

const FILTERS = [
  ['all', 'همه'],
  ['new', 'ارسال نشده'],
  ['silent', 'بی‌پاسخ'],
  ['yes', 'می‌آیند'],
  ['no', 'نمی‌آیند'],
  ['visited', 'آمدند'],
  ['failed', 'ارسال ناموفق'],
] as const;
type Filter = (typeof FILTERS)[number][0];
const matches = (g: GuestView, f: Filter) => {
  if (f === 'all') return true;
  if (f === 'silent') return !g.answer && (!!g.opens || (!!g.sent.invite && g.sent.invite.status !== 'failed'));
  if (f === 'yes') return g.answer === 'yes' || g.answer === 'visited';
  if (f === 'failed') return Object.values(g.sent).some(s => s.status === 'failed');
  return guestState(g).id === f;
};

export function GuestTable({ guests, selected, onSelect, actions, onRemove }: { guests: GuestView[]; selected?: Set<string>; onSelect?: (s: Set<string>) => void; actions?: (g: GuestView) => React.ReactNode; onRemove?: (g: GuestView) => void }) {
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const q = searchKey(query);
  const shown = guests.filter(g => matches(g, filter) && (!q || [g.name, g.org, g.phone].some(v => searchKey(v).includes(q))));
  const allOn = shown.length > 0 && !!selected && shown.every(g => selected.has(g.id));
  if (!guests.length) return <p className="text-sm text-slate-400">هنوز مهمانی اضافه نشده است.</p>;
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5">
        {FILTERS.map(([f, label]) => {
          const n = guests.filter(g => matches(g, f)).length;
          if (!n && f !== 'all' && f !== filter) return null;
          return (
            <button key={f} type="button" aria-pressed={filter === f} onClick={() => setFilter(f)} className={`rounded-full px-3 py-1 text-xs font-bold ${filter === f ? 'btn-ad text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'}`}>
              {label} ({fa(n)})
            </button>
          );
        })}
      </div>
      {guests.length > 8 && <input type="search" value={query} onChange={e => setQuery(e.target.value)} placeholder="جست‌وجو در نام، شرکت یا شماره…" className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-(color:--ad-ink)" />}
      <div className="overflow-auto max-h-[30rem] rounded-2xl border border-slate-200">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-xs text-slate-500">
            <tr>
              {selected && (
                <th className="p-2 w-8">
                  <input
                    type="checkbox"
                    checked={allOn}
                    aria-label="انتخاب همه موارد نمایش‌داده‌شده"
                    onChange={() => {
                      const next = new Set(selected);
                      shown.forEach(g => (allOn ? next.delete(g.id) : next.add(g.id)));
                      onSelect?.(next);
                    }}
                  />
                </th>
              )}
              <th className="p-2 text-right">نام</th>
              <th className="p-2 text-right">موبایل</th>
              <th className="p-2 text-right">وضعیت</th>
              {(actions || onRemove) && <th className="p-2" />}
            </tr>
          </thead>
          <tbody>
            {shown.map(g => {
              const st = guestState(g);
              return (
                <tr key={g.id} className="border-t border-slate-100">
                  {selected && (
                    <td className="p-2">
                      <input
                        type="checkbox"
                        checked={selected.has(g.id)}
                        aria-label={`انتخاب ${g.name}`}
                        onChange={() => {
                          const next = new Set(selected);
                          if (!next.delete(g.id)) next.add(g.id);
                          onSelect?.(next);
                        }}
                      />
                    </td>
                  )}
                  <td className="p-2">
                    <p className="font-bold">{g.name}</p>
                    {g.org && <p className="text-xs text-slate-500">{g.org}</p>}
                  </td>
                  <td className="p-2 text-xs" dir="ltr">{g.phone || '—'}</td>
                  <td className="p-2 text-xs space-y-1">
                    <span className={`inline-block rounded-full px-2 py-0.5 font-bold whitespace-nowrap ${st.cls}`}>{st.label}</span>
                    {Object.entries(g.sent).map(([k, s]) => (
                      <p key={k} className={s.status === 'failed' ? 'text-rose-600' : 'text-slate-500'} title={s.detail}>
                        {MESSAGE_LABEL[k as MessageKind]}: {{ pending: 'در صف ارسال', sent: 'ارسال شد', failed: `ناموفق${s.detail ? ` (${s.detail.slice(0, 60)})` : ''}`, manual: 'دستی' }[s.status]}، {when(s.at)}
                      </p>
                    ))}
                    {g.opens > 0 && <p className="text-slate-500">{fa(g.opens)} بار باز کرده</p>}
                  </td>
                  {(actions || onRemove) && (
                    <td className="p-2 whitespace-nowrap text-left">
                      {actions?.(g)}
                      {onRemove && !Object.keys(g.sent).length && (
                        <button type="button" onClick={() => onRemove(g)} className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50" aria-label={`حذف ${g.name}`}>
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        {!shown.length && <p className="p-4 text-sm text-slate-400">موردی پیدا نشد.</p>}
      </div>
    </div>
  );
}

export const guestCsv = (guests: GuestView[], link?: (g: GuestView) => string) =>
  toCsv([['نام', 'موبایل', 'شرکت', 'وضعیت', 'دفعات بازدید', ...(link ? ['لینک شخصی'] : [])], ...guests.map(g => [g.name, g.phone, g.org, guestState(g).label, g.opens, ...(link ? [link(g)] : [])])]);

export function GuestList({ recordId, config, publishedSlug }: { recordId: string; config: InvitationConfig; publishedSlug: string }) {
  const [data, setData] = useState<GuestsView | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [composing, setComposing] = useState(false);
  const [editing, setEditing] = useState<GuestView | null>(null);
  const [note, setNote] = useState('');
  const c = useCopy();
  const load = useCallback(() => {
    api
      .guests(recordId)
      .then(d => (setData(d), setError('')))
      .catch(e => setError((e as Error).message));
  }, [recordId]);
  useEffect(load, [load]);
  // While messages are going out, follow their state.
  const pending = !!data?.guests.some(g => Object.values(g.sent).some(s => s.status === 'pending'));
  useEffect(() => {
    if (!pending) return;
    const t = window.setInterval(load, 4000);
    return () => window.clearInterval(t);
  }, [pending, load]);

  if (!data) return error ? <LoadFailed message={`فهرست بارگذاری نشد: ${error}`} onRetry={load} /> : null;
  const slug = publishedSlug || config.slug;
  const linkOf = (g: GuestView) => guestUrl(slug, g, data.baseUrl);
  const chosen = data.guests.filter(g => selected.has(g.id));
  const run = async (fn: () => Promise<Partial<GuestsView>>) => {
    setError('');
    try {
      const r = await fn();
      setData(d => d && { ...d, ...r });
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const vars = (g: GuestView) => ({ guest: g.name, link: linkOf(g), company: config.company.name, event: config.event.title, when: config.event.dateLabel, location: isShown(config, 'location') ? config.event.location : '', booth: isShown(config, 'booth') ? config.event.booth : '' });

  return (
    <>
      <Section title="افزودن مهمان" description="برای هر نفر یک لینک شخصی ساخته می‌شود؛ می‌بینید چه کسی دعوتنامه را باز کرده و چه پاسخی داده است.">
        <GuestImport
          onAdd={async rows => {
            const r = await api.addGuests(recordId, rows, '');
            setData(d => d && { ...d, guests: r.guests });
            return r;
          }}
        />
      </Section>
      <Section title={`فهرست مهمانان (${fa(data.guests.length)})`}>
        {error && <p role="alert" className="text-sm text-rose-600">{error}</p>}
        {note && <p role="status" className="text-sm font-bold text-emerald-700">{note}</p>}
        {!publishedSlug && data.guests.length > 0 && (
          <p className="text-xs text-amber-700 flex gap-1.5">
            <TriangleAlert className="w-4 h-4 shrink-0" /> لینک‌ها بعد از انتشار دعوتنامه کار می‌کنند؛ تا آن زمان ارسال بسته است.
          </p>
        )}
        {data.guests.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" disabled={!chosen.length || !publishedSlug} onClick={() => (setNote(''), setComposing(true))} className="inline-flex items-center gap-1.5 rounded-xl btn-ad text-white text-xs font-bold px-4 py-2.5 disabled:opacity-50">
              <Send className="w-4 h-4" /> ارسال پیامک {chosen.length > 0 && `به ${fa(chosen.length)} نفر`}
            </button>
            <button type="button" disabled={!slug} onClick={() => c.copy((chosen.length ? chosen : data.guests).map(g => `${g.name}: ${linkOf(g)}`).join('\n'), 'all')} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 text-xs font-bold px-3 py-2.5 disabled:opacity-50">
              <Copy className="w-4 h-4" /> {c.label('کپی لینک‌ها', 'all')}
            </button>
            <button type="button" onClick={() => downloadFile(`guests-${slug || 'list'}.csv`, guestCsv(chosen.length ? chosen : data.guests, linkOf))} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 text-xs font-bold px-3 py-2.5">
              <Download className="w-4 h-4" /> دانلود اکسل (CSV)
            </button>
            {chosen.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (!confirm(`${fa(chosen.length)} مهمان از فهرست حذف شود؟ لینک شخصی آن‌ها دیگر نامشان را نشان نمی‌دهد؛ پاسخ‌های ثبت‌شده می‌مانند.`)) return;
                  run(() => api.removeGuests(recordId, chosen.map(g => g.id))).then(() => setSelected(new Set()));
                }}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-rose-600 px-2 py-2.5"
              >
                <Trash2 className="w-4 h-4" /> حذف
              </button>
            )}
          </div>
        )}
        <GuestTable
          guests={data.guests}
          selected={selected}
          onSelect={setSelected}
          actions={g => {
            const to = formatMobile(g.phone, 'intl');
            return (
              <>
                {to && publishedSlug && (
                  <a
                    href={`https://wa.me/${to}?text=${encodeURIComponent(renderTemplate(DEFAULT_OUTREACH.inviteText, vars(g)))}`}
                    target="_blank"
                    rel="noreferrer"
                    onClick={() => run(() => api.sendToGuests(recordId, { ids: [g.id], kind: 'invite', manual: true }))}
                    className="inline-block p-1.5 rounded-lg text-emerald-700 hover:bg-emerald-50"
                    title="ارسال در واتس‌اپ"
                  >
                    <MessageCircle className="w-4 h-4" />
                  </a>
                )}
                <button type="button" disabled={!slug} onClick={() => c.copy(linkOf(g), g.id)} className="p-1.5 rounded-lg hover:bg-slate-100 disabled:opacity-40" title={c.label('کپی لینک شخصی', g.id)}>
                  <Copy className={`w-4 h-4 ${c.copied(g.id) ? 'text-emerald-600' : ''}`} />
                </button>
                <button type="button" onClick={() => setEditing(g)} className="p-1.5 rounded-lg hover:bg-slate-100" title="ویرایش">
                  <Pencil className="w-4 h-4" />
                </button>
              </>
            );
          }}
        />
      </Section>
      {composing && (
        <Composer
          recordId={recordId}
          guests={chosen}
          data={data}
          vars={vars}
          onClose={() => setComposing(false)}
          onSent={r => {
            setData(r);
            setComposing(false);
            setSelected(new Set());
            setNote(`${fa(r.queued)} پیامک در صف ارسال قرار گرفت${r.noPhone ? `؛ ${fa(r.noPhone)} نفر شماره موبایل معتبر ندارند` : ''}.`);
          }}
        />
      )}
      {editing && (
        <EditGuest
          guest={editing}
          onClose={() => setEditing(null)}
          onSave={async g => {
            const r = await api.saveGuest(recordId, editing.id, g);
            setData(d => d && { ...d, ...r });
            setEditing(null);
          }}
        />
      )}
    </>
  );
}

function EditGuest({ guest, onClose, onSave }: { guest: GuestView; onClose: () => void; onSave: (g: { name: string; phone: string; org: string }) => Promise<void> }) {
  const [g, setG] = useState({ name: guest.name, phone: guest.phone, org: guest.org });
  const [error, setError] = useState('');
  return (
    <Modal title="ویرایش مهمان" onClose={onClose}>
      <form className="space-y-3" onSubmit={e => (e.preventDefault(), onSave(g).catch(err => setError((err as Error).message)))}>
        <Field label="نام"><TextInput value={g.name} maxLength={120} onChange={e => setG({ ...g, name: e.target.value })} aria-label="نام" /></Field>
        <Field label="موبایل"><TextInput ltr inputMode="tel" value={g.phone} maxLength={40} onChange={e => setG({ ...g, phone: e.target.value })} aria-label="موبایل" /></Field>
        <Field label="شرکت"><TextInput value={g.org} maxLength={120} onChange={e => setG({ ...g, org: e.target.value })} aria-label="شرکت" /></Field>
        {error && <p role="alert" className="text-sm text-rose-600">{error}</p>}
        <button className="rounded-xl btn-ad text-white font-bold px-5 py-2.5 text-sm">ذخیره</button>
      </form>
    </Modal>
  );
}

const FOLLOW_UP = '{guest} گرامی\nمنتظر پاسخ شما برای بازدید از غرفه {company} در {event} هستیم.\nاعلام حضور یا انصراف:\n{link}';

/** Text, recipients and cost before anything is sent. */
function Composer({ recordId, guests, data, vars, onClose, onSent }: { recordId: string; guests: GuestView[]; data: GuestsView; vars: (g: GuestView) => Record<string, string>; onClose: () => void; onSent: (r: GuestsView & { queued: number; noPhone: number }) => void }) {
  const invitedBefore = guests.every(g => g.sent.invite && g.sent.invite.status !== 'failed');
  const [kind, setKind] = useState<'invite' | 'reminder'>(invitedBefore ? 'reminder' : 'invite');
  const [saved, setSaved] = useState<{ value: Outreach; rev: number } | null>(null);
  const [texts, setTexts] = useState({ invite: DEFAULT_OUTREACH.inviteText, reminder: FOLLOW_UP });
  const [again, setAgain] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    api.outreach(recordId).then(o => {
      setSaved(o);
      setTexts(t => ({ ...t, invite: o.value.inviteText }));
    }).catch(() => {});
  }, [recordId]);
  const already = guests.filter(g => g.sent[kind] && g.sent[kind].status !== 'failed');
  const going = guests.filter(g => formatMobile(g.phone, 'local') && (again || !already.includes(g)) && g.sent[kind]?.status !== 'pending');
  const sample = going[0] ? renderTemplate(texts[kind], vars(going[0])) : '';

  async function send() {
    setBusy(true);
    setError('');
    try {
      const r = await api.sendToGuests(recordId, { ids: guests.map(g => g.id), kind, text: texts[kind], again });
      // The edited invitation text is there again next time.
      if (kind === 'invite' && saved && texts.invite !== saved.value.inviteText) await api.saveOutreach(recordId, { ...saved.value, inviteText: texts.invite }, saved.rev).catch(() => {});
      onSent(r);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Modal title="ارسال پیامک" onClose={onClose}>
      {!data.smsReady ? (
        <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3">
          پنل پیامک تنظیم نشده است. مدیر آن را در <a href={route('settings')} target="_blank" rel="noreferrer" className="font-bold underline">تنظیمات سامانه</a> وارد می‌کند؛ تا آن زمان از دکمه واتس‌اپ کنار نام هر مهمان استفاده کنید.
        </p>
      ) : (
        <>
          <div className="flex gap-2">
            {(['invite', 'reminder'] as const).map(k => (
              <button key={k} type="button" aria-pressed={kind === k} onClick={() => setKind(k)} className={`rounded-xl px-4 py-2 text-sm font-bold ${kind === k ? 'btn-ad text-white' : 'bg-slate-100 text-slate-600'}`}>
                {k === 'invite' ? 'دعوت' : 'پیگیری بی‌پاسخ‌ها'}
              </button>
            ))}
          </div>
          <Field label="متن پیامک">
            <TextArea rows={6} maxLength={600} value={texts[kind]} onChange={e => setTexts(t => ({ ...t, [kind]: e.target.value }))} aria-label="متن پیامک" />
            <Vars onPick={v => setTexts(t => ({ ...t, [kind]: `${t[kind]}${v}` }))} />
          </Field>
          {sample && (
            <div className="rounded-2xl bg-slate-50 p-3">
              <p className="text-[11px] font-bold text-slate-500 mb-1">نمونه برای {going[0].name}:</p>
              <p className="text-sm whitespace-pre-line leading-relaxed break-words">{sample}</p>
            </div>
          )}
          {already.length > 0 && <Toggle checked={again} onChange={setAgain} label={`به ${fa(already.length)} نفری که قبلاً این پیام را گرفته‌اند دوباره ارسال شود`} />}
          <p className="text-xs text-slate-600 leading-relaxed">
            {fa(going.length)} گیرنده، هر پیام حدود {fa(smsParts(sample))} پیامک. ظرفیت باقی‌مانده امروز: {fa(data.leftToday)} پیام.
          </p>
          {going.length > data.leftToday && <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3">تعداد گیرندگان از سقف روزانه بیشتر است؛ پیام‌های اضافه ناموفق می‌شوند. سقف را در تنظیمات سامانه بالا ببرید یا در چند روز بفرستید.</p>}
          {error && <p role="alert" className="text-sm text-rose-600">{error}</p>}
          <button type="button" disabled={busy || !going.length} onClick={send} className="w-full rounded-2xl btn-ad text-white font-black py-3 disabled:opacity-50">
            ارسال به {fa(going.length)} نفر
          </button>
        </>
      )}
    </Modal>
  );
}

const Vars = ({ onPick }: { onPick: (v: string) => void }) => (
  <div className="flex flex-wrap gap-1 mt-1.5">
    {MESSAGE_VARS.map(([ph, label]) => (
      <button key={ph} type="button" onClick={() => onPick(ph)} className="rounded-full bg-slate-100 hover:bg-slate-200 px-2 py-0.5 text-[11px]">
        <span dir="ltr">{ph}</span> {label}
      </button>
    ))}
  </div>
);

// ------------------------------------------------------------------ messages that go out on their own

export function AutoMessages({ recordId, rsvpEnabled }: { recordId: string; rsvpEnabled: boolean }) {
  const live = useLiveSettings<Outreach>({ load: () => api.outreach(recordId), save: (v, rev, force) => api.saveOutreach(recordId, v, rev, force) });
  const [ready, setReady] = useState(true);
  useEffect(() => {
    api.guests(recordId).then(g => setReady(g.smsReady && !!g.baseUrl)).catch(() => {});
  }, [recordId]);
  const o = live.value;
  if (!o) return live.loadError ? <LoadFailed message={live.loadError} onRetry={live.reload} /> : null;
  const Part = ({ k, title, hint }: { k: 'reminder' | 'thanks'; title: string; hint: string }) => {
    const v = o[k];
    const set = (patch: Partial<Outreach['reminder']>) => live.update(x => ({ ...x, [k]: { ...x[k], ...patch } }));
    return (
      <div className="space-y-3">
        <Toggle checked={v.enabled} onChange={enabled => set({ enabled })} label={title} />
        <p className="text-xs text-slate-500 leading-relaxed">{hint}</p>
        {v.enabled && (
          <>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {k === 'reminder' && (
                <select value={o.reminder.daysBefore} onChange={e => set({ daysBefore: Number(e.target.value) })} aria-label="چند روز قبل" className="rounded-xl border border-slate-300 bg-white px-3 py-2">
                  {[0, 1, 2, 3, 5, 7].map(n => <option key={n} value={n}>{n ? `${fa(n)} روز قبل` : 'همان روز'}</option>)}
                </select>
              )}
              ساعت
              <select value={v.hour} onChange={e => set({ hour: Number(e.target.value) })} aria-label="ساعت ارسال" className="rounded-xl border border-slate-300 bg-white px-3 py-2">
                {Array.from({ length: 14 }, (_, i) => i + 8).map(h => <option key={h} value={h}>{fa(h)}</option>)}
              </select>
            </div>
            <TextArea rows={5} maxLength={600} value={v.text} onChange={e => set({ text: e.target.value })} aria-label={`متن ${title}`} />
            <Vars onPick={p => set({ text: `${v.text}${p}` })} />
          </>
        )}
      </div>
    );
  };
  return (
    <Section title="پیامک‌های خودکار مهمانان" description="برای مهمانانی که اعلام حضور کرده و شماره موبایل داده‌اند؛ به هر شماره فقط یک بار، بین ساعت ۸ تا ۲۲.">
      <LiveStatus live={live} />
      <LiveConflict live={live} />
      {!ready && <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3">پنل پیامک یا آدرس سایت (PUBLIC_URL) هنوز تنظیم نشده است؛ تا آن زمان چیزی ارسال نمی‌شود.</p>}
      {!rsvpEnabled && <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-xl p-3">فرم اعلام حضور خاموش است؛ بدون آن گیرنده‌ای وجود ندارد.</p>}
      {Part({ k: 'reminder', title: 'یادآوری قبل از روز حضور', hint: 'اگر مهمان روز مشخصی انتخاب نکرده باشد، نسبت به روز شروع نمایشگاه. با لینک داخل پیام می‌تواند روز را عوض کند یا انصراف دهد.' })}
      {Part({ k: 'thanks', title: 'تشکر بعد از رویداد', hint: 'روز بعد از پایان نمایشگاه. اگر ثبت حضور در غرفه روشن باشد فقط به کسانی که آمده‌اند. لینک، کاتالوگ و نظرسنجی را باز می‌کند (مرحله «فرم حضور و پایان»).' })}
    </Section>
  );
}
