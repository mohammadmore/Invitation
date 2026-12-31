// Parts of the guest page a client can point at when commenting, and what changed between two versions.

import { FONTS, ITEMS, LAYOUTS, STEP, type InvitationConfig, type ItemKey } from './invitation';

/** `screen`: page of the invitation the part is on; `step`: wizard step that edits it. */
export const PARTS: Record<string, { label: string; screen: number; step: number }> = {
  logo: { label: 'لوگوی شرکت', screen: 1, step: STEP.brand },
  title: { label: 'عنوان نمایشگاه', screen: 1, step: STEP.basics },
  eventLogo: { label: 'لوگوی نمایشگاه', screen: 1, step: STEP.brand },
  welcomeText: { label: 'جمله خوش‌آمد', screen: 1, step: STEP.texts },
  icon: { label: 'نشان شرکت', screen: 2, step: STEP.brand },
  letter: { label: 'متن دعوتنامه', screen: 2, step: STEP.texts },
  company: { label: 'نام و شعار شرکت', screen: 2, step: STEP.basics },
  date: { label: 'تاریخ', screen: 3, step: STEP.event },
  time: { label: 'ساعت', screen: 3, step: STEP.event },
  location: { label: 'محل برگزاری', screen: 3, step: STEP.event },
  booth: { label: 'غرفه', screen: 3, step: STEP.event },
  buttons: { label: 'دکمه‌ها', screen: 3, step: STEP.texts },
  contact: { label: 'اطلاعات تماس', screen: 3, step: STEP.basics },
  background: { label: 'تصویر، ویدئو یا موزیک', screen: 1, step: STEP.media },
  colors: { label: 'رنگ و ظاهر', screen: 1, step: STEP.brand },
};
export const isPart = (v: unknown): v is string => typeof v === 'string' && Object.prototype.hasOwnProperty.call(PARTS, v);

export interface Change {
  label: string;
  step: number;
  /** Texts only; empty for files and switches */
  before: string;
  after: string;
}

const FILE = 'file';
/** [path, label, step, kind] */
const FIELDS: [path: string, label: string, step: number, kind?: string][] = [
  ['company.name', 'نام شرکت', STEP.basics],
  ['company.tagline', 'شعار شرکت', STEP.texts],
  ['company.logo', 'لوگوی شرکت', STEP.brand, FILE],
  ['company.icon', 'نشان شرکت', STEP.brand, FILE],
  ['company.shareImage', 'تصویر پیش‌نمایش لینک', STEP.brand, FILE],
  ['event.badge', 'عنوان بالای نام نمایشگاه', STEP.basics],
  ['event.title', 'نام نمایشگاه', STEP.basics],
  ['event.logo', 'لوگوی نمایشگاه', STEP.brand, FILE],
  ['event.welcomeText', 'جمله خوش‌آمد', STEP.texts],
  ['event.dateLabel', 'تاریخ برگزاری', STEP.event],
  ['event.startDate', 'روز شروع', STEP.event],
  ['event.endDate', 'روز پایان', STEP.event],
  ['event.timeLabel', 'ساعت برگزاری', STEP.event],
  ['event.location', 'محل برگزاری', STEP.event],
  ['event.mapUrl', 'لینک مسیریابی', STEP.event],
  ['event.booth', 'شماره سالن و غرفه', STEP.event],
  ['event.boothMapUrl', 'نقشه غرفه', STEP.event],
  ['texts.letter', 'متن دعوتنامه', STEP.texts],
  ['texts.enterButton', 'دکمه ورود', STEP.texts],
  ['texts.detailsButton', 'دکمه زمان و مکان', STEP.texts],
  ['texts.mapButton', 'دکمه نقشه', STEP.texts],
  ['texts.shareButton', 'دکمه اشتراک‌گذاری', STEP.texts],
  ['texts.shareText', 'متن اشتراک‌گذاری', STEP.texts],
  ['contact.phone', 'تلفن', STEP.basics],
  ['contact.whatsapp', 'واتس‌اپ', STEP.basics],
  ['contact.email', 'ایمیل', STEP.basics],
  ['contact.website', 'وب‌سایت', STEP.basics],
  ['contact.instagram', 'اینستاگرام', STEP.basics],
  ['contact.telegram', 'تلگرام', STEP.basics],
  ['layout', 'چیدمان', STEP.brand, 'layout'],
  ['theme.primary', 'رنگ اصلی', STEP.brand],
  ['theme.accent', 'رنگ تأکیدی', STEP.brand],
  ['theme.background', 'رنگ پس‌زمینه', STEP.brand],
  ['theme.font', 'فونت', STEP.brand, 'font'],
  ['theme.customFontUrl', 'فایل فونت', STEP.brand, FILE],
  ['media.video', 'ویدئوی پس‌زمینه', STEP.media, FILE],
  ['media.music', 'موزیک', STEP.media, FILE],
];

const at = (o: unknown, path: string) => path.split('.').reduce<any>((v, k) => v?.[k], o);
const show = (v: unknown, kind?: string) => {
  const s = String(v ?? '');
  if (kind === FILE) return '';
  if (kind === 'layout') return LAYOUTS.find(l => l.id === s)?.label ?? s;
  if (kind === 'font') return FONTS.find(f => f.id === s)?.label ?? s;
  return s;
};

/** What a person would notice when going from version `a` to version `b`. */
export function changesBetween(a: InvitationConfig, b: InvitationConfig): Change[] {
  const out: Change[] = [];
  for (const [path, label, step, kind] of FIELDS) {
    const x = at(a, path);
    const y = at(b, path);
    if (x !== y) out.push({ label, step, before: show(x, kind), after: show(y, kind) });
  }
  for (const key of Object.keys(ITEMS) as ItemKey[]) {
    if (!!a.hidden[key] !== !!b.hidden[key]) out.push({ label: ITEMS[key].label, step: ITEMS[key].step, before: a.hidden[key] ? 'پنهان' : 'نمایش', after: b.hidden[key] ? 'پنهان' : 'نمایش' });
  }
  const groups: [keyof InvitationConfig, string, number][] = [
    ['en', 'نسخه انگلیسی', STEP.english],
    ['rsvp', 'فرم اعلام حضور', STEP.guests],
    ['after', 'پیام پس از رویداد', STEP.guests],
    ['footer', 'امضای پایین صفحه', STEP.texts],
  ];
  for (const [key, label, step] of groups) if (JSON.stringify(a[key]) !== JSON.stringify(b[key])) out.push({ label, step, before: '', after: '' });
  return out;
}
