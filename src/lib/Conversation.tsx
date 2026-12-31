import type React from 'react';
import { useState } from 'react';
import { CircleCheck, FileText, MapPin, MessageSquare, X } from 'lucide-react';
import { UploadButton } from '../builder/ui';
import type { Attachment, Feedback } from '../shared/project';
import { PARTS } from '../shared/parts';
import { asset } from './paths';

const when = (iso: string) => new Date(iso).toLocaleString('fa-IR', { dateStyle: 'medium', timeStyle: 'short' });
const IMAGE = /\.(?:png|jpe?g|webp|gif|svg)$/i;

export function Files({ files, onRemove }: { files?: Attachment[]; onRemove?: (url: string) => void }) {
  if (!files?.length) return null;
  return (
    <ul className="flex flex-wrap gap-2">
      {files.map(f => (
        <li key={f.url} className="flex items-center gap-1 rounded-xl border border-slate-200 bg-white text-slate-800 text-xs font-bold">
          <a href={asset(f.url)} target="_blank" rel="noreferrer" download={IMAGE.test(f.url) ? undefined : f.name} className="flex items-center gap-1.5 p-1.5 max-w-56">
            {IMAGE.test(f.url) ? <img src={asset(f.url)} alt="" className="w-10 h-10 rounded-lg object-contain bg-slate-200" /> : <FileText className="w-5 h-5 shrink-0" />}
            <span className="truncate" dir="auto">{f.name}</span>
          </a>
          {onRemove && (
            <button type="button" onClick={() => onRemove(f.url)} className="p-1.5 text-rose-600" aria-label={`حذف ${f.name}`}>
              <X className="w-4 h-4" />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** Buttons to attach a picture or a document. */
export function AttachFiles({ files, onChange, max = 10 }: { files: Attachment[]; onChange: (f: Attachment[]) => void; max?: number }) {
  const add = (f: Attachment) => onChange([...files, f].slice(0, max));
  return (
    <div className="space-y-2">
      <Files files={files} onRemove={url => onChange(files.filter(f => f.url !== url))} />
      {files.length < max && (
        <div className="flex flex-wrap gap-2">
          <UploadButton kind="image" compact label="افزودن تصویر" onUploaded={r => add({ url: r.url, name: r.name })} />
          <UploadButton kind="doc" compact label="افزودن فایل (PDF، ZIP، AI، …)" onUploaded={r => add({ url: r.url, name: r.name })} />
        </div>
      )}
    </div>
  );
}

/** Comments with their replies, as seen by the studio or by the client. */
export function Conversation({
  side,
  feedback,
  revision,
  onReply,
  onResolve,
  onPart,
}: {
  side: 'studio' | 'client';
  feedback: Feedback[];
  revision: number;
  onReply: (f: Feedback, message: string) => Promise<unknown>;
  onResolve?: (f: Feedback) => void;
  /** Go to the part a comment is about */
  onPart?: (part: string) => void;
}) {
  return (
    <ul className="space-y-2">
      {feedback.map(f => (
        <li key={f.id} className={`rounded-2xl border p-3 space-y-2 ${f.resolved ? 'border-slate-200 opacity-70' : f.approved ? 'border-emerald-300 bg-emerald-50' : 'border-amber-200 bg-amber-50'}`}>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className={`inline-flex items-center gap-1 font-black ${f.approved ? 'text-emerald-700' : 'text-amber-800'}`}>
              {f.approved ? <CircleCheck className="w-4 h-4" /> : <MessageSquare className="w-4 h-4" />} {f.approved ? 'تأیید نهایی' : 'نظر'}
            </span>
            <span className="font-bold text-slate-700">{f.name || 'بدون نام'}</span>
            <span className="text-slate-500">{when(f.at)}</span>
            {f.part && PARTS[f.part] && (
              <button type="button" disabled={!onPart} onClick={() => onPart?.(f.part!)} className="inline-flex items-center gap-1 rounded-full bg-slate-200 text-slate-700 px-2 py-0.5 font-bold enabled:hover:underline">
                <MapPin className="w-3 h-3" /> {PARTS[f.part].label}
              </button>
            )}
            {f.approved && f.revision !== revision && <span className="rounded-full bg-slate-200 text-slate-600 px-2 py-0.5 font-bold">برای نسخه قبلی</span>}
            {!onResolve && !f.approved && <span className={`rounded-full px-2 py-0.5 font-bold ${f.resolved ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'}`}>{f.resolved ? 'انجام شد' : 'در دست بررسی'}</span>}
            <span className="flex-1" />
            {onResolve && (
              <button type="button" onClick={() => onResolve(f)} className="font-bold text-(color:--ad-ink) hover:underline">
                {f.resolved ? 'بازکردن دوباره' : 'انجام شد'}
              </button>
            )}
          </div>
          {f.message && <p className="text-sm text-slate-800 whitespace-pre-line leading-relaxed break-words">{f.message}</p>}
          <Files files={f.files} />
          {f.replies?.map(r => (
            <div key={r.id} className={`rounded-xl p-2.5 text-sm space-y-1.5 ${r.from === side ? 'bg-(color:--ad-ink)/10 mr-6' : 'bg-white border border-slate-200 ml-6'}`}>
              <p className="text-[11px] text-slate-500">
                <b className="text-slate-700">{r.name}</b> {r.from === 'studio' ? '(استودیو)' : '(کارفرما)'}، {when(r.at)}
              </p>
              {r.message && <p className="whitespace-pre-line leading-relaxed text-slate-800 break-words">{r.message}</p>}
              <Files files={r.files} />
            </div>
          ))}
          <ReplyBox onSend={m => onReply(f, m)} />
        </li>
      ))}
    </ul>
  );
}

function ReplyBox({ onSend }: { onSend: (message: string) => Promise<unknown> }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError('');
    try {
      await onSend(text.trim());
      setText('');
      setOpen(false);
    } catch (err) {
      setError(`پاسخ ارسال نشد: ${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  }
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="inline-flex items-center gap-1 text-xs font-bold text-(color:--ad-ink) hover:underline">
        پاسخ
      </button>
    );
  }
  return (
    <form onSubmit={send} className="flex gap-2 items-end">
      <textarea autoFocus value={text} onChange={e => setText(e.target.value)} maxLength={2000} rows={2} aria-label="پاسخ" className="flex-1 rounded-xl border border-slate-300 bg-white text-slate-900 px-3 py-2 text-sm outline-none focus:border-(color:--ad-ink)" />
      <button disabled={busy || !text.trim()} className="rounded-xl btn-ink text-xs font-bold px-3 py-2.5 disabled:opacity-60">ارسال</button>
      {error && <p role="alert" className="text-xs text-rose-600">{error}</p>}
    </form>
  );
}
