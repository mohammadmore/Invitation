// SMS notifications: system-wide panel settings (admin "Settings" page, stored on the server)
// and per-invitation rules (who gets an SMS when a guest confirms attendance).

import { toLatinDigits } from './text';

export type SmsProviderId = 'none' | 'kavenegar' | 'smsir' | 'melipayamak' | 'ippanel' | 'custom';

export const SMS_PROVIDERS: { id: SmsProviderId; label: string; fields: ('apiKey' | 'username' | 'password' | 'sender')[]; help: string }[] = [
  { id: 'none', label: 'غیرفعال', fields: [], help: '' },
  { id: 'kavenegar', label: 'کاوه‌نگار', fields: ['apiKey', 'sender'], help: 'API Key از پنل کاوه‌نگار، بخش تنظیمات حساب. شماره فرستنده: خط اختصاصی یا عمومی شما.' },
  { id: 'smsir', label: 'SMS.ir', fields: ['apiKey', 'sender'], help: 'کلید API از پنل sms.ir (بخش برنامه‌نویسان). شماره فرستنده: شماره خط.' },
  { id: 'melipayamak', label: 'ملی‌پیامک (پیامک‌پنل)', fields: ['username', 'password', 'sender'], help: 'نام کاربری و رمز وب‌سرویس (یا API Key به‌عنوان رمز) و شماره خط.' },
  { id: 'ippanel', label: 'IPPanel / فراز اس‌ام‌اس', fields: ['apiKey', 'sender'], help: 'کلید دسترسی (Access Key) از پنل و شماره خط فرستنده.' },
  { id: 'custom', label: 'پنل دلخواه (HTTP)', fields: [], help: 'برای هر پنل دیگری: آدرس و قالب درخواست وب‌سرویس آن را وارد کنید.' },
];

/** System-wide SMS panel settings (secrets never leave the server unmasked). */
export interface SmsSettings {
  provider: SmsProviderId;
  /** Panel the stored key/password belong to (they are not carried over to another panel) */
  secretsOf?: SmsProviderId;
  apiKey: string;
  username: string;
  password: string;
  sender: string;
  /** How recipients are written for the panel: 09121234567 or 989121234567 */
  numberFormat: 'local' | 'intl';
  /** Safety cap: max SMS per day across all invitations (protects the panel's credit) */
  dailyLimit: number;
  custom: {
    method: 'GET' | 'POST';
    /** URL; may contain {to}, {message}, {sender} (URL-encoded automatically) */
    url: string;
    /** One "Name: value" per line */
    headers: string;
    bodyType: 'json' | 'form';
    /** Body template with {to}, {message}, {sender} (JSON-escaped for json bodies) */
    body: string;
    /** Optional: the response must contain this text to count as sent */
    successText: string;
    /** Send one request per recipient (if the panel accepts only one number) */
    perRecipient: boolean;
  };
}

export const DEFAULT_SMS_SETTINGS: SmsSettings = {
  provider: 'none',
  apiKey: '',
  username: '',
  password: '',
  sender: '',
  numberFormat: 'local',
  dailyLimit: 300,
  custom: {
    method: 'POST',
    url: '',
    headers: 'Content-Type: application/json',
    bodyType: 'json',
    body: '{"to": "{to}", "from": "{sender}", "text": "{message}"}',
    successText: '',
    perRecipient: true,
  },
};

export const SECRET_MASK = '••••••';

/** Per-invitation notification rules (live, like links & reps). */
export interface NotifySettings {
  enabled: boolean;
  /** Text the rep the guest is credited to (multi-link mode, rep has a mobile number) */
  toRep: boolean;
  /** Also text these numbers on every confirmation (e.g. sales manager), one per line / comma */
  extraNumbers: string;
  template: string;
}

export const DEFAULT_NOTIFY_TEMPLATE = 'اعلام حضور جدید — {event}\n{guest}{org}\nتلفن: {phone}\nروز: {day}، {count} نفر\nلینک: {source}';

export const DEFAULT_NOTIFY: NotifySettings = { enabled: false, toRep: true, extraNumbers: '', template: DEFAULT_NOTIFY_TEMPLATE };

export const NOTIFY_PLACEHOLDERS: [string, string][] = [
  ['{guest}', 'نام مهمان'],
  ['{org}', 'شرکت مهمان'],
  ['{phone}', 'تلفن مهمان'],
  ['{day}', 'روز حضور'],
  ['{count}', 'تعداد نفرات'],
  ['{event}', 'نام نمایشگاه'],
  ['{company}', 'نام شرکت'],
  ['{rep}', 'کارشناس'],
  ['{source}', 'کانال / لینک'],
];

export interface NotifyLogEntry {
  id: string;
  at: string;
  to: string[];
  message: string;
  status: 'pending' | 'sent' | 'failed' | 'skipped';
  attempts: number;
  detail: string;
}

const str = (v: unknown, max: number, fallback = '') => (typeof v === 'string' ? v.slice(0, max) : fallback);

export function sanitizeNotify(i: any): NotifySettings {
  return {
    enabled: i?.enabled === true,
    toRep: i?.toRep !== false,
    extraNumbers: str(i?.extraNumbers, 500),
    template: str(i?.template, 600, DEFAULT_NOTIFY_TEMPLATE) || DEFAULT_NOTIFY_TEMPLATE,
  };
}

// Secrets written directly into a custom panel's address or body: "…?apikey=XXXX",
// "\"password\": \"XXXX\"", "https://user:XXXX@…", or a long random-looking path segment.
const SECRET_NAME = '[\\w.-]*(?:key|token|pass|pwd|secret|auth|sign)[\\w.-]*';
const TEMPLATE_SECRETS = [
  new RegExp(`((?:^|[?&\\n])${SECRET_NAME}=)([^&\\n{}]+)`, 'gi'),
  new RegExp(`("${SECRET_NAME}"\\s*:\\s*")([^"{}]+)`, 'gi'),
  /(:\/\/[^/:@\s]*:)([^/@\s{}]+)(?=@)/g,
  /(\/)((?=[\w%-]*\d)(?=[\w%-]*[a-z])[\w%-]{20,})/gi,
];
const maskSecret = (v: string) => (v.length >= 12 ? `${SECRET_MASK}${v.slice(-4)}` : v ? SECRET_MASK : '');

/** Hide secrets inside a URL/body template. */
const maskTemplate = (t: string) => TEMPLATE_SECRETS.reduce((s, re) => s.replace(re, (m, before: string, value: string) => (value.includes(SECRET_MASK) ? m : before + maskSecret(value))), t);

/** Put the stored secrets back where the admin left the mask untouched. */
function unmaskTemplate(t: string, stored: string): string {
  if (!t.includes(SECRET_MASK)) return t;
  const secrets = TEMPLATE_SECRETS.flatMap(re => [...stored.matchAll(re)].map(m => ({ at: (m.index ?? 0) + m[1].length, value: m[2] }))).sort((a, b) => a.at - b.at);
  return t.replace(new RegExp(`${SECRET_MASK}[^&\\s"/@{}]{0,4}`, 'g'), masked => {
    const i = secrets.findIndex(s => maskSecret(s.value) === masked);
    return i < 0 ? '' : secrets.splice(i, 1)[0].value;
  });
}

export type SecretField = 'apiKey' | 'password' | 'headers';

export function sanitizeSmsSettings(i: any, previous: SmsSettings = DEFAULT_SMS_SETTINGS): SmsSettings {
  const d = DEFAULT_SMS_SETTINGS;
  const provider = SMS_PROVIDERS.some(p => p.id === i?.provider) ? (i.provider as SmsProviderId) : d.provider;
  const owner = previous.secretsOf ?? previous.provider;
  const samePanel = provider === 'none' || owner === 'none' || provider === owner;
  const cleared = new Set<string>(Array.isArray(i?.clear) ? i.clear : []);
  // Masked/empty secrets mean "keep the stored value" (unless cleared, or it belongs to another panel).
  const secret = (v: unknown, prev: string, field: SecretField) =>
    typeof v === 'string' && v !== '' && !v.includes(SECRET_MASK) ? v.slice(0, 500) : cleared.has(field) || (field !== 'headers' && !samePanel) ? '' : prev;
  const c = i?.custom ?? {};
  return {
    provider,
    secretsOf: provider === 'none' ? owner : provider,
    apiKey: secret(i?.apiKey, previous.apiKey, 'apiKey'),
    username: str(i?.username, 200),
    password: secret(i?.password, previous.password, 'password'),
    sender: str(i?.sender, 40),
    numberFormat: i?.numberFormat === 'intl' ? 'intl' : 'local',
    dailyLimit: Math.min(100_000, Math.max(1, Math.round(Number(i?.dailyLimit) || d.dailyLimit))),
    custom: {
      method: c.method === 'GET' ? 'GET' : 'POST',
      url: unmaskTemplate(str(c.url, 1000), previous.custom.url),
      headers: secret(c.headers, previous.custom.headers, 'headers'),
      bodyType: c.bodyType === 'form' ? 'form' : 'json',
      body: unmaskTemplate(str(c.body, 4000), previous.custom.body),
      successText: str(c.successText, 200),
      perRecipient: c.perRecipient !== false,
    },
  };
}

/** Settings as shown in the admin UI: secrets masked. */
export function maskSmsSettings(s: SmsSettings): SmsSettings {
  return { ...s, apiKey: maskSecret(s.apiKey), password: maskSecret(s.password), custom: { ...s.custom, url: maskTemplate(s.custom.url), body: maskTemplate(s.custom.body), headers: s.custom.headers ? `${SECRET_MASK} (ذخیره‌شده)` : '' } };
}

/** Iranian mobile in the panel's format, or '' if the number isn't a mobile number. */
export function formatMobile(raw: string, format: 'local' | 'intl'): string {
  let d = toLatinDigits(raw).replace(/[^\d]/g, '');
  if (d.startsWith('0098')) d = d.slice(4);
  else if (d.startsWith('98')) d = d.slice(2);
  else if (d.startsWith('0')) d = d.slice(1);
  if (!/^9\d{9}$/.test(d)) return '';
  return format === 'intl' ? `98${d}` : `0${d}`;
}

export function parseNumbers(text: string, format: 'local' | 'intl'): string[] {
  return [...new Set(text.split(/[\s,،;]+/).map(n => formatMobile(n, format)).filter(Boolean))];
}

export const renderTemplate = (template: string, vars: Record<string, string>) =>
  template.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m)).replace(/\n{3,}/g, '\n\n').trim();

/** How many SMS a text is billed as: 70 characters fit in one Persian SMS, 67 in each part of a longer one. */
export const smsParts = (text: string) => (text.length <= 70 ? 1 : Math.ceil(text.length / 67));
