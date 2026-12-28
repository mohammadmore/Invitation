import { Component, type ReactNode } from 'react';
import { hideSplash } from './lib/splash';
import { session } from './lib/storage';

const RELOAD_KEY = 'expo-chunk-reload';

/** A page script is gone: usually a new version was installed while this page was open. */
const isMissingScript = (e: unknown) => /dynamically imported module|module script|preload CSS|ChunkLoadError|error loading/i.test(String((e as Error)?.message ?? e));

/** Last line of defence: a readable message (and one automatic reload after an update) instead of an endless splash. */
export default class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.error(error);
    const last = Number(session.get(RELOAD_KEY)) || 0;
    // Only when the flag is really stored: otherwise a permanent error would reload forever.
    if (isMissingScript(error) && navigator.onLine && Date.now() - last > 60_000 && session.set(RELOAD_KEY, String(Date.now()))) {
      window.location.reload();
      return;
    }
    hideSplash();
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div dir="rtl" className="min-h-[100dvh] flex flex-col items-center justify-center gap-3 bg-slate-900 text-white p-6 text-center">
        <p className="text-2xl font-black">صفحه کامل بارگذاری نشد</p>
        <p className="text-slate-400">اتصال اینترنت را بررسی کنید و صفحه را دوباره باز کنید.</p>
        <button onClick={() => window.location.reload()} className="mt-2 rounded-xl bg-white text-slate-900 font-bold px-5 py-2.5">
          بارگذاری دوباره
        </button>
      </div>
    );
  }
}
