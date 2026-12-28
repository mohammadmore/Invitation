import { useCallback, useEffect, useRef, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import { ApiError } from '../lib/api';

/**
 * Autosave for the settings that take effect immediately (links, notifications, check-in).
 *
 * Changes are sent shortly after typing stops, and right away when the section is left or the
 * page is hidden – nothing is lost by moving on quickly. If the same settings were changed
 * elsewhere in the meantime, nothing is overwritten: `conflict` holds the other version.
 */
export function useLiveSettings<T extends object>({
  load,
  save,
}: {
  load: () => Promise<{ value: T; rev: number }>;
  /** Must reject with an ApiError (status 409 + liveConflict) when `rev` is outdated */
  save: (value: T, rev: number, force: boolean) => Promise<{ value: T; rev: number }>;
}) {
  const [value, setValue] = useState<T | null>(null);
  const [state, setState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [conflict, setConflict] = useState<{ value: T; rev: number } | null>(null);

  const latest = useRef<T | null>(null);
  const savedJson = useRef('');
  const rev = useRef(0);
  const running = useRef<Promise<boolean> | null>(null);
  const blocked = useRef(false); // a conflict is waiting for the user's decision
  const fns = useRef({ load, save });
  fns.current = { load, save };
  const alive = useRef(true);

  const adopt = useCallback((r: { value: T; rev: number }) => {
    savedJson.current = JSON.stringify(r.value);
    rev.current = r.rev;
    latest.current = r.value;
    blocked.current = false;
    if (!alive.current) return;
    setValue(r.value);
    setConflict(null);
    setLoadError('');
  }, []);

  const reload = useCallback(async () => {
    try {
      adopt(await fns.current.load());
    } catch (e) {
      if (alive.current) setLoadError((e as Error).message);
    }
  }, [adopt]);

  const flush = useCallback(async (force = false): Promise<boolean> => {
    while (running.current) await running.current;
    const current = latest.current;
    if (!current || (blocked.current && !force)) return !blocked.current;
    const json = JSON.stringify(current);
    if (json === savedJson.current && !force) return true;
    const job = (async () => {
      if (alive.current) setState('saving');
      try {
        const r = await fns.current.save(current, rev.current, force);
        rev.current = r.rev;
        savedJson.current = json;
        blocked.current = false;
        if (alive.current) {
          setConflict(null);
          setState('saved');
        }
        return true;
      } catch (e) {
        const other = e instanceof ApiError ? (e.liveConflict as { value: T; rev: number } | undefined) : undefined;
        if (other) blocked.current = true;
        if (alive.current) {
          if (other) setConflict(other);
          setState('error');
          setError((e as Error).message);
        }
        return false;
      }
    })();
    running.current = job;
    const ok = await job;
    running.current = null;
    // Typing went on while this was being saved.
    if (ok && latest.current && JSON.stringify(latest.current) !== savedJson.current && !alive.current) return flush();
    return ok;
  }, []);

  useEffect(() => {
    alive.current = true;
    reload();
    const onHide = () => document.hidden && flush();
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', onHide);
    return () => {
      alive.current = false;
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', onHide);
      flush(); // leaving the step: don't wait for the timer
    };
  }, [reload, flush]);

  useEffect(() => {
    if (!value || blocked.current || JSON.stringify(value) === savedJson.current) return;
    const t = window.setTimeout(() => flush(), 700);
    return () => window.clearTimeout(t);
  }, [value, flush]);

  /** Change the value (functional update). */
  const update = useCallback((fn: (v: T) => T) => {
    if (!latest.current) return;
    latest.current = fn(latest.current);
    setValue(latest.current);
  }, []);

  return {
    value,
    update,
    adopt,
    reload,
    flush,
    rev,
    state,
    error,
    loadError,
    conflict,
    useTheirs: () => conflict && (adopt(conflict), setState('idle')),
    keepMine: () => flush(true),
  };
}

type Live = Pick<ReturnType<typeof useLiveSettings>, 'state' | 'error' | 'conflict' | 'useTheirs' | 'keepMine' | 'flush'>;

/** "Saving… / saved" note next to the section's main switch. */
export function LiveStatus({ live }: { live: Live }) {
  return (
    <span className="text-[11px] font-bold" role="status">
      {live.state === 'saving' && <span className="text-slate-500">در حال ذخیره…</span>}
      {live.state === 'saved' && <span className="text-emerald-600">ذخیره شد — بلافاصله اعمال می‌شود</span>}
      {live.state === 'error' && !live.conflict && (
        <span className="text-rose-600">
          {live.error || 'ذخیره نشد'}{' '}
          <button type="button" onClick={() => live.flush()} className="underline">
            تلاش دوباره
          </button>
        </span>
      )}
    </span>
  );
}

/** Shown when the same settings were changed in another tab or by someone else. */
export function LiveConflict({ live }: { live: Live }) {
  if (!live.conflict) return null;
  return (
    <div role="alert" className="rounded-2xl border border-amber-300 bg-amber-50 p-3 space-y-2">
      <p className="text-sm text-amber-900 leading-relaxed flex gap-2">
        <TriangleAlert className="w-4 h-4 shrink-0 mt-0.5" />
        این بخش در زبانه یا دستگاه دیگری هم تغییر کرده است؛ تغییرات شما هنوز ذخیره نشده تا چیزی از بین نرود.
      </p>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={live.useTheirs} className="rounded-xl btn-ink text-xs font-bold px-3 py-2">
          نمایش نسخه جدید (تغییرات من کنار برود)
        </button>
        <button type="button" onClick={live.keepMine} className="rounded-xl border border-amber-400 text-amber-900 text-xs font-bold px-3 py-2">
          ذخیره نسخه من روی آن
        </button>
      </div>
    </div>
  );
}

/** Shown instead of a section whose settings couldn't be loaded. */
export function LoadFailed({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <p role="alert" className="text-sm text-rose-600">
      {message}{' '}
      <button type="button" onClick={onRetry} className="font-bold underline">
        تلاش دوباره
      </button>
    </p>
  );
}
