import type React from 'react';
import { useEffect, useState } from 'react';
import { Printer, Star } from 'lucide-react';
import { api, ApiError, getMyInvitations, setEditAuth, type Report } from '../lib/api';
import { decodeSafe } from '../lib/browser';
import { asset } from '../lib/paths';
import { hideSplash } from '../lib/splash';
import { session } from '../lib/storage';
import { ensureContrast } from '../shared/color';

const fa = (n: number) => n.toLocaleString('fa-IR');
const pct = (a: number, b: number) => (b ? `${Math.round((a / b) * 100).toLocaleString('fa-IR')}٪` : '—');
const day = (iso: string) => (iso ? new Date(`${iso}T12:00:00Z`).toLocaleDateString('fa-IR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }) : 'مشخص نشده');

/** Printable result of an invitation ("save as PDF" in the print dialog), for the studio and the client. */
export default function ReportPage({ id }: { id: string }) {
  const [r, setR] = useState<Report | null>(null);
  const [error, setError] = useState('');
  const [people, setPeople] = useState(false);
  const token = decodeSafe(window.location.hash.slice(1));
  useEffect(() => {
    if (!token) {
      // Opened from the builder: with that page's edit link, or as a signed-in member.
      const edit = session.get(`expo-invite-token:${id}`) || getMyInvitations().find(i => i.id === id)?.editToken;
      setEditAuth(edit ? { id, token: edit } : null);
    }
    api
      .report(id, token)
      .then(d => {
        setR(d);
        document.title = `گزارش ${d.company} — ${d.event}`; // (also the suggested file name)
        document.body.style.backgroundColor = '#e2e8f0';
      })
      .catch(e => setError(e instanceof ApiError && e.status ? e.message : 'ارتباط برقرار نشد؛ اینترنت را بررسی کنید.'))
      .finally(hideSplash);
  }, [id, token]);

  if (error) return <div className="min-h-[100dvh] flex items-center justify-center bg-slate-900 text-white p-6 text-center font-bold">{error}</div>;
  if (!r) return null;
  const ink = ensureContrast(r.theme.primary, '#ffffff', 4.5);
  const n = (k: string) => r.totals[k] ?? 0;
  const rated = r.survey.length;
  const average = rated ? r.survey.reduce((s, a) => s + a.rating, 0) / rated : 0;
  const Table = ({ head, rows }: { head: string[]; rows: (string | number)[][] }) => (
    <table className="w-full text-sm border-collapse">
      <thead>
        <tr>{head.map(h => <th key={h} className="text-right text-xs text-slate-500 border-b border-slate-300 py-1.5 px-2">{h}</th>)}</tr>
      </thead>
      <tbody>
        {rows.map((row, i) => (
          <tr key={i} className="break-inside-avoid">{row.map((c, j) => <td key={j} className="border-b border-slate-200 py-1.5 px-2 break-words">{typeof c === 'number' ? fa(c) : c}</td>)}</tr>
        ))}
      </tbody>
    </table>
  );
  const Block = ({ title, children }: { title: string; children: React.ReactNode }) => (
    <section className="space-y-2">
      <h2 className="font-black text-lg break-after-avoid" style={{ color: ink }}>{title}</h2>
      {children}
    </section>
  );
  const byDay = Object.entries(r.rsvp.byDay).sort(([a], [b]) => (a || '9').localeCompare(b || '9'));
  const viewDays = Object.entries(r.days).filter(([, d]) => d.view).sort(([a], [b]) => a.localeCompare(b));
  const acts = ([['دیدن زمان و مکان', n('details')], ['ثبت در تقویم', n('gcal') + n('ics')], ['مسیریابی', n('map')], ['نقشه غرفه', n('boothMap')], ['تماس با شرکت', n('contact') + n('vcard')], ['اشتراک‌گذاری', n('share')], ['دریافت کاتالوگ', n('catalog')]] as [string, number][]).filter(([, v]) => v > 0);
  return (
    <div className="min-h-[100dvh] bg-slate-200 print:bg-white text-slate-900 p-4 print:p-0" dir="rtl">
      <style>{'@page{size:A4;margin:14mm}@media print{body{background:#fff!important}}'}</style>
      <div className="print:hidden max-w-3xl mx-auto mb-3 flex flex-wrap items-center gap-3">
        <button onClick={() => window.print()} className="inline-flex items-center gap-2 rounded-xl bg-slate-900 text-white font-bold px-4 py-2.5 text-sm">
          <Printer className="w-4 h-4" /> چاپ یا ذخیره PDF
        </button>
        <label className="text-sm font-bold flex items-center gap-2">
          <input type="checkbox" checked={people} onChange={e => setPeople(e.target.checked)} /> همراه با فهرست حاضران
        </label>
        <span className="text-xs text-slate-600">برای PDF، در پنجره چاپ «Save as PDF» را انتخاب کنید.</span>
      </div>
      <main className="max-w-3xl mx-auto bg-white rounded-3xl print:rounded-none p-6 sm:p-10 print:p-0 space-y-8">
        <header className="flex flex-wrap items-center gap-4 border-b-4 pb-5" style={{ borderColor: ink }}>
          {r.logo && <img src={asset(r.logo)} alt="" className="h-16 max-w-48 object-contain" />}
          <div className="flex-1 min-w-56">
            <h1 className="text-2xl font-black">گزارش دعوتنامه {r.company}</h1>
            <p className="text-sm text-slate-600">{[r.event, r.dateLabel, r.location, r.booth].filter(Boolean).join('، ')}</p>
          </div>
          <p className="text-xs text-slate-500">تاریخ گزارش: {new Date(r.at).toLocaleDateString('fa-IR')}</p>
        </header>

        <dl className="grid grid-cols-2 sm:grid-cols-4 print:grid-cols-4 gap-x-6 gap-y-4">
          {([
            ['بازدید دعوتنامه', n('view')],
            ['بازدیدکننده یکتا', n('unique')],
            ['اعلام حضور', r.rsvp.answers],
            ['مجموع نفرات', r.rsvp.people],
            ...(r.checkin ? [['حاضر در غرفه', r.visits.total]] : []),
            ...(r.rsvp.declined ? [['نمی‌آیند', r.rsvp.declined]] : []),
          ] as [string, number][]).map(([label, v]) => (
            <div key={label}>
              <dt className="text-xs text-slate-500">{label}</dt>
              <dd className="text-3xl font-black" style={{ color: ink }}>{fa(v)}</dd>
            </div>
          ))}
        </dl>

        {r.guests.total > 0 && (
          <Block title="فهرست دعوت‌شدگان">
            <Table
              head={['مرحله', 'تعداد', 'از کل']}
              rows={([['دعوت‌شده', r.guests.total], ['پیام ارسال‌شده', r.guests.sent], ['دعوتنامه را باز کرده', r.guests.opened], ['می‌آید', r.guests.yes], ['نمی‌آید', r.guests.no]] as [string, number][]).map(([l, v]) => [l, v, pct(v, r.guests.total)])}
            />
          </Block>
        )}
        {byDay.length > 0 && (
          <Block title="اعلام حضور به تفکیک روز">
            <Table head={['روز', 'نفر']} rows={byDay.map(([d, c]) => [day(d), c])} />
          </Block>
        )}
        {acts.length > 0 && (
          <Block title="کارهای بازدیدکنندگان">
            <Table head={['کار', 'دفعات']} rows={acts} />
          </Block>
        )}
        {r.checkin && r.visits.total > 0 && (
          <Block title="حضور در غرفه">
            <p className="text-sm leading-relaxed">
              {fa(r.visits.total)} مهمان ({fa(r.visits.people)} نفر) به غرفه آمدند؛ {fa(r.visits.walkIn)} مهمان بدون اعلام قبلی.
            </p>
          </Block>
        )}
        {r.reps.length > 0 && (
          <Block title="کارشناس‌ها">
            <Table head={['کارشناس', 'اعلام حضور', 'حاضر در غرفه']} rows={r.reps.map(p => [p.name, p.answers, p.visits])} />
          </Block>
        )}
        {rated > 0 && (
          <Block title="نظر مهمانان">
            <p className="text-sm flex items-center gap-1.5">
              <Star className="w-4 h-4 text-amber-500" fill="currentColor" /> میانگین {average.toLocaleString('fa-IR', { maximumFractionDigits: 1 })} از ۵ ({fa(rated)} نظر)
            </p>
            <ul className="space-y-1.5 text-sm">
              {r.survey.filter(a => a.comment).slice(0, 30).map(a => (
                <li key={a.id} className="break-inside-avoid border-b border-slate-200 pb-1.5 leading-relaxed">{a.comment} <span className="text-xs text-slate-500">{a.name && `${a.name}، `}{fa(a.rating)} از ۵</span></li>
              ))}
            </ul>
          </Block>
        )}
        {viewDays.length > 0 && (
          <Block title="بازدید روزانه">
            <Table head={['روز', 'بازدید', 'اعلام حضور']} rows={viewDays.map(([d, c]) => [day(d), c.view ?? 0, c.rsvp ?? 0])} />
          </Block>
        )}
        {people && r.people.length > 0 && (
          <Block title="فهرست حاضران">
            <Table head={['نام', 'شرکت', 'تماس', 'روز', 'نفر', ...(r.checkin ? ['غرفه'] : [])]} rows={r.people.map(p => [p.name, p.org, p.phone, p.day ? day(p.day) : '', p.count, ...(r.checkin ? [p.visited ? 'آمد' : ''] : [])])} />
          </Block>
        )}
      </main>
    </div>
  );
}
