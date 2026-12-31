import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CloudOff,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  Home,
  Loader2,
  MoreVertical,
  RotateCcw,
  Rocket,
  Save,
  TriangleAlert,
  X,
  History,
  CircleCheck,
  CopyPlus,
  Undo2,
  Redo2,
  ClipboardList,
  MessageSquare,
} from 'lucide-react';
import InvitationView from '../invitation/InvitationView';
import { api, ApiError, editUrl, getMyInvitations, hasLogin, inviteUrl, saveMyInvitation, serverMeta, setEditAuth, updateMyInvitation, type Feedback, type RecordStatus, type RecordView } from '../lib/api';
import { decodeSafe, useCopy, useDialog } from '../lib/browser';
import { clientUrl, previewUrl, reportUrl, route } from '../lib/paths';
import LoginForm from '../lib/LoginForm';
import { applyTemplate, stageOf, type Activity, type Brief, type Manage } from '../shared/project';
import { BriefSection, ClientLinks, ManageModal } from '../builder/project';
import { AutoMessages, GuestList } from '../builder/guests';
import { TemplatesSection } from '../builder/templates';
import { hideSplash } from '../lib/splash';
import { local, session } from '../lib/storage';
import { ColorModeToggle, useAdminTheme } from '../lib/adminTheme';
import { blankInvitation, ITEMS, sanitizeInvitation, STEP, validateForPublish, type CopyMode, type InvitationConfig, type Issue } from '../shared/invitation';
import { ensureContrast } from '../shared/color';
import { BasicsStep, BrandStep, EnglishStep, EventStep, GuestsStep, MediaStep, TextsStep, type SlugState, type Update } from '../builder/steps';
import { ConflictModal, DuplicateModal, FeedbackSection, HistoryModal, PersonalLinks, RsvpList } from '../builder/panels';
import LinksStep from '../builder/links';
import { LoadFailed } from '../builder/liveSettings';
import NotifySection from '../builder/notify';
import CheckinSection from '../builder/checkin';
import Dashboard from '../builder/dashboard';
import type { PublicLinkInfo, Tracking } from '../shared/tracking';
import type { Stats } from '../lib/api';
import { Section } from '../builder/ui';

const LOCAL_DRAFT_KEY = 'expo-invite-draft';
const localEditKey = (id: string) => `expo-invite-edit-draft:${id}`;
const tokenKey = (id: string) => `expo-invite-token:${id}`;

const STEPS = [
  { title: 'اطلاعات پایه', preview: 1 },
  { title: 'برند و ظاهر', preview: 1 },
  { title: 'ویدئو و موزیک', preview: 1 },
  { title: 'متن‌ها', preview: 2 },
  { title: 'زمان و مکان', preview: 3 },
  { title: 'نسخه انگلیسی', preview: 1 },
  { title: 'فرم حضور و پایان', preview: 3 },
  { title: 'لینک‌ها و کارشناس‌ها', preview: 3 },
  { title: 'کارفرما و انتشار', preview: 1 },
  { title: 'مهمان‌ها و پیگیری', preview: 1 },
] as const;

/** Left out in the simple mode unless they are in use */
const ADVANCED_STEPS: number[] = [STEP.english, STEP.links];
const SIMPLE_KEY = 'expo-invite-simple';

function loadLocalDraft(): InvitationConfig {
  const draft = local.json<unknown>(LOCAL_DRAFT_KEY);
  return draft ? sanitizeInvitation(draft) : blankInvitation();
}

const NO_ACCESS = { ok: false, admin: false, staff: false };

type LoadState = 'loading' | 'ready' | 'notfound' | 'locked' | 'error';
type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

interface RecordInfo {
  id: string;
  status: RecordStatus;
  previewToken: string;
  publishedSlug: string;
  /** Known only in the browser that created it (or after an admin re-issues it) */
  editToken?: string;
  /** Server revision this page is based on (edit-conflict detection) */
  revision: number;
  feedback: Feedback[];
  clientToken: string;
  trackingOn: boolean;
  manage: Manage;
  brief: Brief;
  activity: Activity[];
  /** The client approved exactly this version */
  approved: boolean;
}

const infoFrom = (r: RecordView, editToken?: string): RecordInfo => ({
  id: r.id,
  status: r.status,
  previewToken: r.previewToken,
  publishedSlug: r.publishedSlug,
  editToken,
  revision: r.revision,
  feedback: r.feedback,
  clientToken: r.clientToken,
  trackingOn: r.trackingOn,
  manage: r.manage,
  brief: r.brief,
  activity: r.activity,
  approved: r.approved,
});

const STATUS_LABEL: Record<RecordStatus, string> = { draft: 'پیش‌نویس', published: 'منتشر شده', changed: 'منتشر شده — تغییرات منتشرنشده دارد' };

export default function BuilderPage({ recordId: initialId }: { recordId?: string }) {
  const [record, setRecordState] = useState<RecordInfo | null>(null);
  /**
   * The record as of right now. A save that waited for the previous one must continue from the
   * state that one left behind (new id, new revision), not from the last rendered one – or it
   * would create the invitation twice / report a conflict with ourselves.
   */
  const recordRef = useRef<RecordInfo | null>(null);
  const setRecord = useCallback((next: RecordInfo | null | ((r: RecordInfo | null) => RecordInfo | null)) => {
    recordRef.current = typeof next === 'function' ? next(recordRef.current) : next;
    setRecordState(recordRef.current);
  }, []);
  const [config, setConfig] = useState<InvitationConfig>(() => (initialId ? blankInvitation() : loadLocalDraft()));
  const [step, setStep] = useState(0);
  const [slugState, setSlugState] = useState<SlugState>('idle');
  const [loadState, setLoadState] = useState<LoadState>('loading');
  // Glass admin in this invitation's own palette (live while the brand colours are edited)
  const { style: palette } = useAdminTheme(loadState === 'ready' ? config.theme : null);
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [saveError, setSaveError] = useState('');
  const [lastSaved, setLastSaved] = useState<Date | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const [justPublished, setJustPublished] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState('');
  /** Inline red errors appear only after the admin tried to publish. */
  const [revealErrors, setRevealErrors] = useState(false);
  const [focus, setFocus] = useState({ step: 1, key: 0 });
  const [canEditFooter, setCanEditFooter] = useState(false);
  const [restorable, setRestorable] = useState<{ config: InvitationConfig; savedAt: string } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const stepperRef = useRef<HTMLOListElement>(null);
  const [conflict, setConflict] = useState<RecordView | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [copyOpen, setCopyOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [simple, setSimple] = useState(() => local.get(SIMPLE_KEY) !== 'no');
  /** Rep card shown in the live preview while the links step is open */
  const [previewLink, setPreviewLink] = useState<{ link: PublicLinkInfo | null; t: Tracking | null }>({ link: null, t: null });
  const onPreviewLink = useCallback((link: PublicLinkInfo | null, t: Tracking | null) => setPreviewLink({ link, t }), []);
  const savedJson = useRef('');
  const saving = useRef<Promise<unknown> | null>(null);

  const previewAt = useCallback((s: number) => setFocus(f => (f.step === s ? f : { step: s, key: f.key + 1 })), []);

  // ---------- initial load / access control ----------
  useEffect(() => {
    hideSplash();
    document.title = initialId ? 'ویرایش دعوتنامه' : 'ساخت دعوتنامه جدید';
    (async () => {
      const meta = await serverMeta();
      const auth = hasLogin() || !meta.adminRequired ? await api.auth().catch(() => NO_ACCESS) : NO_ACCESS;
      setIsAdmin(auth.admin);
      setCanEditFooter(!meta.adminRequired || auth.staff);

      if (!initialId) {
        if (meta.adminRequired && !auth.ok) return setLoadState('locked');
        savedJson.current = JSON.stringify(blankInvitation());
        const wanted = new URLSearchParams(window.location.search).get('template');
        const template = wanted && (await api.templates().catch(() => [])).find(t => t.id === wanted);
        if (template) {
          // A fresh start with this design, not a mix with whatever was left in this browser.
          setConfig(applyTemplate(blankInvitation(), template.config, true));
          history.replaceState(null, '', window.location.pathname);
        }
        return setLoadState('ready');
      }

      // Edit token: URL fragment (never reaches server logs) → this session → this browser's list.
      const fromHash = decodeSafe(window.location.hash.slice(1));
      if (fromHash) {
        session.set(tokenKey(initialId), fromHash);
        history.replaceState(null, '', window.location.pathname);
      }
      const token = fromHash || session.get(tokenKey(initialId)) || getMyInvitations().find(i => i.id === initialId)?.editToken || '';
      setEditAuth(token ? { id: initialId, token } : null);
      try {
        const r = await api.getRecord(initialId);
        setConfig(r.draft);
        savedJson.current = JSON.stringify(r.draft);
        setRecord(infoFrom(r, token || undefined));
        setLastSaved(new Date(r.updatedAt));
        setSaveState('saved');
        const unsaved = local.json<{ config: unknown; savedAt: string }>(localEditKey(initialId));
        if (unsaved?.config && JSON.stringify(sanitizeInvitation(unsaved.config)) !== savedJson.current) setRestorable({ config: sanitizeInvitation(unsaved.config), savedAt: unsaved.savedAt });
        else local.remove(localEditKey(initialId));
        setLoadState('ready');
      } catch (e) {
        const status = (e as ApiError).status;
        setLoadState(status === 404 ? 'notfound' : status === 401 || status === 403 ? 'locked' : 'error');
      }
    })();
  }, [initialId, setRecord]);

  // ---------- undo / redo ----------
  const undo = useRef<{ last: InvitationConfig | null; past: InvitationConfig[]; future: InvitationConfig[]; at: number; own: boolean }>({ last: null, past: [], future: [], at: 0, own: false });
  const [undoable, setUndoable] = useState({ undo: false, redo: false });
  useEffect(() => {
    const u = undo.current;
    if (loadState !== 'ready' || u.last === config) return;
    // Quick changes in a row (typing, dragging a slider) are one step.
    if (u.last && !u.own) {
      if (Date.now() - u.at > 800 || !u.past.length) u.past = [...u.past, u.last].slice(-100);
      u.future = [];
      u.at = Date.now();
    }
    u.own = false;
    u.last = config;
    setUndoable({ undo: u.past.length > 0, redo: u.future.length > 0 });
  }, [config, loadState]);
  const travel = useCallback((back: boolean) => {
    const u = undo.current;
    const target = (back ? u.past : u.future).pop();
    if (!target || !u.last) return;
    (back ? u.future : u.past).push(u.last);
    u.own = true;
    u.at = 0;
    setJustPublished(false);
    setConfig(target);
  }, []);
  /** The page now shows another version of the invitation: undo must not lead back into the old one. */
  const forgetUndo = () => Object.assign(undo.current, { last: null, past: [], future: [] });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || !['KeyZ', 'KeyY'].includes(e.code)) return;
      // Inside a text field the browser's own undo is what people expect.
      if ((e.target as HTMLElement).closest?.('input:not([type=checkbox]):not([type=range]),textarea,select,[role=dialog]')) return;
      e.preventDefault();
      travel(e.code === 'KeyZ' && !e.shiftKey);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [travel]);

  // ---------- saving ----------
  const dirty = loadState === 'ready' && JSON.stringify(config) !== savedJson.current;

  /** Run a request that changes the record; saves wait for it (and it waits for a running save). */
  const exclusive = useCallback(async <T,>(fn: () => Promise<T>): Promise<T> => {
    while (saving.current) await saving.current.catch(() => {});
    const job = fn();
    saving.current = job;
    try {
      return await job;
    } finally {
      saving.current = null;
    }
  }, []);

  const save = useCallback(
    async (cfg: InvitationConfig, force = false): Promise<RecordInfo | null> => {
      // Never run two saves at once (the first one may be creating the record).
      while (saving.current) await saving.current.catch(() => {});
      const job = (async () => {
        setSaveState('saving');
        setSaveError('');
        const record = recordRef.current;
        try {
          let info: RecordInfo;
          let slugConflict = false;
          if (!record) {
            const r = await api.createRecord(cfg);
            info = infoFrom(r, r.editToken);
            slugConflict = r.slugConflict;
            setEditAuth({ id: r.id, token: r.editToken });
            session.set(tokenKey(r.id), r.editToken);
            saveMyInvitation({ id: r.id, editToken: r.editToken, slug: r.slug, company: cfg.company.name, event: cfg.event.title, createdAt: new Date().toISOString() });
            local.remove(LOCAL_DRAFT_KEY);
            history.replaceState(null, '', route(`builder/${r.id}`));
            document.title = 'ویرایش دعوتنامه';
          } else {
            const r = await api.saveRecord(record.id, cfg, record.revision, force);
            info = infoFrom(r, record.editToken);
            slugConflict = r.slugConflict;
            updateMyInvitation(record.id, { slug: r.slug, company: cfg.company.name, event: cfg.event.title });
            local.remove(localEditKey(record.id));
          }
          setRecord(info);
          // On an address conflict the server kept everything except the address; we show the
          // conflict next to the field and only retry once the admin changes something.
          savedJson.current = JSON.stringify(cfg);
          if (slugConflict) setSlugState('taken');
          setLastSaved(new Date());
          setSaveState('saved');
          return info;
        } catch (e) {
          const err = e as ApiError;
          if (err.conflictRecord) setConflict(err.conflictRecord); // someone else saved meanwhile
          setSaveState('error');
          setSaveError(err.conflictRecord ? 'تغییر هم‌زمان در جای دیگر' : err.message);
          return null;
        }
      })();
      saving.current = job;
      try {
        return await job;
      } finally {
        saving.current = null;
      }
    },
    [setRecord],
  );

  // Autosave: locally right away, to the server shortly after typing stops (once there is something worth keeping).
  useEffect(() => {
    if (!dirty) return;
    setSaveState(s => (s === 'saving' ? s : 'dirty'));
    if (record) local.set(localEditKey(record.id), JSON.stringify({ config, savedAt: new Date().toISOString() }));
    else local.set(LOCAL_DRAFT_KEY, JSON.stringify(config));
    const worthSaving = record || config.company.name.trim() || config.event.title.trim();
    if (!worthSaving || conflict) return;
    const t = window.setTimeout(() => save(config), 1500);
    return () => window.clearTimeout(t);
  }, [config, dirty, record, save, conflict]);

  /** Load a server version into the page (after a conflict, a restore, …). */
  const adopt = useCallback((r: RecordView) => {
    forgetUndo();
    setConfig(r.draft);
    savedJson.current = JSON.stringify(r.draft);
    setRecord(prev => infoFrom(r, prev?.editToken));
    setLastSaved(new Date(r.updatedAt));
    setSaveState('saved');
    setConflict(null);
  }, [setRecord]);

  // Coming back to this tab: pick up changes made elsewhere (or flag a conflict if we have unsaved edits).
  useEffect(() => {
    if (!record) return;
    const check = async () => {
      if (document.hidden || saving.current) return;
      const r = await api.getRecord(record.id).catch(() => null);
      // (a save of our own may have finished while we were asking)
      if (!r || saving.current) return;
      // Comments, stage and the client's information don't touch the draft: always up to date.
      setRecord(now => (now ? { ...now, feedback: r.feedback, manage: r.manage, brief: r.brief, activity: r.activity, approved: r.approved, trackingOn: r.trackingOn } : now));
      if (r.revision <= (recordRef.current?.revision ?? 0)) return;
      if (JSON.stringify(config) === savedJson.current) adopt(r);
      else setConflict(r);
    };
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    const poll = window.setInterval(check, 45_000);
    return () => {
      window.clearInterval(poll);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [record, config, adopt, setRecord]);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  // Only one audio source at a time (music samples vs. preview music).
  useEffect(() => {
    const onPlay = (e: Event) => document.querySelectorAll('audio').forEach(a => a !== e.target && a.pause());
    document.addEventListener('play', onPlay, true);
    return () => document.removeEventListener('play', onPlay, true);
  }, []);

  useEffect(() => {
    stepperRef.current?.children[step]?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  }, [step, simple]);

  const update: Update = useCallback((section, patch) => {
    setJustPublished(false);
    setConfig(c => {
      const current = c[section];
      const value = typeof current === 'object' && current !== null ? { ...current, ...(patch as object) } : patch;
      return { ...c, [section]: value } as InvitationConfig;
    });
  }, []);

  // ---------- completeness (informative while editing, blocking only at publish) ----------
  const allIssues = useMemo<Issue[]>(() => {
    const list = validateForPublish(config);
    if (slugState === 'taken' && !record?.publishedSlug) list.unshift({ field: 'slug', step: STEP.basics, message: 'این آدرس لینک متعلق به دعوتنامه دیگری است.' });
    return list;
  }, [config, slugState, record?.publishedSlug]);
  const issuesOf = (s: number) => allIssues.filter(i => i.step === s);

  const visible = STEPS.map((_, i) => i).filter(i => !simple || !ADVANCED_STEPS.includes(i) || i === step || (i === STEP.english ? config.en.enabled : !!record?.trackingOn));
  const position = visible.indexOf(step);
  const openFeedback = record?.feedback.filter(f => !f.approved && !f.resolved).length ?? 0;

  const goStep = (i: number) => {
    setStep(i);
    previewAt(STEPS[i].preview);
    setMenuOpen(false);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // ---------- publish ----------
  async function publish(skipApproval = false) {
    setPublishError('');
    if (allIssues.length) {
      setRevealErrors(true);
      setPublishError('اطلاعات دعوتنامه کامل نیست. موارد زیر را تکمیل کنید یا برای هر کدام «نمایش داده نشود» را بزنید.');
      return;
    }
    setPublishing(true);
    try {
      const info = recordRef.current ?? (await save(config));
      if (!info) throw new Error('ذخیره ناموفق بود؛ اتصال اینترنت را بررسی کنید.');
      await exclusive(async () => {
        const r = await api.publish(info.id, config, recordRef.current?.revision ?? info.revision, skipApproval);
        savedJson.current = JSON.stringify(config);
        local.remove(localEditKey(info.id));
        updateMyInvitation(info.id, { slug: r.slug });
        setRecord(infoFrom(r, info.editToken));
      });
      setSaveState('saved');
      setLastSaved(new Date());
      setJustPublished(true);
    } catch (e) {
      const err = e as ApiError;
      if (err.conflictRecord) setConflict(err.conflictRecord);
      setRevealErrors(true);
      setPublishError(err.message);
      if (err.field === 'slug') setSlugState('taken');
      // (the last edits were saved even though publishing was refused)
      const latest = recordRef.current && (await api.getRecord(recordRef.current.id).catch(() => null));
      if (latest && JSON.stringify(latest.draft) === JSON.stringify(config)) {
        savedJson.current = JSON.stringify(config);
        setRecord(infoFrom(latest, recordRef.current!.editToken));
      }
    } finally {
      setPublishing(false);
    }
  }

  async function unpublish() {
    if (!record || !confirm('دعوتنامه از دسترس مهمانان خارج شود؟ آدرس لینک برای همین دعوتنامه رزرو می‌ماند و می‌توانید دوباره منتشرش کنید.')) return;
    try {
      await exclusive(async () => setRecord(infoFrom(await api.unpublish(record.id), record.editToken)));
      setJustPublished(false);
    } catch (e) {
      alert((e as Error).message);
    }
  }

  async function duplicate(mode: CopyMode) {
    if (dirty && !(await save(config))) throw new Error('ابتدا باید تغییرات این دعوتنامه ذخیره شود؛ ذخیره انجام نشد.');
    const r = await api.duplicate(record!.id, mode);
    saveMyInvitation({ id: r.id, editToken: r.editToken, slug: '', company: r.company, event: r.event, createdAt: new Date().toISOString() });
    window.location.href = editUrl(r.id, r.editToken);
  }

  const resetAll = () => {
    if (!confirm('همه اطلاعات واردشده در این پیش‌نویس پاک شود؟')) return;
    forgetUndo();
    setConfig(blankInvitation());
    setRevealErrors(false);
    setSlugState('idle');
    local.remove(LOCAL_DRAFT_KEY);
    goStep(0);
  };

  if (loadState === 'loading') {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center admin-bg">
        <Loader2 className="w-8 h-8 animate-spin text-(color:--ad-ink)" />
      </div>
    );
  }
  if (loadState === 'notfound') return <CenteredMessage title="دعوتنامه پیدا نشد" text="ممکن است حذف شده باشد یا آدرس اشتباه باشد." />;
  if (loadState === 'error') return <CenteredMessage title="ارتباط با سرور برقرار نشد" text="اتصال اینترنت را بررسی کنید و صفحه را دوباره باز کنید." retry />;
  if (loadState === 'locked') return (
    <div className="min-h-[100dvh] flex items-center justify-center admin-bg p-6">
      <LoginForm title={initialId ? 'برای ویرایش، وارد شوید یا لینک ویرایش را باز کنید' : 'ورود به سازنده دعوتنامه'} note={initialId ? 'اگر لینک ویرایش را گم کرده‌اید، مدیر سامانه می‌تواند لینک جدید برایتان صادر کند.' : undefined} onDone={() => window.location.reload()} />
    </div>
  );

  const isLast = position === visible.length - 1;
  const slugLocked = !!record?.publishedSlug;
  const stepProps = { config, update, slugLocked, recordId: record?.id, issues: revealErrors ? allIssues : [], previewAt, canEditFooter };
  const shareUrl = config.slug ? inviteUrl(config.slug) : undefined;
  const stepPending = step < STEP.publish ? issuesOf(step) : [];
  const previewLang = step === STEP.english && config.en.enabled ? 'en' : 'fa';

  return (
    <div className="min-h-[100dvh] admin-bg text-slate-900" style={palette}>
      {/* Header */}
      <header className="sticky top-0 z-30 glass !border-x-0 !border-t-0 !rounded-none">
        <div className="max-w-7xl mx-auto px-4 h-14 flex items-center gap-2 sm:gap-3">
          <a href={route()} className="p-2 -mr-2 rounded-xl hover:bg-white/70 text-slate-600" title="صفحه اصلی">
            <Home className="w-5 h-5" />
          </a>
          <div className="min-w-0">
            <h1 className="font-black text-sm sm:text-base truncate">{record ? `دعوتنامه «${config.company.name || 'بدون نام'}»` : 'ساخت دعوتنامه جدید'}</h1>
            {record && (
              <p className={`text-[11px] font-bold truncate ${record.status === 'draft' ? 'text-slate-500' : record.status === 'changed' ? 'text-amber-600' : 'text-emerald-600'}`}>
                {STATUS_LABEL[record.status]} <button onClick={() => setManageOpen(true)} className={`rounded-full px-2 ${stageOf(record.manage.stage).cls}`}>{stageOf(record.manage.stage).label}</button>
              </p>
            )}
          </div>
          <div className="flex-1" />
          {openFeedback > 0 && (
            <button onClick={() => goStep(STEP.publish)} className="inline-flex items-center gap-1 rounded-xl px-2 py-1.5 text-xs font-bold bg-amber-100 text-amber-800" title="نظرهای بررسی‌نشده کارفرما">
              <MessageSquare className="w-4 h-4" /> {openFeedback.toLocaleString('fa-IR')}
            </button>
          )}
          <button onClick={() => travel(true)} disabled={!undoable.undo} className="p-2 rounded-xl hover:bg-white/70 text-slate-600 disabled:opacity-30" title="برگرداندن آخرین تغییر (Ctrl+Z)" aria-label="برگرداندن آخرین تغییر">
            <Undo2 className="w-5 h-5" />
          </button>
          <button onClick={() => travel(false)} disabled={!undoable.redo} className="hidden sm:block p-2 rounded-xl hover:bg-white/70 text-slate-600 disabled:opacity-30" title="انجام دوباره (Ctrl+Y)" aria-label="انجام دوباره">
            <Redo2 className="w-5 h-5" />
          </button>
          <span className="hidden sm:block"><ColorModeToggle className="text-slate-600" /></span>
          <SaveIndicator state={saveState} error={saveError} lastSaved={lastSaved} onSave={() => save(config)} />
          {record && (
            <>
              <button onClick={() => setManageOpen(true)} className="p-2 rounded-xl hover:bg-white/70 text-slate-600" title="مدیریت کار: مسئول، مهلت و وضعیت">
                <ClipboardList className="w-5 h-5" />
              </button>
              <button onClick={() => setHistoryOpen(true)} className="p-2 rounded-xl hover:bg-white/70 text-slate-600" title="تاریخچه تغییرات">
                <History className="w-5 h-5" />
              </button>
              <button onClick={() => setCopyOpen(true)} className="hidden sm:block p-2 rounded-xl hover:bg-white/70 text-slate-600" title="ساخت دعوتنامه جدید از روی این دعوتنامه">
                <CopyPlus className="w-5 h-5" />
              </button>
            </>
          )}
          {!record && (
            <div className="relative">
              <button onClick={() => setMenuOpen(o => !o)} className="p-2 rounded-xl hover:bg-white/70 text-slate-600" aria-label="گزینه‌ها">
                <MoreVertical className="w-5 h-5" />
              </button>
              {menuOpen && (
                <div className="absolute left-0 top-11 z-40 w-48 bg-white rounded-2xl border border-slate-200 shadow-xl p-1.5">
                  <button onClick={resetAll} className="w-full flex items-center gap-2 text-sm font-bold text-slate-700 hover:bg-slate-100 rounded-xl px-3 py-2.5">
                    <RotateCcw className="w-4 h-4" /> شروع دوباره
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
        {/* Stepper: free navigation; amber marks show steps that still have missing items */}
        <nav className="max-w-7xl mx-auto px-4 pb-3 overflow-x-auto [scrollbar-width:none]">
          <ol ref={stepperRef} className="flex items-center gap-1 min-w-max">
            {visible.map((i, at) => {
              const s = STEPS[i];
              const open = i < STEP.publish ? issuesOf(i).length : 0;
              const bad = open > 0 && revealErrors;
              return (
                <li key={s.title} className="flex items-center gap-1">
                  <button
                    onClick={() => goStep(i)}
                    className={`flex items-center gap-2 rounded-full pl-3 pr-1 py-1 text-xs font-bold transition ${i === step ? 'btn-ad text-white' : bad ? 'text-rose-600 hover:bg-rose-50' : 'text-slate-600 hover:bg-white/70'}`}
                  >
                    <span className={`relative w-6 h-6 rounded-full flex items-center justify-center ${i === step ? 'bg-white/25' : bad ? 'bg-rose-100' : 'bg-white/80 border border-slate-200'}`}>
                      {(at + 1).toLocaleString('fa-IR')}
                      {open > 0 && <span className={`absolute -top-0.5 -left-0.5 w-2.5 h-2.5 rounded-full border-2 border-white ${bad ? 'bg-rose-500' : 'bg-amber-400'}`} />}
                    </span>
                    {s.title}
                  </button>
                  {at < visible.length - 1 && <span className="w-4 h-px bg-slate-300" />}
                </li>
              );
            })}
            <li className="pr-2">
              <button
                onClick={() => {
                  local.set(SIMPLE_KEY, simple ? 'no' : 'yes');
                  setSimple(!simple);
                }}
                aria-pressed={!simple}
                title="نسخه انگلیسی، چند لینک و کارشناس‌ها، ثبت حضور در غرفه"
                className="rounded-full border border-dashed border-slate-400 px-3 py-1.5 text-xs font-bold text-slate-600 whitespace-nowrap"
              >
                {simple ? 'نمایش امکانات پیشرفته' : 'حالت ساده'}
              </button>
            </li>
          </ol>
        </nav>
      </header>

      <div className="max-w-7xl mx-auto px-4 py-6 md:grid md:grid-cols-[minmax(0,1fr)_320px] lg:grid-cols-[minmax(0,1fr)_400px] md:gap-6 lg:gap-8">
        {/* Form */}
        <main className="space-y-4 pb-28 md:pb-8 min-w-0">
          {restorable && (
            <div className="rounded-2xl bg-(color:--ad-ink)/10 border border-(color:--ad-ink)/25 p-4 flex flex-wrap items-center gap-3">
              <History className="w-5 h-5 text-(color:--ad-ink)" />
              <p className="text-sm text-(color:--ad-ink) flex-1 min-w-[200px]">
                تغییرات ذخیره‌نشده‌ای از {new Date(restorable.savedAt).toLocaleString('fa-IR', { dateStyle: 'medium', timeStyle: 'short' })} روی این دستگاه پیدا شد.
              </p>
              <button
                onClick={() => {
                  setConfig(restorable.config);
                  setRestorable(null);
                }}
                className="rounded-xl btn-ad text-white text-xs font-bold px-3 py-2"
              >
                بازیابی
              </button>
              <button
                onClick={() => {
                  local.remove(localEditKey(record!.id));
                  setRestorable(null);
                }}
                className="rounded-xl border border-(color:--ad-ink)/40 text-(color:--ad-ink) text-xs font-bold px-3 py-2"
              >
                نادیده گرفتن
              </button>
            </div>
          )}

          {step === 0 && record && record.brief.at && !record.brief.seen && (
            <BriefSection id={record.id} brief={record.brief} config={config} onApply={setConfig} onChange={brief => setRecord(r => (r ? { ...r, brief } : r))} />
          )}
          {step === 0 && !record && <TemplatesSection compact onApply={setConfig} />}
          {step === 0 && <BasicsStep {...stepProps} slugState={slugState} setSlugState={setSlugState} />}
          {step === 1 && <TemplatesSection recordId={record?.id} onApply={setConfig} />}
          {step === 1 && <BrandStep {...stepProps} />}
          {step === 2 && <MediaStep {...stepProps} />}
          {step === 3 && <TextsStep {...stepProps} />}
          {step === 4 && <EventStep {...stepProps} />}
          {step === STEP.english && <EnglishStep {...stepProps} />}
          {step === STEP.guests && <GuestsStep {...stepProps} />}
          {step === STEP.follow && (record ? <FollowStep record={record} config={config} simple={simple} /> : <p className="glass rounded-3xl p-6 text-sm text-slate-600">بعد از واردکردن نام شرکت و ذخیره شدن دعوتنامه، فهرست مهمانان، پیامک‌ها و گزارش اینجاست.</p>)}
          {step === STEP.links && (
            <LinksStep recordId={record?.id} slug={config.slug} publishedSlug={record?.publishedSlug ?? ''} onEnsureSaved={async () => (await save(config))?.id ?? null} onPreview={onPreviewLink} />
          )}
          {step === STEP.publish && (
            <PublishStep
              config={config}
              record={record}
              issues={allIssues}
              revealErrors={revealErrors}
              justPublished={justPublished}
              publishing={publishing}
              error={publishError}
              isAdmin={isAdmin}
              onPublish={publish}
              onApply={setConfig}
              onRecord={patch => setRecord(r => (r ? { ...r, ...patch } : r))}
              onUnpublish={unpublish}
              onSaveForPreview={() => save(config)}
              onHide={key => update('hidden', { [key]: true })}
              goStep={goStep}
            />
          )}

          {stepPending.length > 0 && (
            <div className={`rounded-2xl border p-4 space-y-1.5 ${revealErrors ? 'bg-rose-50 border-rose-200 text-rose-700' : 'bg-amber-50 border-amber-200 text-amber-800'}`}>
              <p className="text-sm font-bold">{revealErrors ? 'برای انتشار، این موارد باید تکمیل یا پنهان شوند:' : 'موارد تکمیل‌نشده این مرحله:'}</p>
              {stepPending.map(e => (
                <p key={e.message} className="text-sm flex items-center gap-2">
                  <TriangleAlert className="w-4 h-4 shrink-0" />
                  {e.message}
                </p>
              ))}
              {!revealErrors && <p className="text-xs opacity-80 pt-1">اشکالی ندارد — همه چیز خودکار ذخیره می‌شود و می‌توانید بعداً تکمیل کنید. فقط هنگام انتشار نهایی باید کامل باشد.</p>}
            </div>
          )}

          {/* Navigation */}
          <div className="fixed md:static bottom-0 inset-x-0 z-20 bg-white/80 md:bg-transparent backdrop-blur-xl border-t md:border-0 border-white p-3 md:p-0 flex items-center gap-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
            <button
              onClick={() => goStep(visible[Math.max(0, position - 1)])}
              disabled={step === 0}
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl px-4 py-3 font-bold text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-40"
            >
              <ArrowRight className="w-4 h-4" /> قبلی
            </button>
            <button onClick={() => setShowPreview(true)} className="md:hidden inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl px-3 py-3 font-bold text-slate-700 bg-white border border-slate-300">
              <Eye className="w-4 h-4" /> پیش‌نمایش
            </button>
            <div className="flex-1" />
            {!isLast && (
              <button onClick={() => goStep(visible[position + 1])} className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl px-4 sm:px-6 py-3 font-black text-white btn-ad hover:brightness-110 shadow-lg shadow-(color:--ad-ink)/20">
                مرحله بعد <ArrowLeft className="w-4 h-4" />
              </button>
            )}
          </div>
        </main>

        {/* Live preview (tablet & desktop) */}
        <aside className="hidden md:block">
          <div className="sticky top-32">
            <PhoneFrame>
              <InvitationView config={config} embedded showMissing focus={focus} shareUrl={shareUrl} forcedLang={previewLang} guestName={step === STEP.guests ? 'جناب آقای نمونه' : ''} link={step === STEP.links ? previewLink.link : null} repCard={previewLink.t?.settings.repCard ?? true} showCompanyContact={previewLink.t?.settings.showCompanyContact ?? true} />
            </PhoneFrame>
            <p className="text-center text-xs text-slate-500 mt-3">پیش‌نمایش زنده — موارد ناقص با کادر قرمز مشخص شده‌اند</p>
          </div>
        </aside>
      </div>

      {showPreview && (
        <PreviewOverlay onClose={() => setShowPreview(false)}>
          <InvitationView config={config} embedded showMissing focus={focus} shareUrl={shareUrl} forcedLang={previewLang} guestName={step === STEP.guests ? 'جناب آقای نمونه' : ''} link={step === STEP.links ? previewLink.link : null} repCard={previewLink.t?.settings.repCard ?? true} showCompanyContact={previewLink.t?.settings.showCompanyContact ?? true} />
          <button onClick={() => setShowPreview(false)} className="absolute top-4 right-4 z-[200] inline-flex items-center gap-1.5 bg-white text-slate-900 rounded-full pl-4 pr-3 py-2 shadow-xl text-sm font-bold" aria-label="بستن پیش‌نمایش">
            <X className="w-5 h-5" /> بازگشت به ویرایش
          </button>
        </PreviewOverlay>
      )}

      {conflict && (
        <ConflictModal
          server={conflict}
          onLoadServer={async () => {
            // Keep this page's version in the history first, so nothing is lost by switching.
            if (record && dirty) await api.snapshot(record.id, config, record.revision);
            const latest = record ? await api.getRecord(record.id).catch(() => conflict) : conflict;
            if (record) local.remove(localEditKey(record.id));
            adopt(latest);
          }}
          onOverwrite={() => {
            setRecord(r => (r ? { ...r, revision: conflict.revision } : r));
            setConflict(null);
            save(config, true);
          }}
        />
      )}
      {manageOpen && record && <ManageModal id={record.id} manage={record.manage} activity={record.activity} onChange={r => setRecord(now => (now ? { ...now, ...r } : now))} onClose={() => setManageOpen(false)} />}
      {historyOpen && record && <HistoryModal id={record.id} hasPublished={!!record.publishedSlug} onClose={() => setHistoryOpen(false)} onRestored={adopt} beforeRestore={async () => {
        // The draft being replaced is kept in the history – including what was typed a second ago.
        if (dirty && !(await save(config))) throw new Error('تغییرات فعلی ذخیره نشد، پس بازگردانی انجام نشد. اتصال اینترنت را بررسی کنید.');
      }} />}
      {copyOpen && record && <DuplicateModal onClose={() => setCopyOpen(false)} onCopy={duplicate} />}
    </div>
  );
}

/** Full-screen live preview on phones. */
function PreviewOverlay({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  const dialog = useDialog<HTMLDivElement>(onClose);
  return (
    <div {...dialog} aria-label="پیش‌نمایش" className="no-invert fixed inset-0 z-50 bg-slate-950 md:hidden outline-none">
      {children}
    </div>
  );
}

function SaveIndicator({ state, error, lastSaved, onSave }: { state: SaveState; error: string; lastSaved: Date | null; onSave: () => void }) {
  const time = lastSaved?.toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit' });
  return (
    <div className="flex items-center gap-2">
      <span className="hidden sm:inline text-[11px] font-bold">
        {state === 'saving' && (
          <span className="inline-flex items-center gap-1 text-slate-500">
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> در حال ذخیره…
          </span>
        )}
        {state === 'saved' && (
          <span className="inline-flex items-center gap-1 text-emerald-600">
            <CircleCheck className="w-3.5 h-3.5" /> ذخیره شد {time && `(${time})`}
          </span>
        )}
        {state === 'dirty' && <span className="text-amber-600">تغییرات ذخیره نشده</span>}
        {state === 'error' && (
          <span className="inline-flex items-center gap-1 text-rose-600" title={error}>
            <CloudOff className="w-3.5 h-3.5" /> ذخیره نشد
          </span>
        )}
      </span>
      <button
        onClick={onSave}
        disabled={state === 'saving'}
        className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-2 text-xs font-black transition disabled:opacity-60 ${state === 'dirty' || state === 'error' || state === 'idle' ? 'btn-ink hover:opacity-90' : 'bg-slate-100 text-slate-600'}`}
        title={error || 'ذخیره پیش‌نویس روی سرور'}
      >
        <Save className="w-4 h-4" /> ذخیره
      </button>
    </div>
  );
}

function PhoneFrame({ children }: { children: React.ReactNode }) {
  return (
    <div className="no-invert mx-auto w-full max-w-[360px] h-[min(740px,calc(100dvh-11rem))] rounded-[2.75rem] border-[10px] border-slate-900 bg-slate-900 shadow-2xl overflow-hidden relative">
      <div className="absolute top-2 left-1/2 -translate-x-1/2 w-24 h-5 bg-slate-900 rounded-full z-[300]" />
      <div className="w-full h-full rounded-[2rem] overflow-hidden relative">{children}</div>
    </div>
  );
}

function CenteredMessage({ title, text, retry }: { title: string; text: string; retry?: boolean }) {
  return (
    <div className="min-h-[100dvh] flex flex-col items-center justify-center gap-3 admin-bg p-6 text-center">
      <p className="text-2xl font-black text-slate-900">{title}</p>
      <p className="text-slate-500">{text}</p>
      <div className="flex gap-3 mt-3">
        {retry && (
          <button onClick={() => window.location.reload()} className="rounded-xl btn-ad text-white font-bold px-4 py-2">
            تلاش دوباره
          </button>
        )}
        <a href={route()} className="rounded-xl border border-slate-300 font-bold px-4 py-2 text-slate-700">
          صفحه اصلی
        </a>
      </div>
    </div>
  );
}

function CopyButton({ text, label = 'کپی' }: { text: string; label?: string }) {
  const c = useCopy();
  return (
    <button type="button" onClick={() => c.copy(text)} className="shrink-0 inline-flex items-center gap-1.5 rounded-xl btn-ink text-xs font-bold px-3 py-2.5 hover:bg-slate-700">
      {c.copied() ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
      {c.label(label)}
    </button>
  );
}

function downloadText(filename: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

type FollowTab = 'guests' | 'answers' | 'messages' | 'booth' | 'report';

/** Everything after the design: who is invited, what they answered, messages, the booth, the numbers. */
function FollowStep({ record, config, simple }: { record: RecordInfo; config: InvitationConfig; simple: boolean }) {
  const [tab, setTab] = useState<FollowTab>('guests');
  const tabs: [FollowTab, string][] = [
    ['guests', 'فهرست مهمانان'],
    ['answers', 'پاسخ‌ها'],
    ['messages', 'پیامک‌ها'],
    ...(simple ? [] : [['booth', 'ثبت حضور در غرفه'] as [FollowTab, string]]),
    ['report', 'گزارش'],
  ];
  const current = tabs.some(([t]) => t === tab) ? tab : 'guests';
  return (
    <>
      <nav className="flex gap-1 overflow-x-auto" aria-label="بخش‌های پیگیری">
        {tabs.map(([t, label]) => (
          <button key={t} aria-current={current === t ? 'page' : undefined} onClick={() => setTab(t)} className={`rounded-xl px-4 py-2 text-sm font-bold whitespace-nowrap ${current === t ? 'btn-ad text-white' : 'glass text-slate-600'}`}>
            {label}
          </button>
        ))}
      </nav>
      {current === 'guests' && (
        <>
          <GuestList recordId={record.id} config={config} publishedSlug={record.publishedSlug} />
          {!simple && <PersonalLinks baseUrl={config.slug ? inviteUrl(record.publishedSlug || config.slug) : ''} published={!!record.publishedSlug} />}
        </>
      )}
      {current === 'answers' && (config.rsvp.enabled ? <RsvpList id={record.id} slug={config.slug} /> : <p className="glass rounded-3xl p-6 text-sm text-slate-600">فرم اعلام حضور خاموش است. آن را در مرحله «فرم حضور و پایان» روشن کنید.</p>)}
      {current === 'messages' && (
        <>
          <AutoMessages recordId={record.id} rsvpEnabled={config.rsvp.enabled} />
          <NotifySection recordId={record.id} rsvpEnabled={config.rsvp.enabled} trackingHint="در حالت «چند لینک»، اعلام حضور به کارشناسی که لینکش اعتبار را گرفته، روی شماره موبایل یا واتس‌اپ او پیامک می‌شود." />
        </>
      )}
      {current === 'booth' && <CheckinSection recordId={record.id} rsvpEnabled={config.rsvp.enabled} />}
      {current === 'report' && (
        <>
          <Section title="گزارش نهایی" description="بازدید، پاسخ‌ها، حضور در غرفه و نظر مهمانان در یک صفحه مرتب؛ برای کارفرما چاپ یا PDF کنید.">
            <a href={reportUrl(record.id)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-2 rounded-xl btn-ad text-white text-sm font-bold px-4 py-2.5">
              <Download className="w-4 h-4" /> باز کردن گزارش (PDF)
            </a>
          </Section>
          {record.publishedSlug && <ReportSection id={record.id} config={config} />}
        </>
      )}
    </>
  );
}

function PublishStep({
  config,
  record,
  issues,
  revealErrors,
  justPublished,
  publishing,
  error,
  onPublish,
  onUnpublish,
  onSaveForPreview,
  onHide,
  goStep,
  isAdmin,
  onApply,
  onRecord,
}: {
  config: InvitationConfig;
  record: RecordInfo | null;
  issues: Issue[];
  revealErrors: boolean;
  justPublished: boolean;
  publishing: boolean;
  error: string;
  onPublish: (skipApproval?: boolean) => void;
  onUnpublish: () => void;
  onSaveForPreview: () => Promise<RecordInfo | null>;
  onHide: (key: NonNullable<Issue['item']>) => void;
  goStep: (i: number) => void;
  isAdmin: boolean;
  onApply: (fn: (c: InvitationConfig) => InvitationConfig) => void;
  onRecord: (patch: Partial<RecordInfo>) => void;
}) {
  const [qr, setQr] = useState('');
  const liveSlug = record?.publishedSlug || '';
  const url = liveSlug ? inviteUrl(liveSlug) : '';
  const qrColor = ensureContrast(config.theme.primary, '#ffffff', 7);
  const [busyPreview, setBusyPreview] = useState(false);

  useEffect(() => {
    if (!url) return setQr('');
    let cancelled = false;
    import('qrcode')
      .then(QR => QR.toDataURL(url, { width: 640, margin: 2, color: { dark: qrColor, light: '#ffffff' }, errorCorrectionLevel: 'M' }))
      .then(d => !cancelled && setQr(d))
      .catch(() => setQr(''));
    return () => {
      cancelled = true;
    };
  }, [url, qrColor]);

  const preview = record ? previewUrl(record.id, record.previewToken) : '';
  const edit = record?.editToken ? editUrl(record.id, record.editToken) : '';

  const approved = !!record?.approved;
  const waiting = !!record?.manage.requireApproval && !approved;

  return (
    <>
      {/* Client preview – available at any stage */}
      <Section title="لینک‌های کارفرما" description="یکی از این لینک‌ها را برای کارفرما بفرستید؛ مهمانان هرگز این صفحه‌ها را نمی‌بینند.">
        {record ? (
          <ClientLinks
            id={record.id}
            clientToken={record.clientToken}
            previewToken={record.previewToken}
            stage={record.manage.stage}
            company={config.company.name}
            onTokens={onRecord}
            onStage={stage => api.saveManage(record.id, { stage }).then(onRecord).catch(() => {})}
          />
        ) : (
          <button
            type="button"
            disabled={busyPreview}
            onClick={async () => {
              setBusyPreview(true);
              await onSaveForPreview();
              setBusyPreview(false);
            }}
            className="inline-flex items-center gap-2 rounded-xl btn-ink text-sm font-bold px-4 py-2.5 disabled:opacity-60"
          >
            {busyPreview ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} ذخیره و ساخت لینک‌ها
          </button>
        )}
      </Section>

      {record && record.brief.at && <BriefSection id={record.id} brief={record.brief} config={config} onApply={onApply} onChange={brief => onRecord({ brief })} />}
      {record && <FeedbackSection id={record.id} feedback={record.feedback} revision={record.revision} onChange={feedback => {
        onRecord({ feedback });
        api.getRecord(record.id).then(r => onRecord({ approved: r.approved })).catch(() => {});
      }} goStep={goStep} />}

      {liveSlug && (
        <Section title={justPublished ? 'دعوتنامه منتشر شد 🎉' : 'لینک مهمانان'} description="این لینک را برای مهمانان ارسال کنید یا کد QR را روی کارت‌های چاپی قرار دهید.">
          <div className="flex flex-wrap gap-2">
            <input dir="ltr" readOnly value={url} className="flex-1 min-w-[200px] rounded-xl border border-slate-300 bg-slate-50 px-3 py-2.5 text-sm font-mono" onFocus={e => e.target.select()} />
            <CopyButton text={url} label="کپی لینک" />
            <a href={url} target="_blank" rel="noreferrer" className="shrink-0 inline-flex items-center gap-1.5 rounded-xl border border-slate-300 text-xs font-bold px-3 py-2.5 hover:bg-slate-50">
              <ExternalLink className="w-4 h-4" /> مشاهده
            </a>
          </div>
          {qr && (
            <div className="flex flex-col sm:flex-row items-center gap-4 bg-slate-50 rounded-2xl p-4">
              <img src={qr} alt="QR" className="w-40 h-40 rounded-xl bg-white" />
              <div className="space-y-2 text-center sm:text-right">
                <p className="font-bold text-sm">کد QR دعوتنامه</p>
                <p className="text-xs text-slate-500 leading-relaxed">برای چاپ روی کارت ویزیت، بنر یا دعوتنامه کاغذی.</p>
                <a href={qr} download={`invite-${liveSlug}-qr.png`} className="inline-flex items-center gap-1.5 rounded-xl btn-ink text-xs font-bold px-3 py-2.5">
                  <Download className="w-4 h-4" /> دانلود QR
                </a>
              </div>
            </div>
          )}
          <button type="button" onClick={onUnpublish} className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-500 hover:text-rose-600">
            <EyeOff className="w-4 h-4" /> لغو انتشار (خارج کردن از دسترس مهمانان)
          </button>
        </Section>
      )}

      {edit && (
        <div className="rounded-2xl bg-amber-50 border border-amber-200 p-4 space-y-2">
          <p className="font-bold text-amber-800 text-sm flex items-center gap-2">
            <TriangleAlert className="w-4 h-4" /> لینک ویرایش (محرمانه)
          </p>
          <p className="text-xs text-amber-700 leading-relaxed">با این لینک می‌توانید از هر دستگاهی ادامه دهید. هر کس آن را داشته باشد می‌تواند دعوتنامه را ویرایش یا حذف کند. اگر گمش کنید، مدیر می‌تواند لینک جدید صادر کند.</p>
          <div className="flex flex-wrap gap-2">
            <input dir="ltr" readOnly value={edit} className="flex-1 min-w-[200px] rounded-xl border border-amber-200 bg-white px-3 py-2.5 text-xs font-mono" onFocus={e => e.target.select()} />
            <CopyButton text={edit} />
            <button
              type="button"
              onClick={() =>
                downloadText(
                  `invite-${config.slug || record!.id}.txt`,
                  `دعوتنامه ${config.company.name} - ${config.event.title}\n\n${url ? `لینک مهمانان:\n${url}\n\n` : ''}صفحه کارفرما:\n${clientUrl(record!.id, record!.clientToken)}\n\nپیش‌نمایش:\n${preview}\n\nلینک ویرایش (محرمانه):\n${edit}\n`,
                )
              }
              className="shrink-0 inline-flex items-center gap-1.5 rounded-xl border border-amber-300 text-amber-900 text-xs font-bold px-3 py-2.5 hover:bg-amber-100"
            >
              <Download className="w-4 h-4" /> ذخیره در فایل
            </button>
          </div>
        </div>
      )}

      {/* Publish */}
      {(!liveSlug || record?.status === 'changed') && (
        <Section
          title={liveSlug ? 'انتشار تغییرات' : 'انتشار نهایی'}
          description={liveSlug ? 'تغییراتی که بعد از انتشار داده‌اید هنوز برای مهمانان نمایش داده نمی‌شود.' : 'پس از انتشار، دعوتنامه از طریق لینک اختصاصی برای مهمانان در دسترس خواهد بود.'}
        >
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm bg-slate-50 rounded-2xl p-4">
            <dt className="text-slate-500">شرکت</dt>
            <dd className="font-bold break-words">{config.company.name || '—'}</dd>
            <dt className="text-slate-500">نمایشگاه</dt>
            <dd className="font-bold break-words">{config.event.title || '—'}</dd>
            <dt className="text-slate-500">لینک</dt>
            <dd dir="ltr" className="font-mono text-xs text-right self-center break-all">
              {config.slug ? inviteUrl(config.slug) : '—'}
            </dd>
          </dl>

          {issues.length > 0 ? (
            <div className={`rounded-2xl border p-4 space-y-2 ${revealErrors ? 'bg-rose-50 border-rose-300' : 'bg-amber-50 border-amber-200'}`}>
              <p className={`text-sm font-black ${revealErrors ? 'text-rose-800' : 'text-amber-900'}`}>
                {issues.length.toLocaleString('fa-IR')} مورد هنوز کامل نیست. هر مورد را تکمیل کنید، یا اگر فعلاً نباید نمایش داده شود «پنهان کن» را بزنید:
              </p>
              {issues.map(p => (
                <div key={p.message} className={`flex flex-wrap items-center gap-2 text-sm ${revealErrors ? 'text-rose-700' : 'text-amber-800'}`}>
                  <TriangleAlert className="w-4 h-4 shrink-0" />
                  <span className="flex-1 min-w-[160px]">{p.message}</span>
                  <button type="button" onClick={() => goStep(p.step)} className="text-xs font-bold underline whitespace-nowrap">
                    تکمیل در «{STEPS[p.step].title}»
                  </button>
                  {p.item && p.item !== 'calendar' && (
                    <button type="button" onClick={() => onHide(p.item!)} className="text-xs font-bold rounded-lg border border-current px-2 py-0.5 whitespace-nowrap">
                      پنهان کن
                    </button>
                  )}
                  {p.item === 'calendar' && (
                    <button type="button" onClick={() => onHide('calendar')} className="text-xs font-bold rounded-lg border border-current px-2 py-0.5 whitespace-nowrap">
                      دکمه‌های تقویم را پنهان کن
                    </button>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p className="text-sm text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-2xl p-3 flex items-center gap-2">
              <CircleCheck className="w-4 h-4" /> همه موارد کامل است.
            </p>
          )}
          {error && issues.length === 0 && <div className="rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-sm p-4 whitespace-pre-line">{error}</div>}
          {error && issues.length > 0 && revealErrors && <p className="text-sm font-bold text-rose-700">{error}</p>}

          {Object.values(config.hidden).some(Boolean) && (
            <p className="text-xs text-slate-500 leading-relaxed">
              موارد پنهان:{' '}
              {Object.entries(config.hidden)
                .filter(([, v]) => v)
                .map(([k]) => ITEMS[k as keyof typeof ITEMS]?.label)
                .filter(Boolean)
                .join('، ')}
            </p>
          )}

          {record && approved && (
            <p className="text-sm text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-2xl p-3 flex items-center gap-2">
              <CircleCheck className="w-4 h-4" /> کارفرما همین نسخه را تأیید کرده است.
            </p>
          )}
          {record && !approved && record.feedback.some(f => f.approved) && (
            <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-2xl p-3 flex items-center gap-2">
              <TriangleAlert className="w-4 h-4 shrink-0" /> بعد از تأیید کارفرما، دعوتنامه تغییر کرده یا نظر تازه‌ای رسیده است.
            </p>
          )}
          {waiting && (
            <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-2xl p-3 space-y-2">
              <p>انتشار این دعوتنامه به تأیید کارفرما نیاز دارد. لینک بالا را بفرستید تا همین نسخه را تأیید کند.</p>
              {isAdmin && (
                <button type="button" disabled={publishing} onClick={() => confirm('بدون تأیید کارفرما منتشر شود؟ این کار در فهرست کارهای انجام‌شده ثبت می‌شود.') && onPublish(true)} className="font-bold underline">
                  انتشار بدون تأیید (فقط مدیر)
                </button>
              )}
            </div>
          )}
          <button
            onClick={() => onPublish()}
            disabled={publishing || waiting}
            className="w-full inline-flex items-center justify-center gap-2 rounded-2xl btn-ad hover:brightness-110 disabled:opacity-60 text-white font-black py-4 shadow-lg shadow-(color:--ad-ink)/20"
          >
            {publishing ? <Loader2 className="w-5 h-5 animate-spin" /> : <Rocket className="w-5 h-5" />}
            {liveSlug ? 'انتشار تغییرات برای مهمانان' : 'انتشار نهایی و دریافت لینک'}
          </button>
        </Section>
      )}
    </>
  );
}

/** Monitoring dashboard for a published invitation (overall, or per link/rep/channel when tracking is on). */
function ReportSection({ id, config }: { id: string; config: InvitationConfig }) {
  const [data, setData] = useState<{ stats: Stats; tracking: Tracking } | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    setError('');
    Promise.all([api.stats(id), api.tracking(id)])
      .then(([stats, tracking]) => setData({ stats, tracking: tracking.value }))
      .catch(e => setError((e as Error).message));
  }, [id]);
  useEffect(load, [load]);
  if (!data) return error ? <LoadFailed message={`آمار بارگذاری نشد: ${error}`} onRetry={load} /> : null;
  return (
    <Section
      title={data.tracking.settings.enabled ? 'داشبورد پایش لینک‌ها' : 'آمار بازدید'}
      description="فقط شمارش کلی ثبت می‌شود؛ هیچ اطلاعات شخصی یا IP مهمانان ذخیره نمی‌شود."
    >
      <Dashboard
        stats={data.stats}
        links={data.tracking.links}
        reps={data.tracking.reps}
        trackingEnabled={data.tracking.settings.enabled}
        eventDates={{ start: config.event.startDate, end: config.event.endDate }}
      />
    </Section>
  );
}
