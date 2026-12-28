// Small text helpers shared by the server and the pages.

/** Persian/Arabic digits -> 0-9. */
export const toLatinDigits = (s: string) =>
  s.replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));

/**
 * Form used to compare and search Persian text: Arabic and Persian letters that look the
 * same (ي/ی, ك/ک, …), digits, diacritics, spaces and punctuation make no difference.
 */
export function searchKey(s: string): string {
  return toLatinDigits(s)
    .toLowerCase()
    .replace(/[يىئ]/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ؤ/g, 'و')
    .replace(/[ةۀ]/g, 'ه')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

/** Phone number reduced to its significant digits, so 0912…, +98912… and ۰۹۱۲… compare equal. */
export const phoneKey = (s: string) => toLatinDigits(s).replace(/\D/g, '').replace(/^(?:00)?98(?=9\d{9}$)/, '').replace(/^0+/, '');

/**
 * Name typed by an anonymous visitor, made safe for an SMS that goes out in the company's
 * name: letters only, so it can't carry a link, a phone number or a message of its own.
 */
export function smsSafeName(s: string): string {
  return s
    .replace(/[^\p{L}\p{M}\u200c .\-'’]/gu, ' ')
    .replace(/\.(?=\S)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
    .trim();
}

/** YYYY-MM-DD that really exists in the calendar (not 2026-99-99). */
export function isRealDate(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
