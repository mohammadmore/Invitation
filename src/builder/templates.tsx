import type React from 'react';
import { useEffect, useState } from 'react';
import { Save, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { LAYOUTS, type InvitationConfig } from '../shared/invitation';
import { applyTemplate, type StudioTemplate } from '../shared/project';
import { Section, Toggle } from './ui';

/** Miniature of a layout in the invitation's colours. */
export function LayoutThumb({ layout, theme }: { layout: string; theme: InvitationConfig['theme'] }) {
  const bar = (w: string, c = theme.primary): React.CSSProperties => ({ width: w, height: 4, borderRadius: 2, background: c });
  const night = layout === 'night';
  const card: React.CSSProperties = {
    background: night ? '#141a2b' : layout === 'formal' ? '#fffdf7' : '#fff',
    border: layout === 'formal' ? `3px double ${theme.accent}` : '1px solid #ffffff55',
    borderRadius: layout === 'formal' ? 2 : 6,
  };
  const Card = () => (
    <span style={card} className="w-full p-1.5 flex flex-col items-center gap-1">
      <i style={bar('60%')} />
      <i style={bar('80%', night ? '#94a3b8' : '#cbd5e1')} />
      <i style={bar('100%', theme.accent)} />
    </span>
  );
  return (
    <span aria-hidden className={`h-24 rounded-lg px-4 py-2 flex flex-col items-center gap-1.5 overflow-hidden ${layout === 'story' ? 'justify-end' : 'justify-center'}`} style={{ background: `linear-gradient(200deg, ${theme.primary}, ${theme.background} 70%)` }}>
      {layout === 'story' ? <><i style={bar('55%', '#fff')} /><i style={bar('75%', '#ffffffaa')} /><i style={bar('100%', theme.accent)} /></> : <Card />}
      {(layout === 'scroll' || night) && <Card />}
    </span>
  );
}

/** Designs the studio saved for reuse. */
export function TemplatesSection({ recordId, onApply, compact }: { recordId?: string; onApply: (fn: (c: InvitationConfig) => InvitationConfig) => void; compact?: boolean }) {
  const [list, setList] = useState<StudioTemplate[]>([]);
  const [allowed, setAllowed] = useState(false);
  const [texts, setTexts] = useState(false);
  const [name, setName] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => {
    // (not available to someone who only has an edit link)
    api.templates().then(t => (setList(t), setAllowed(true))).catch(() => {});
  }, []);
  const run = (job: Promise<StudioTemplate[]>, text: string) => job.then(t => (setList(t), setMsg({ ok: true, text }))).catch(e => setMsg({ ok: false, text: (e as Error).message }));
  if (!allowed || (compact && !list.length)) return null;
  return (
    <Section title="قالب‌های استودیو" description="ظاهر، ویدئو و موزیک یک دعوتنامه را ذخیره کنید و در کارهای بعدی با یک کلیک به کار ببرید. نام و اطلاعات شرکت در قالب ذخیره نمی‌شود.">
      {list.length > 0 && (
        <>
          <ul className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {list.map(t => (
              <li key={t.id} className="rounded-2xl border-2 border-slate-200 p-2 space-y-2">
                <LayoutThumb layout={t.config.layout} theme={t.config.theme} />
                <p className="text-sm font-bold truncate">{t.name}</p>
                <p className="text-[11px] text-slate-500">{[LAYOUTS.find(l => l.id === t.config.layout)?.label, t.by].filter(Boolean).join('، ')}</p>
                <div className="flex items-center gap-1">
                  <button type="button" onClick={() => (onApply(c => applyTemplate(c, t.config, texts)), setMsg({ ok: true, text: `قالب «${t.name}» اعمال شد. با دکمه برگرداندن بالای صفحه می‌توانید لغوش کنید.` }))} className="flex-1 rounded-xl btn-ad text-white text-xs font-bold py-2">
                    استفاده
                  </button>
                  <button type="button" onClick={() => confirm(`قالب «${t.name}» حذف شود؟ دعوتنامه‌هایی که با آن ساخته شده‌اند تغییر نمی‌کنند.`) && run(api.removeTemplate(t.id), 'قالب حذف شد.')} className="p-2 text-rose-600" aria-label={`حذف قالب ${t.name}`}>
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
          <Toggle checked={texts} onChange={setTexts} label="متن‌های قالب جایگزین متن‌های فعلی شود" />
        </>
      )}
      {recordId && !compact && (
        <form className="flex flex-wrap gap-2" onSubmit={e => (e.preventDefault(), name.trim() && run(api.saveTemplate(recordId, name.trim()), 'قالب ذخیره شد.').then(() => setName('')))}>
          <input value={name} onChange={e => setName(e.target.value)} maxLength={80} placeholder="نام قالب، مثلاً «صنعتی تیره»" aria-label="نام قالب" className="flex-1 min-w-48 rounded-xl border border-slate-300 bg-white px-3 py-2.5 text-sm outline-none focus:border-(color:--ad-ink)" />
          <button disabled={!name.trim()} className="inline-flex items-center gap-1.5 rounded-xl btn-ink text-xs font-bold px-4 py-2.5 disabled:opacity-50"><Save className="w-4 h-4" /> ذخیره این ظاهر به‌عنوان قالب</button>
        </form>
      )}
      {msg && <p role="status" className={`text-sm font-bold ${msg.ok ? 'text-emerald-700' : 'text-rose-600'}`}>{msg.text}</p>}
    </Section>
  );
}
