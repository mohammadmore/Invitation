import { useEffect, useRef, useState } from 'react';

/** Copy text; also works in in-app browsers and older phones without the clipboard API. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    /* no permission / not available: try the old way */
  }
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:0;opacity:0';
  // Inside an open dialog, so its focus trap doesn't take the selection away.
  (document.activeElement?.closest('[role="dialog"]') ?? document.body).appendChild(ta);
  const before = document.activeElement as HTMLElement | null;
  ta.select();
  ta.setSelectionRange(0, text.length);
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    /* not supported */
  }
  ta.remove();
  before?.focus?.();
  return ok;
}

export const COPY_FAILED = 'کپی نشد؛ دستی انتخاب کنید';

/** State of a copy button: which text was copied last ("ok"), or that copying failed. */
export function useCopy(ms = 1800) {
  const [state, setState] = useState<{ key: string; ok: boolean } | null>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = async (text: string, key = '') => {
    const ok = await copyText(text);
    setState({ key, ok });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState(null), ok ? ms : 4000);
    return ok;
  };
  /** Button label for the given key */
  const label = (normal: string, key = '') => (state?.key !== key ? normal : state.ok ? 'کپی شد' : COPY_FAILED);
  return { copy, label, copied: (key = '') => state?.key === key && state.ok };
}

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';
const openDialogs: HTMLElement[] = [];

/**
 * Keyboard behaviour of a dialog: focus moves in and stays in, Escape closes the topmost
 * one, and focus returns to where it was. Put the returned ref on the dialog element.
 */
export function useDialog<T extends HTMLElement>(onClose?: () => void) {
  const ref = useRef<T>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const before = document.activeElement as HTMLElement | null;
    openDialogs.push(el);
    const top = () => openDialogs[openDialogs.length - 1] === el;
    const items = () => [...el.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(x => x.offsetParent !== null || x === document.activeElement);
    if (!el.contains(document.activeElement)) (el.querySelector<HTMLElement>('[autofocus],[data-autofocus]') ?? el).focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (!top()) return;
      if (e.key === 'Escape' && close.current) {
        e.stopPropagation();
        close.current();
      }
      if (e.key !== 'Tab') return;
      const list = items();
      if (!list.length) return e.preventDefault();
      const first = list[0];
      const last = list[list.length - 1];
      const at = document.activeElement;
      if (e.shiftKey && (at === first || at === el || !el.contains(at))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (at === last || !el.contains(at))) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      openDialogs.splice(openDialogs.indexOf(el), 1);
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);
  return { ref, tabIndex: -1, role: 'dialog' as const, 'aria-modal': true };
}

/** decodeURIComponent that returns the text unchanged if it isn't valid encoding ("%E0%A4%A"). */
export function decodeSafe(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
