import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import { CircleCheck, Download, ExternalLink, Eye, FileText, Loader2 } from 'lucide-react';
import { api, ApiError, setClientAuth, type ClientView, type Rsvp } from '../lib/api';
import { decodeSafe } from '../lib/browser';
import { asset, inviteUrl, previewUrl, reportUrl } from '../lib/paths';
import { hideSplash } from '../lib/splash';
import { local } from '../lib/storage';
import { ColorModeToggle, useAdminTheme } from '../lib/adminTheme';
import { Conversation } from '../lib/Conversation';
import { BriefForm } from '../builder/project';
import { guestCsv, GuestImport, GuestTable } from '../builder/guests';
import { downloadFile, RsvpTable } from '../builder/panels';
import { jalaliLabel } from '../builder/JalaliDatePicker';
import { LoadFailed } from '../builder/liveSettings';
import { Section } from '../builder/ui';
import type { GuestView } from '../shared/guests';
import { stageOf } from '../shared/project';

type Tab = 'work' | 'info' | 'guests';

/** The client's own page: where the work stands, their information and comments, their guests, the report. */
export default function ClientPage({ id }: { id: string }) {
  const token = decodeSafe(window.location.hash.slice(1));
  const [v, setV] = useState<ClientView | null>(null);
  const [error, setError] = useState<{ gone: boolean; text: string } | null>(null);
  const [tab, setTab] = useState<Tab>('work');
  const { style } = useAdminTheme(v?.theme ?? null);
  const load = useCallback(() => {
    api
      .client(id, token)
      .then(r => {
        setV(r);
        setError(null);
        document.title = `دعوتنامه ${r.company || ''}`.trim();
      })
      .catch(e => setError({ gone: e instanceof ApiError && e.status === 404, text: (e as Error).message }))
      .finally(hideSplash);
  }, [id, token]);
  useEffect(() => {
    setClientAuth({ id, token });
    load();
    // New replies and changes show up when the client comes back to this tab.
    const onFocus = () => !document.hidden && load();
    document.addEventListener('visibilitychange', onFocus);
    return () => {
      document.removeEventListener('visibilitychange', onFocus);
      setClientAuth(null);
    };
  }, [id, token, load]);

  if (!v) {
    return (
      <div className="min-h-[100dvh] flex flex-col items-center justify-center gap-3 bg-slate-900 text-white p-6 text-center">
        {error ? <><p className="text-xl font-black">{error.gone ? 'این صفحه در دسترس نیست' : 'ارتباط برقرار نشد'}</p><p className="text-slate-400">{error.text}</p>{!error.gone && <button onClick={load} className="rounded-xl bg-white text-slate-900 font-bold px-5 py-2.5">تلاش دوباره</button>}</> : <Loader2 className="w-8 h-8 animate-spin" />}
      </div>
    );
  }
  const stage = stageOf(v.stage);
  const tabs: [Tab, string][] = [['work', 'وضعیت و نظرها'], ['info', 'ارسال اطلاعات'], ...(v.can.guests ? [['guests', 'مهمانان'] as [Tab, string]] : [])];
  return (
    <div className="min-h-[100dvh] admin-bg text-slate-900" style={style}>
      <header className="glass !border-x-0 !border-t-0">
        <div className="max-w-3xl mx-auto px-4 pt-4 space-y-3">
          <div className="flex items-center gap-3">
            {v.logo && <img src={asset(v.logo)} alt="" className="h-10 max-w-32 object-contain" />}
            <div className="flex-1 min-w-0">
              <h1 className="font-black truncate">{v.company || 'دعوتنامه شما'}</h1>
              <p className="text-xs text-slate-500 truncate">{v.event}</p>
            </div>
            <ColorModeToggle className="text-slate-600" />
          </div>
          <nav className="flex gap-1 overflow-x-auto pb-2">
            {tabs.map(([t, label]) => (
              <button key={t} aria-current={tab === t ? 'page' : undefined} onClick={() => setTab(t)} className={`rounded-xl px-4 py-2 text-sm font-bold whitespace-nowrap ${tab === t ? 'btn-ad text-white' : 'text-slate-600 hover:bg-white/60'}`}>{label}</button>
            ))}
          </nav>
        </div>
      </header>
      <main className="max-w-3xl mx-auto px-4 py-6 space-y-4">
        {tab === 'work' && (
          <>
            <Section title="وضعیت کار">
              <div className="flex flex-wrap items-center gap-2">
                <span className={`rounded-full px-3 py-1 text-sm font-bold ${stage.cls}`}>{stage.label}</span>
                {v.status === 'published' && <span className="rounded-full px-3 py-1 text-sm font-bold bg-emerald-500/20 text-emerald-600">منتشر شده</span>}
                {v.due && <span className="text-sm text-slate-600">مهلت تحویل: {jalaliLabel(v.due)}</span>}
              </div>
              {v.approved && <p className="text-sm font-bold text-emerald-700 flex items-center gap-1.5"><CircleCheck className="w-4 h-4" /> نسخه فعلی را تأیید کرده‌اید.</p>}
              {v.missing.length > 0 && (
                <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-2xl p-3 space-y-1">
                  <p className="font-bold">هنوز کامل نشده:</p>
                  <ul className="list-disc pr-5 space-y-0.5">{v.missing.map(m => <li key={m}>{m}</li>)}</ul>
                  <button onClick={() => setTab('info')} className="font-bold underline">ارسال اطلاعات</button>
                </div>
              )}
              <div className="flex flex-wrap gap-2">
                <a href={previewUrl(id, v.previewToken)} className="inline-flex items-center gap-1.5 rounded-xl btn-ad text-white text-sm font-bold px-4 py-2.5"><Eye className="w-4 h-4" /> دیدن نسخه فعلی و نظر یا تأیید</a>
                {v.slug && <a href={inviteUrl(v.slug)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 text-sm font-bold px-4 py-2.5"><ExternalLink className="w-4 h-4" /> دعوتنامه منتشرشده</a>}
                {v.can.report && <a href={reportUrl(id, token)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 text-sm font-bold px-4 py-2.5"><FileText className="w-4 h-4" /> گزارش (PDF)</a>}
              </div>
            </Section>
            <Section title="نظرهای شما">
              {!v.feedback.length && <p className="text-sm text-slate-500">هنوز نظری ثبت نکرده‌اید. نسخه فعلی را باز کنید و روی هر بخشی که باید عوض شود بزنید.</p>}
              <Conversation
                side="client"
                feedback={v.feedback}
                revision={v.revision}
                onReply={async (f, message) => {
                  const r = await api.replyAsClient(id, token, f.id, { name: local.get('feedback-name') || v.brief.name, message });
                  setV({ ...v, feedback: r.feedback });
                }}
              />
            </Section>
          </>
        )}
        {tab === 'info' && (
          <Section title="اطلاعات برای طراحی">
            <BriefForm brief={v.brief} onSend={async b => {
              const r = await api.sendBrief(id, token, b);
              setV({ ...v, brief: r.brief });
              load();
            }} />
          </Section>
        )}
        {tab === 'guests' && v.can.guests && <Guests id={id} token={token} slug={v.slug} />}
      </main>
    </div>
  );
}

function Guests({ id, token, slug }: { id: string; token: string; slug: string }): React.ReactNode {
  const [data, setData] = useState<{ guests: GuestView[]; rsvps: Rsvp[] } | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    api.clientGuests(id, token).then(d => (setData(d), setError(''))).catch(e => setError((e as Error).message));
  }, [id, token]);
  useEffect(load, [load]);
  if (!data) return error ? <LoadFailed message={error} onRetry={load} /> : null;
  return (
    <>
      <Section title="افزودن مهمان" description="فهرست مهمانان را وارد کنید؛ استودیو برای هر نفر دعوتنامه با نام خودش می‌فرستد.">
        <GuestImport
          onAdd={async rows => {
            const r = await api.addClientGuests(id, token, rows);
            setData(d => d && { ...d, guests: r.guests });
            return r;
          }}
        />
      </Section>
      <Section title="فهرست مهمانان">
        {error && <p role="alert" className="text-sm text-rose-600">{error}</p>}
        {data.guests.length > 0 && (
          <button onClick={() => downloadFile(`guests-${slug || id}.csv`, guestCsv(data.guests))} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 text-xs font-bold px-3 py-2.5"><Download className="w-4 h-4" /> دانلود اکسل (CSV)</button>
        )}
        <GuestTable
          guests={data.guests}
          onRemove={async g => {
            if (!confirm(`«${g.name}» از فهرست حذف شود؟`)) return;
            try {
              const r = await api.removeClientGuest(id, token, g.id);
              setData(d => d && { ...d, guests: r.guests });
            } catch (e) {
              setError((e as Error).message);
            }
          }}
        />
      </Section>
      <Section title="پاسخ‌های اعلام حضور"><RsvpTable list={data.rsvps} slug={slug} /></Section>
    </>
  );
}
