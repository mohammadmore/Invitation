import { useState } from 'react';
import { CircleCheck, Download, Star } from 'lucide-react';
import { asset } from '../lib/paths';
import { local } from '../lib/storage';
import { safeUrl, type InvitationConfig } from '../shared/invitation';
import type { Strings } from './i18n';

/** What guests see once the event is over: thanks, the catalogue and a short survey. */
export function AfterCard({
  config,
  T,
  logo,
  guestName,
  text,
  onSurvey,
  onEvent,
  onOpen,
}: {
  config: InvitationConfig;
  T: Strings;
  logo: string;
  guestName: string;
  /** Fills in {company} etc. */
  text: (t: string) => string;
  onSurvey?: (d: { rating: number; comment: string; name: string }) => Promise<unknown>;
  onEvent: (type: string) => void;
  onOpen: () => void;
}) {
  const { after } = config;
  const key = `survey-done:${config.slug}`;
  const [done, setDone] = useState(() => !!onSurvey && !!local.get(key));
  const [rating, setRating] = useState(0);
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const catalogue = after.catalogFile ? asset(after.catalogFile) : safeUrl(after.catalogUrl);

  async function send() {
    if (!rating || busy) return;
    setBusy(true);
    setError('');
    try {
      await onSurvey?.({ rating, comment: comment.trim(), name: guestName });
      if (onSurvey) local.set(key, '1');
      setDone(true);
    } catch (e) {
      setError((e as { status?: number }).status === 0 ? T.offline : T.sendFailed);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="inv-card bg-white/90 backdrop-blur-xl p-5 @2xl:p-8 rounded-3xl border border-white/50 shadow-2xl text-slate-800 text-center space-y-4">
      {logo && <img src={asset(logo)} alt={config.company.name} className="max-h-24 max-w-56 mx-auto object-contain" />}
      {guestName && <p className="text-sm font-bold text-slate-500">{T.guestFor} {guestName}</p>}
      <h1 className="text-2xl font-black text-(--c-primary-ink) leading-snug break-words">{text(after.title)}</h1>
      {after.message && <p className="leading-relaxed whitespace-pre-line break-words">{text(after.message)}</p>}
      {catalogue && (
        <a href={catalogue} target="_blank" rel="noopener noreferrer" onClick={() => onEvent('catalog')} className="flex items-center justify-center gap-2 text-white px-6 py-3.5 rounded-2xl font-bold shadow-lg animate-gradient-btn">
          <Download className="w-5 h-5" /> {T.catalogue}
        </a>
      )}
      {after.survey && (
        <div className="border-t border-slate-200 pt-4 space-y-3">
          {done ? (
            <p className="flex items-center justify-center gap-2 font-bold text-(--c-accent-ink)">
              <CircleCheck className="w-5 h-5" /> {T.surveyThanks}
            </p>
          ) : (
            <>
              <p className="font-bold">{T.survey}</p>
              <div className="flex justify-center gap-1" role="radiogroup" aria-label={T.survey}>
                {[1, 2, 3, 4, 5].map(n => (
                  <button key={n} type="button" role="radio" aria-checked={rating === n} aria-label={T.star(n)} onClick={() => setRating(n)} className={`p-1.5 ${n <= rating ? 'text-amber-400' : 'text-slate-300'}`}>
                    <Star className="w-8 h-8" fill={n <= rating ? 'currentColor' : 'none'} />
                  </button>
                ))}
              </div>
              {rating > 0 && (
                <>
                  <textarea value={comment} onChange={e => setComment(e.target.value)} maxLength={1000} rows={3} placeholder={T.surveyHint} aria-label={T.surveyHint} className="w-full rounded-xl border border-slate-300 bg-white text-slate-900 px-3 py-2.5 text-sm outline-none focus:border-(--c-accent)" />
                  {error && <p role="alert" className="text-xs font-bold text-rose-600">{error}</p>}
                  <button type="button" disabled={busy} onClick={send} className="w-full rounded-2xl py-3 font-black text-white animate-gradient-btn disabled:opacity-60">
                    {T.surveySend}
                  </button>
                </>
              )}
            </>
          )}
        </div>
      )}
      <button type="button" onClick={onOpen} className="text-xs font-bold text-slate-500 underline underline-offset-4">
        {T.seeInvitation}
      </button>
    </div>
  );
}
