import { Fragment, useEffect, useMemo, useState } from 'react';
import { ExternalLink, Pencil, Plus, Trash2, Sparkles, KeyRound, CalendarClock, Inbox, UserRound, LogOut, CopyPlus, Settings, Search, Eye, Users, MessageSquare, CircleCheck, ArchiveRestore, TriangleAlert } from 'lucide-react';
import { DuplicateModal } from '../builder/panels';
import type { CopyMode } from '../shared/invitation';
import { api, editUrl, forgetMyInvitation, getMyInvitations, hasLogin, saveMyInvitation, setEditAuth, signOut, type MyInvitation, type RecordStatus, type RecordSummary, type TrashItem, type Who } from '../lib/api';
import LoginForm from '../lib/LoginForm';
import { stageOf, STAGES, type Member, type StudioTemplate } from '../shared/project';
import { LayoutThumb } from '../builder/templates';
import { route } from '../lib/paths';
import { hideSplash } from '../lib/splash';
import { ColorModeToggle, scopeClass, useAdminTheme } from '../lib/adminTheme';
import { searchKey } from '../shared/text';

type Filter = 'all' | 'mine' | 'feedback' | 'late' | 'draft' | 'published' | 'changed' | 'ended';
type Sort = 'updated' | 'due' | 'event';
const SORTS: [Sort, string][] = [
  ['updated', 'آخرین تغییر'],
  ['due', 'نزدیک‌ترین مهلت'],
  ['event', 'نمایشگاه'],
];
const STAGE_CLS: Record<string, string> = { brief: 'bg-slate-500/30 text-slate-300', design: 'bg-sky-500/20 text-sky-300', client: 'bg-violet-500/20 text-violet-300', changes: 'bg-amber-500/20 text-amber-300', approved: 'bg-emerald-500/20 text-emerald-300', done: 'bg-slate-500/30 text-slate-300' };
const today = () => new Date().toLocaleDateString('en-CA');
const isLate = (i: RecordSummary) => !!i.due && i.due <= today() && i.stage !== 'done' && !i.ended;
const passes = (i: RecordSummary, f: Filter, me: string) => {
  switch (f) {
    case 'mine':
      return i.ownerId === me;
    case 'feedback':
      return i.openFeedback > 0 || i.newBrief;
    case 'late':
      return isLate(i);
    case 'draft':
      return i.status === 'draft';
    case 'published':
      return i.status !== 'draft' && !i.ended;
    case 'changed':
      return i.status === 'changed';
    case 'ended':
      return i.ended;
    default:
      return true;
  }
};
const FILTERS: [Filter, string][] = [
  ['all', 'همه'],
  ['mine', 'کارهای من'],
  ['feedback', 'پیام جدید کارفرما'],
  ['late', 'مهلت امروز یا گذشته'],
  ['draft', 'پیش‌نویس'],
  ['published', 'منتشرشده'],
  ['changed', 'تغییرات منتشرنشده'],
  ['ended', 'تمام‌شده'],
];

const STATUS: Record<RecordStatus, { label: string; cls: string }> = {
  draft: { label: 'پیش‌نویس', cls: 'bg-slate-500/20 text-slate-300' },
  published: { label: 'منتشر شده', cls: 'bg-emerald-500/20 text-emerald-300' },
  changed: { label: 'تغییرات منتشرنشده', cls: 'bg-amber-500/20 text-amber-300' },
};

function StatusBadge({ status }: { status?: RecordStatus }) {
  if (!status) return null;
  return <span className={`text-[10px] font-bold rounded-full px-2 py-0.5 ${STATUS[status].cls}`}>{STATUS[status].label}</span>;
}

export default function HomePage() {
  const [mine, setMine] = useState<MyInvitation[]>(getMyInvitations);
  const [statuses, setStatuses] = useState<Record<string, RecordStatus>>({});
  const [adminRequired, setAdminRequired] = useState(false);
  const [who, setWho] = useState<Who | null>(null);
  const isAdmin = !!who?.admin;
  const [members, setMembers] = useState<Member[]>([]);
  const [templates, setTemplates] = useState<StudioTemplate[]>([]);
  const [stage, setStage] = useState('');
  const [sort, setSort] = useState<Sort>('updated');
  const [all, setAll] = useState<RecordSummary[]>([]);
  const [issued, setIssued] = useState<{ name: string; url: string } | null>(null);
  // Markup is written dark; light mode inverts it
  const { style: palette, mode } = useAdminTheme(null, 'dark');
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [loadError, setLoadError] = useState('');
  const [listLoading, setListLoading] = useState(false);
  /** Invitations of this browser whose edit link was replaced by the admin */
  const [revoked, setRevoked] = useState<Set<string>>(new Set());
  const [copyFrom, setCopyFrom] = useState<{ id: string; token?: string } | null>(null);

  useEffect(() => {
    hideSplash();
    document.title = 'سازنده دعوتنامه نمایشگاه';
    api.meta().then(m => setAdminRequired(m.adminRequired)).catch(() => {});
    (async () => {
      if (hasLogin()) await loadAdmin(); // (first: an outdated password is dropped before it is sent again below)
      // Current status of this browser's invitations
      for (const item of getMyInvitations()) {
        setEditAuth({ id: item.id, token: item.editToken });
        api
          .getRecord(item.id)
          .then(r => setStatuses(s => ({ ...s, [item.id]: r.status })))
          .catch(e => {
            if (e.status === 401) setRevoked(s => new Set(s).add(item.id));
            if (e.status !== 404) return;
            forgetMyInvitation(item.id);
            setMine(getMyInvitations());
          });
      }
      setEditAuth(null);
    })();
  }, []);

  async function loadAdmin() {
    setLoadError('');
    setListLoading(true);
    try {
      const r = await api.auth();
      if (!r.staff) return signOut();
      setWho(r);
      setAll(await api.list());
      api.team().then(t => setMembers(t.members)).catch(() => {});
      api.templates().then(setTemplates).catch(() => {});
    } catch (e) {
      // An error must not look like "there are no invitations".
      setWho(w => w ?? { ok: true, admin: false, staff: true, name: '', memberId: '' });
      setLoadError((e as Error).message);
    } finally {
      setListLoading(false);
    }
  }

  // Messages from clients show up while the page is open.
  const signedIn = !!who;
  useEffect(() => {
    if (!signedIn) return;
    const refresh = () => {
      if (!document.hidden) api.list().then(setAll).catch(() => {});
    };
    const t = window.setInterval(refresh, 60_000);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearInterval(t);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [signedIn]);
  const news = all.filter(i => passes(i, 'feedback', ''));
  useEffect(() => {
    document.title = `${news.length ? `(${news.length.toLocaleString('fa-IR')}) ` : ''}سازنده دعوتنامه نمایشگاه`;
  }, [news.length]);

  async function remove(id: string, label: string, token?: string) {
    if (!confirm(`دعوتنامه «${label}» حذف شود؟\n\nلینک آن بلافاصله از دسترس مهمانان خارج می‌شود. مدیر تا ۳۰ روز می‌تواند آن را با همه پاسخ‌ها و آمار از بخش «حذف‌شده‌ها» برگرداند.`)) return;
    try {
      setEditAuth(token ? { id, token } : null);
      await api.remove(id);
    } catch (e) {
      if ((e as { status?: number }).status !== 404) return alert((e as Error).message);
    } finally {
      setEditAuth(null);
    }
    forgetMyInvitation(id);
    setMine(getMyInvitations());
    setAll(a => a.filter(i => i.id !== id));
    setTrashKey(k => k + 1);
  }

  async function resetToken(item: RecordSummary) {
    if (!confirm(`برای «${item.company || item.id}» لینک ویرایش جدید صادر شود؟ لینک قبلی دیگر کار نمی‌کند.`)) return;
    try {
      const { editToken } = await api.resetToken(item.id);
      setIssued({ name: item.company || item.id, url: editUrl(item.id, editToken) });
      if (mine.some(m => m.id === item.id)) {
        saveMyInvitation({ id: item.id, editToken, slug: item.slug, company: item.company, event: item.event, createdAt: new Date().toISOString() });
        setMine(getMyInvitations());
      }
    } catch (e) {
      alert((e as Error).message);
    }
  }

  /** Changes whenever the trash should be loaded again */
  const [trashKey, setTrashKey] = useState(0);
  const mineIds = new Set(mine.map(m => m.id));

  async function duplicate(mode: CopyMode) {
    setEditAuth(copyFrom?.token ? { id: copyFrom.id, token: copyFrom.token } : null);
    const r = await api.duplicate(copyFrom!.id, mode).finally(() => setEditAuth(null));
    saveMyInvitation({ id: r.id, editToken: r.editToken, slug: '', company: r.company, event: r.event, createdAt: new Date().toISOString() });
    window.location.href = editUrl(r.id, r.editToken);
  }

  const me = who?.memberId ?? '';
  const filtered = useMemo(() => {
    const q = searchKey(query);
    const list = all.filter(i => passes(i, filter, me) && (!stage || i.stage === stage) && (!q || [i.company, i.event, i.slug, i.id].some(v => searchKey(v).includes(q))));
    if (sort === 'due') list.sort((a, b) => (a.due || '9').localeCompare(b.due || '9'));
    if (sort === 'event') list.sort((a, b) => a.event.localeCompare(b.event, 'fa') || a.company.localeCompare(b.company, 'fa'));
    return list;
  }, [all, query, filter, stage, sort, me]);
  const countOf = (f: Filter) => all.filter(i => passes(i, f, me)).length;
  const nameOf = (id: string) => members.find(m => m.id === id)?.name ?? '';
  const label = (company: string, event: string) => [company || 'بدون نام', event].filter(Boolean).join(' — ');

  return (
    <div className="min-h-[100dvh] admin-bg text-slate-50" style={palette}>
      <div className="relative max-w-3xl mx-auto px-5 py-12">
        <ColorModeToggle className="absolute top-4 left-4 text-slate-300" />
        <div className="text-center mb-10">
          <div className="inline-flex items-center gap-2 text-(color:--ad-ink) bg-(color:--ad-ink)/10 border border-(color:--ad-ink)/20 rounded-full px-4 py-1.5 text-sm font-bold mb-5">
            <Sparkles className="w-4 h-4" />
            سازنده دعوتنامه دیجیتال نمایشگاه
          </div>
          <h1 className="text-3xl sm:text-4xl font-black leading-tight mb-4">
            دعوتنامه اختصاصی شرکت خود را <span className="text-gradient-ad">در چند دقیقه</span> بسازید
          </h1>
          <p className="text-slate-400 leading-relaxed max-w-xl mx-auto">
            اطلاعات را مرحله به مرحله وارد کنید؛ همه چیز خودکار ذخیره می‌شود. پیش‌نمایش را برای کارفرما بفرستید و وقتی همه چیز کامل شد، لینک نهایی را منتشر کنید.
          </p>
          <a href={route('builder')} className="mt-8 inline-flex items-center gap-2 btn-ad hover:brightness-110 text-white font-black px-7 py-4 rounded-2xl shadow-lg shadow-(color:--ad-ink)/20 transition">
            <Plus className="w-5 h-5" />
            ساخت دعوتنامه جدید
          </a>
          {templates.length > 0 && (
            <div className="mt-6">
              <p className="text-xs font-bold text-slate-400 mb-2">شروع با قالب استودیو</p>
              <ul className="flex gap-2 overflow-x-auto pb-2 justify-center-safe">
                {templates.map(t => (
                  <li key={t.id} className="shrink-0 w-32">
                    <a href={`${route('builder')}?template=${t.id}`} className="block glass rounded-2xl p-2 text-xs font-bold hover:brightness-110">
                      <LayoutThumb layout={t.config.layout} theme={t.config.theme} />
                      <span className="block mt-1.5 truncate">{t.name}</span>
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {mine.length > 0 && (
          <section className="mb-10">
            <h2 className="font-black text-lg mb-3">دعوتنامه‌های ساخته‌شده در این مرورگر</h2>
            <ul className="space-y-2">
              {mine.map(item => (
                <li key={item.id} className="flex items-center gap-2 glass rounded-2xl p-4">
                  <div className="flex-1 min-w-0">
                    <p className="font-bold truncate">{label(item.company, item.event)}</p>
                    <p className="text-xs text-slate-400 flex items-center gap-2 mt-0.5">
                      <StatusBadge status={statuses[item.id]} />
                      {revoked.has(item.id) && <span className="text-[10px] font-bold rounded-full px-2 py-0.5 bg-rose-500/20 text-rose-300">لینک ویرایش عوض شده؛ لینک جدید را از مدیر بگیرید</span>}
                      {item.slug && <span dir="ltr">{route(item.slug)}</span>}
                    </p>
                  </div>
                  {statuses[item.id] && statuses[item.id] !== 'draft' && (
                    <a href={route(item.slug)} target="_blank" rel="noreferrer" className="p-2 rounded-xl hover:bg-slate-50/10" title="مشاهده">
                      <ExternalLink className="w-5 h-5" />
                    </a>
                  )}
                  <a href={editUrl(item.id, item.editToken)} className="p-2 rounded-xl hover:bg-slate-50/10" title="ادامه ویرایش">
                    <Pencil className="w-5 h-5" />
                  </a>
                  <button onClick={() => setCopyFrom({ id: item.id, token: item.editToken })} className="p-2 rounded-xl hover:bg-slate-50/10" title="ساخت دعوتنامه جدید از روی این دعوتنامه">
                    <CopyPlus className="w-5 h-5" />
                  </button>
                  <button onClick={() => remove(item.id, label(item.company, item.event), item.editToken)} className="p-2 rounded-xl hover:bg-red-500/20 text-red-300" title="حذف">
                    <Trash2 className="w-5 h-5" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {who ? (
          <section>
            <div className="flex items-center justify-between mb-3">
              <h2 className="font-black text-lg">همه دعوتنامه‌ها {who.name && <span className="text-sm font-bold text-slate-400">({who.name})</span>}</h2>
              <span className="flex items-center gap-3">
                <a href={route('team')} className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-300 hover:text-slate-50">
                  <UserRound className="w-4 h-4" /> {isAdmin ? 'اعضا' : 'حساب من'}
                </a>
                {isAdmin && (
                  <a href={route('settings')} className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-300 hover:text-slate-50">
                    <Settings className="w-4 h-4" /> تنظیمات سامانه
                  </a>
                )}
                <button
                  onClick={() => {
                    signOut();
                    setWho(null);
                    setAll([]);
                    setTemplates([]);
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-400 hover:text-slate-50"
                >
                  <LogOut className="w-4 h-4" /> خروج
                </button>
              </span>
            </div>
            {news.length > 0 && filter !== 'feedback' && (
              <button onClick={() => setFilter('feedback')} className="w-full mb-3 flex items-center gap-2 rounded-2xl bg-amber-400/10 border border-amber-400/30 p-3 text-sm font-bold text-amber-200 text-right">
                <Inbox className="w-5 h-5 shrink-0" /> {news.length.toLocaleString('fa-IR')} دعوتنامه پیام بررسی‌نشده از کارفرما دارد
              </button>
            )}
            {issued && (
              <div className="mb-3 rounded-2xl bg-amber-400/10 border border-amber-400/30 p-4 text-sm space-y-2">
                <p className="font-bold text-amber-200">لینک ویرایش جدید «{issued.name}» (فقط یک بار نمایش داده می‌شود):</p>
                <input dir="ltr" readOnly value={issued.url} onFocus={e => e.target.select()} className="w-full rounded-xl bg-slate-950/30 border border-slate-50/10 px-3 py-2 text-xs font-mono" />
              </div>
            )}
            {loadError && (
              <p role="alert" className="mb-3 rounded-2xl bg-rose-500/15 border border-rose-400/30 p-3 text-sm text-rose-200">
                فهرست دعوتنامه‌ها بارگذاری نشد: {loadError}{' '}
                <button onClick={loadAdmin} className="font-bold underline">
                  تلاش دوباره
                </button>
              </p>
            )}
            {all.length === 0 && !loadError && <p className="text-slate-400 text-sm">{listLoading ? 'در حال بارگذاری…' : 'هنوز دعوتنامه‌ای ساخته نشده است.'}</p>}
            {all.length > 0 && (
              <div className="mb-3 space-y-2">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2" />
                  <input value={query} onChange={e => setQuery(e.target.value)} placeholder="جست‌وجو در نام شرکت، نمایشگاه یا آدرس…" className="w-full glass rounded-xl pr-9 pl-3 py-2.5 text-sm outline-none focus:border-(color:--ad-ink)" />
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {FILTERS.filter(([f]) => (f !== 'mine' || me) && (f === 'all' || f === filter || countOf(f) > 0)).map(([f, label]) => (
                    <button key={f} onClick={() => setFilter(f)} className={`rounded-full px-3 py-1 text-xs font-bold transition ${filter === f ? 'btn-ad text-white' : 'bg-slate-50/5 text-slate-300 hover:bg-slate-50/10'}`}>
                      {label} ({countOf(f).toLocaleString('fa-IR')})
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap gap-2 text-xs">
                  <select value={stage} onChange={e => setStage(e.target.value)} aria-label="وضعیت کار" className="glass rounded-xl px-3 py-2 [&>option]:text-black">
                    <option value="">همه وضعیت‌ها</option>
                    {STAGES.map(s => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                  <select value={sort} onChange={e => setSort(e.target.value as Sort)} aria-label="مرتب‌سازی" className="glass rounded-xl px-3 py-2 [&>option]:text-black">
                    {SORTS.map(([id, text]) => (
                      <option key={id} value={id}>
                        مرتب بر اساس {text}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}
            {all.length > 0 && filtered.length === 0 && <p className="text-slate-400 text-sm">موردی پیدا نشد.</p>}
            <ul className="space-y-2">
              {filtered.map((item, i) => item.damaged === 'invitation' ? (
                <li key={item.id} className="flex items-start gap-3 glass rounded-2xl p-4 border border-rose-400/40">
                  <TriangleAlert className="w-5 h-5 shrink-0 text-rose-300" />
                  <div className="flex-1 min-w-0 text-sm">
                    <p className="font-bold text-rose-200">فایل این دعوتنامه روی سرور آسیب دیده است</p>
                    <p className="text-xs text-slate-400 leading-relaxed mt-1">
                      آدرس <span dir="ltr">{item.slug ? route(item.slug) : item.id}</span> برای آن نگه داشته شده و هیچ فایلی پاک نشده است. فایل <span dir="ltr">invitations/{item.id}.json</span> را از پشتیبان هاست برگردانید.
                    </p>
                  </div>
                  <button onClick={() => remove(item.id, item.slug || item.id)} className="p-2 rounded-xl hover:bg-red-500/20 text-red-300" title="حذف">
                    <Trash2 className="w-5 h-5" />
                  </button>
                </li>
              ) : (
                <Fragment key={item.id}>
                {sort === 'event' && item.event !== filtered[i - 1]?.event && <li className="pt-3 text-sm font-black text-slate-300">{item.event || 'بدون نام نمایشگاه'}</li>}
                <li className="flex flex-wrap sm:flex-nowrap items-center justify-end gap-2 glass rounded-2xl p-4">
                  <div className="flex-1 min-w-full sm:min-w-0">
                    <p className="font-bold truncate">{label(item.company, item.event)}</p>
                    <p className="text-xs text-slate-400 flex flex-wrap items-center gap-2 mt-0.5">
                      <span className={`text-[10px] font-bold rounded-full px-2 py-0.5 ${STAGE_CLS[stageOf(item.stage).id]}`}>{stageOf(item.stage).label}</span>
                      <StatusBadge status={item.status} />
                      {nameOf(item.ownerId) && (
                        <span className="inline-flex items-center gap-1">
                          <UserRound className="w-3 h-3" /> {nameOf(item.ownerId)}
                        </span>
                      )}
                      {item.due && (
                        <span className={`inline-flex items-center gap-1 ${isLate(item) ? 'font-bold text-rose-300' : ''}`}>
                          <CalendarClock className="w-3 h-3" /> مهلت {new Date(`${item.due}T12:00:00Z`).toLocaleDateString('fa-IR', { day: 'numeric', month: 'long' })}
                        </span>
                      )}
                      {item.newBrief && <span className="text-[10px] font-bold rounded-full px-2 py-0.5 bg-amber-500/20 text-amber-300">اطلاعات جدید کارفرما</span>}
                      {item.damaged === 'rsvps' && <span className="text-[10px] font-bold rounded-full px-2 py-0.5 bg-rose-500/20 text-rose-300">فایل پاسخ‌ها آسیب دیده؛ از پشتیبان برگردانید</span>}
                      {item.ended && <span className="text-[10px] font-bold rounded-full px-2 py-0.5 bg-slate-700 text-slate-300">تمام‌شده</span>}
                      {item.approved && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold rounded-full px-2 py-0.5 bg-emerald-500/20 text-emerald-300">
                          <CircleCheck className="w-3 h-3" /> تأیید کارفرما
                        </span>
                      )}
                      {item.openFeedback > 0 && (
                        <span className="inline-flex items-center gap-1 text-[10px] font-bold rounded-full px-2 py-0.5 bg-amber-500/20 text-amber-300">
                          <MessageSquare className="w-3 h-3" /> {item.openFeedback.toLocaleString('fa-IR')} نظر
                        </span>
                      )}
                      {item.slug && <span dir="ltr">{route(item.slug)}</span>}
                      <span>{new Date(item.updatedAt).toLocaleDateString('fa-IR')}</span>
                      {item.views > 0 && (
                        <span className="inline-flex items-center gap-1">
                          <Eye className="w-3 h-3" /> {item.views.toLocaleString('fa-IR')}
                        </span>
                      )}
                      {item.rsvps > 0 && (
                        <span className="inline-flex items-center gap-1">
                          <Users className="w-3 h-3" /> {item.rsvps.toLocaleString('fa-IR')}
                        </span>
                      )}
                    </p>
                  </div>
                  {item.status !== 'draft' && (
                    <a href={route(item.slug)} target="_blank" rel="noreferrer" className="p-2 rounded-xl hover:bg-slate-50/10" title="مشاهده">
                      <ExternalLink className="w-5 h-5" />
                    </a>
                  )}
                  <a href={route(`builder/${item.id}`)} className="p-2 rounded-xl hover:bg-slate-50/10" title="ویرایش">
                    <Pencil className="w-5 h-5" />
                  </a>
                  <button onClick={() => setCopyFrom({ id: item.id })} className="p-2 rounded-xl hover:bg-slate-50/10" title="ساخت دعوتنامه جدید از روی این دعوتنامه">
                    <CopyPlus className="w-5 h-5" />
                  </button>
                  {isAdmin && (
                    <button onClick={() => resetToken(item)} className="p-2 rounded-xl hover:bg-slate-50/10" title="صدور لینک ویرایش جدید">
                      <KeyRound className="w-5 h-5" />
                    </button>
                  )}
                  {!mineIds.has(item.id) && (isAdmin || item.ownerId === me || item.createdById === me) && (
                    <button onClick={() => remove(item.id, label(item.company, item.event))} className="p-2 rounded-xl hover:bg-red-500/20 text-red-300" title="حذف">
                      <Trash2 className="w-5 h-5" />
                    </button>
                  )}
                </li>
                </Fragment>
              ))}
            </ul>
            {isAdmin && <Trash reloadKey={trashKey} onRestored={loadAdmin} />}
          </section>
        ) : (
          adminRequired && (
            <div className={scopeClass(mode, 'light')}>
              <LoginForm title="ورود اعضا" onDone={loadAdmin} />
            </div>
          )
        )}
      </div>
      <div className={`text-slate-900 ${scopeClass(mode, 'light')}`}>{copyFrom && <DuplicateModal onClose={() => setCopyFrom(null)} onCopy={duplicate} />}</div>
    </div>
  );
}

/** Deleted invitations: restorable for 30 days, then removed for good. */
function Trash({ reloadKey, onRestored }: { reloadKey: number; onRestored: () => void }) {
  const [items, setItems] = useState<TrashItem[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');

  const load = () =>
    api
      .trash()
      .then(setItems)
      .catch(e => setError((e as Error).message));
  useEffect(() => {
    load();
  }, [reloadKey]);

  async function run(key: string, fn: () => Promise<void>) {
    setBusy(key);
    setError('');
    setNote('');
    try {
      await fn();
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }
  const restore = (t: TrashItem) =>
    run(t.key, async () => {
      const { slugLost } = await api.restoreTrash(t.key);
      setNote(slugLost ? `«${t.company || t.id}» برگردانده شد، ولی آدرس «${t.slug}» در این مدت به دعوتنامه دیگری داده شده؛ یک آدرس جدید انتخاب و دوباره منتشر کنید.` : `«${t.company || t.id}» برگردانده شد.`);
      onRestored();
    });
  const purge = (t: TrashItem) => confirm(`«${t.company || t.id}» با همه پاسخ‌ها، آمار و فایل‌هایش برای همیشه حذف شود؟ این کار برگشت‌پذیر نیست.`) && run(t.key, async () => void (await api.purgeTrash(t.key)));

  if (!items.length && !error && !note) return null;
  const date = (iso: string) => new Date(iso).toLocaleDateString('fa-IR');
  return (
    <div className="mt-6 space-y-2">
      <button onClick={() => setOpen(o => !o)} aria-expanded={open} className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-400 hover:text-slate-50">
        <Trash2 className="w-4 h-4" /> حذف‌شده‌ها ({items.length.toLocaleString('fa-IR')})
      </button>
      {note && <p className="text-sm text-emerald-300">{note}</p>}
      {error && (
        <p role="alert" className="text-sm text-rose-300">
          {error}
        </p>
      )}
      {open && (
        <ul className="space-y-2">
          {items.map(t => (
            <li key={t.key} className="flex items-center gap-2 glass rounded-2xl p-3">
              <div className="flex-1 min-w-0">
                <p className="font-bold text-sm truncate">{[t.company || 'بدون نام', t.event].filter(Boolean).join(' — ')}</p>
                <p className="text-xs text-slate-400">
                  حذف: {date(t.deletedAt)} · تا {date(t.until)} قابل بازگردانی{t.rsvps > 0 && ` · ${t.rsvps.toLocaleString('fa-IR')} پاسخ`}
                </p>
              </div>
              <button disabled={!!busy} onClick={() => restore(t)} className="inline-flex items-center gap-1.5 rounded-xl bg-slate-50/10 hover:bg-slate-50/20 text-xs font-bold px-3 py-2 disabled:opacity-50">
                <ArchiveRestore className="w-4 h-4" /> بازگردانی
              </button>
              <button disabled={!!busy} onClick={() => purge(t)} className="p-2 rounded-xl hover:bg-red-500/20 text-red-300 disabled:opacity-50" title="حذف همیشگی" aria-label="حذف همیشگی">
                <Trash2 className="w-4 h-4" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
