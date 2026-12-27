/**
 * Browser storage that never throws. Some browsers (private mode, blocked cookies, some
 * in-app browsers) refuse every access to localStorage; the page must still work there, so
 * values are then only kept in memory until the page is closed.
 */
function safeStorage(kind: 'localStorage' | 'sessionStorage') {
  const memory = new Map<string, string>();
  const real = (): Storage | null => {
    try {
      return window[kind];
    } catch {
      return null;
    }
  };
  return {
    get(key: string): string | null {
      try {
        const v = real()?.getItem(key);
        if (v !== null && v !== undefined) return v;
      } catch {
        /* blocked */
      }
      return memory.get(key) ?? null;
    },
    /** Returns false if the value could not be stored permanently. */
    set(key: string, value: string): boolean {
      try {
        const s = real();
        if (s) {
          s.setItem(key, value);
          memory.delete(key);
          return true;
        }
      } catch {
        /* blocked or full */
      }
      memory.set(key, value);
      return false;
    },
    remove(key: string) {
      memory.delete(key);
      try {
        real()?.removeItem(key);
      } catch {
        /* blocked */
      }
    },
    json<T>(key: string): T | null {
      try {
        return JSON.parse(this.get(key) ?? 'null') as T | null;
      } catch {
        return null;
      }
    },
  };
}

export const local = safeStorage('localStorage');
export const session = safeStorage('sessionStorage');
