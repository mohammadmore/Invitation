import { useEffect, useState } from 'react';
import { CircleCheck, Home, Loader2, MessageSquareText, Save, Send, TriangleAlert } from 'lucide-react';
import { api, ApiError, type Health, type SettingsView, type StudioSettings } from '../lib/api';
import { route } from '../lib/paths';
import { hideSplash } from '../lib/splash';
import LoginForm from '../lib/LoginForm';
import { ColorModeToggle, useAdminTheme } from '../lib/adminTheme';
import { SECRET_MASK, SMS_PROVIDERS, type SecretField, type SmsSettings } from '../shared/notify';
import { LoadFailed } from '../builder/liveSettings';
import { Field, Section, TextArea, TextInput, Toggle } from '../builder/ui';

/** System settings (admin): SMS panel used for attendance notifications. Nothing is hard-coded. */
export default function SettingsPage() {
  useAdminTheme(null);
  const [sms, setSms] = useState<SmsSettings | null>(null);
  /** As stored on the server (secrets masked) */
  const [saved, setSaved] = useState<SettingsView | null>(null);
  /** Stored secrets the admin chose to delete with the next save */
  const [clear, setClear] = useState<SecretField[]>([]);
  const [loadError, setLoadError] = useState('');
  const [state, setState] = useState<'loading' | 'locked' | 'error' | 'ready'>('loading');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [testTo, setTestTo] = useState('');
  const [testResult, setTestResult] = useState<{ ok: boolean; detail: string } | null>(null);
  const [testing, setTesting] = useState(false);

  const adopt = (r: SettingsView) => {
    setSaved(r);
    setSms(r.sms);
    setClear([]);
  };
  const load = () =>
    api
      .settings()
      .then(r => {
        adopt(r);
        setState('ready');
      })
      .catch(e => {
        const denied = e instanceof ApiError && (e.status === 401 || e.status === 403);
        setLoadError((e as Error).message);
        setState(denied ? 'locked' : 'error');
      });

  useEffect(() => {
    hideSplash();
    document.title = 'تنظیمات سامانه';
    load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (state === 'loading') {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center admin-bg">
        <Loader2 className="w-8 h-8 animate-spin text-(color:--ad-ink)" />
      </div>
    );
  }
  if (state === 'locked') return <div className="min-h-[100dvh] flex items-center justify-center admin-bg p-6"><LoginForm title="تنظیمات سامانه — ورود مدیر" adminOnly onDone={load} /></div>;
  if (state === 'error') {
    return (
      <div className="min-h-[100dvh] flex items-center justify-center admin-bg p-6">
        <LoadFailed message={loadError} onRetry={() => (setState('loading'), load())} />
      </div>
    );
  }
  if (!sms || !saved) return null;

  const provider = SMS_PROVIDERS.find(p => p.id === sms.provider)!;
  const set = (patch: Partial<SmsSettings>) => setSms(s => (s ? { ...s, ...patch } : s));
  /** Panel the stored key/password belong to; another panel needs its own. */
  const keysOf = saved.sms.secretsOf ?? saved.sms.provider;
  const chooseProvider = (provider: SmsSettings['provider']) => {
    const other = provider !== 'none' && keysOf !== 'none' && provider !== keysOf;
    setClear([]);
    set({ provider, apiKey: other ? '' : saved.sms.apiKey, password: other ? '' : saved.sms.password });
  };
  /** "Delete the stored value" button for a secret */
  const forget = (field: SecretField, value: string, empty: Partial<SmsSettings>) =>
    value.includes(SECRET_MASK) && !clear.includes(field) ? (
      <button
        type="button"
        onClick={() => {
          setClear(c => [...c, field]);
          set(empty);
        }}
        className="text-[11px] font-bold text-rose-600"
      >
        پاک کردن مقدار ذخیره‌شده
      </button>
    ) : undefined;
  const setCustom = (patch: Partial<SmsSettings['custom']>) => setSms(s => (s ? { ...s, custom: { ...s.custom, ...patch } } : s));

  async function save() {
    setSaving(true);
    setMsg(null);
    try {
      adopt(await api.saveSettings(sms!, clear));
      setMsg({ ok: true, text: 'تنظیمات ذخیره شد.' });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
    } finally {
      setSaving(false);
    }
  }

  async function test() {
    setTesting(true);
    setTestResult(null);
    try {
      adopt(await api.saveSettings(sms!, clear));
      const r = await api.testSms(testTo, 'پیام آزمایشی سامانه دعوتنامه نمایشگاه ✔');
      setTestResult({ ok: r.ok, detail: r.detail || (r.ok ? '' : `HTTP ${r.status}`) });
      if (r.ok) setSaved(s => s && { ...s, sentToday: s.sentToday + 1 });
    } catch (e) {
      setTestResult({ ok: false, detail: (e as Error).message });
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="min-h-[100dvh] admin-bg text-slate-900">
      <header className="glass !border-x-0 !border-t-0 sticky top-0 z-30">
        <div className="max-w-3xl mx-auto px-4 h-14 flex items-center gap-3">
          <a href={route()} className="p-2 -mr-2 rounded-xl hover:bg-white/60 text-slate-600" title="صفحه اصلی">
            <Home className="w-5 h-5" />
          </a>
          <h1 className="font-black text-gradient-ad flex-1">تنظیمات سامانه</h1>
          <ColorModeToggle className="text-slate-600" />
        </div>
      </header>
      <main className="max-w-3xl mx-auto px-4 py-6 space-y-4">
        <InstallHealth />
        <StudioSection saved={saved} onSaved={setSaved} />
        <Section
          title="پنل پیامک"
          description="برای ارسال اعلان «اعلام حضور» به کارشناس‌ها و مدیران. اطلاعات فقط روی سرور ذخیره می‌شود و کلیدها هرگز کامل نمایش داده نمی‌شوند؛ برای تغییر، مقدار جدید را وارد کنید."
        >
          {saved.damaged && (
            <p role="alert" className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-xl p-3">
              فایل تنظیمات روی سرور آسیب دیده است. مقدارهای زیر را بررسی و دوباره ذخیره کنید؛ فایل آسیب‌دیده کنار گذاشته می‌شود و پاک نمی‌شود.
            </p>
          )}
          <Field label="سرویس‌دهنده">
            <select value={sms.provider} onChange={e => chooseProvider(e.target.value as SmsSettings['provider'])} className="w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5">
              {SMS_PROVIDERS.map(p => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </Field>
          {provider.help && <p className="text-xs text-slate-500 leading-relaxed">{provider.help}</p>}

          {provider.fields.includes('apiKey') && (
            <Field label="کلید API" action={forget('apiKey', sms.apiKey, { apiKey: '' })} hint={clear.includes('apiKey') ? 'با ذخیره، کلید قبلی پاک می‌شود.' : undefined}>
              <TextInput ltr value={sms.apiKey} onChange={e => set({ apiKey: e.target.value })} placeholder="API Key" autoComplete="off" />
            </Field>
          )}
          {provider.fields.includes('username') && (
            <Field label="نام کاربری">
              <TextInput ltr value={sms.username} onChange={e => set({ username: e.target.value })} autoComplete="off" />
            </Field>
          )}
          {provider.fields.includes('password') && (
            <Field label="رمز عبور / کلید وب‌سرویس" action={forget('password', sms.password, { password: '' })} hint={clear.includes('password') ? 'با ذخیره، رمز قبلی پاک می‌شود.' : undefined}>
              <TextInput ltr type="password" value={sms.password} onChange={e => set({ password: e.target.value })} autoComplete="new-password" />
            </Field>
          )}
          {(provider.fields.includes('sender') || sms.provider === 'custom') && (
            <Field label="شماره خط فرستنده">
              <TextInput ltr value={sms.sender} onChange={e => set({ sender: e.target.value })} placeholder="3000xxxx" />
            </Field>
          )}

          {sms.provider === 'custom' && (
            <div className="rounded-2xl bg-white/60 border border-white p-4 space-y-3">
              <p className="text-xs text-slate-600 leading-relaxed">
                مستندات وب‌سرویس پنل خود را ببینید و درخواست ارسال را این‌جا شرح دهید. در آدرس و بدنه می‌توانید از <code dir="ltr">{'{to}'}</code>، <code dir="ltr">{'{message}'}</code> و <code dir="ltr">{'{sender}'}</code> استفاده کنید.
              </p>
              <div className="grid grid-cols-[auto_1fr] gap-2">
                <select value={sms.custom.method} onChange={e => setCustom({ method: e.target.value as 'GET' | 'POST' })} className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm" dir="ltr">
                  <option>POST</option>
                  <option>GET</option>
                </select>
                <TextInput ltr value={sms.custom.url} onChange={e => setCustom({ url: e.target.value })} placeholder="https://api.panel.ir/send?to={to}&text={message}" />
              </div>
              <Field label="هدرها (هر خط: Name: value)" action={forget('headers', sms.custom.headers, { custom: { ...sms.custom, headers: '' } })} hint="مثلاً Authorization: Bearer … — ذخیره‌شده‌ها نمایش داده نمی‌شوند؛ برای تغییر، مقدار کامل جدید را وارد کنید.">
                <TextArea dir="ltr" className="text-left font-mono text-xs" rows={3} value={sms.custom.headers} onChange={e => setCustom({ headers: e.target.value })} />
              </Field>
              {sms.custom.method === 'POST' && (
                <>
                  <Field label="نوع بدنه">
                    <select value={sms.custom.bodyType} onChange={e => setCustom({ bodyType: e.target.value as 'json' | 'form' })} className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm">
                      <option value="json">JSON</option>
                      <option value="form">Form (key=value)</option>
                    </select>
                  </Field>
                  <Field label="قالب بدنه">
                    <TextArea dir="ltr" className="text-left font-mono text-xs" rows={4} value={sms.custom.body} onChange={e => setCustom({ body: e.target.value })} />
                  </Field>
                </>
              )}
              <div className="grid sm:grid-cols-2 gap-3">
                <Field label="متن نشانه موفقیت در پاسخ (اختیاری)" hint="اگر خالی باشد، هر پاسخ 2xx موفق حساب می‌شود.">
                  <TextInput ltr value={sms.custom.successText} onChange={e => setCustom({ successText: e.target.value })} placeholder='"status":1' />
                </Field>
                <div className="pt-7">
                  <Toggle checked={sms.custom.perRecipient} onChange={perRecipient => setCustom({ perRecipient })} label="یک درخواست برای هر گیرنده" />
                </div>
              </div>
            </div>
          )}

          {sms.provider !== 'none' && (
            <div className="grid sm:grid-cols-2 gap-3">
              <Field label="قالب شماره گیرندگان">
                <select value={sms.numberFormat} onChange={e => set({ numberFormat: e.target.value as 'local' | 'intl' })} className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2.5">
                  <option value="local">09121234567</option>
                  <option value="intl">989121234567</option>
                </select>
              </Field>
              <Field label="سقف ارسال روزانه" hint={`امروز: ${saved.sentToday.toLocaleString('fa-IR')} پیامک`}>
                <TextInput ltr type="number" min={1} value={sms.dailyLimit || ''} onChange={e => set({ dailyLimit: Number(e.target.value) })} />
              </Field>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3">
            <button onClick={save} disabled={saving} className="inline-flex items-center gap-2 rounded-xl btn-ad hover:brightness-110 text-white font-black px-5 py-2.5 disabled:opacity-60">
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />} ذخیره
            </button>
            {msg && <span className={`text-sm font-bold ${msg.ok ? 'text-emerald-600' : 'text-rose-600'}`}>{msg.text}</span>}
          </div>
        </Section>

        {sms.provider !== 'none' && (
          <Section title="ارسال آزمایشی" description="قبل از استفاده، با یک پیامک آزمایشی مطمئن شوید تنظیمات درست است. پاسخ پنل نمایش داده می‌شود.">
            <div className="flex flex-wrap gap-2">
              <TextInput ltr inputMode="tel" value={testTo} onChange={e => setTestTo(e.target.value)} placeholder="0912…" className="max-w-xs" />
              <button onClick={test} disabled={testing || !testTo} className="inline-flex items-center gap-2 rounded-xl btn-ink font-bold px-4 py-2.5 disabled:opacity-60">
                {testing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />} ارسال آزمایشی
              </button>
            </div>
            {testResult && (
              <div className={`rounded-2xl border p-3 text-sm flex gap-2 ${testResult.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-800'}`}>
                {testResult.ok ? <CircleCheck className="w-5 h-5 shrink-0" /> : <TriangleAlert className="w-5 h-5 shrink-0" />}
                <span className="break-all" dir="auto">
                  {testResult.ok ? 'ارسال شد. ' : 'ارسال نشد: '}
                  {testResult.detail}
                </span>
              </div>
            )}
          </Section>
        )}

        <p className="text-xs text-slate-500 flex items-center gap-1.5">
          <MessageSquareText className="w-4 h-4" /> قوانین اعلان هر دعوتنامه (به چه کسی، با چه متنی) در ویزارد، مرحله «مهمان‌ها و پیگیری» تنظیم می‌شود.
        </p>
      </main>
    </div>
  );
}

/** Green/amber checklist of the installation, so the setup can be confirmed without technical knowledge. */
function InstallHealth() {
  const [h, setH] = useState<Health | null>(null);
  const [failed, setFailed] = useState('');
  const load = () => {
    setFailed('');
    api
      .health()
      .then(setH)
      .catch(e => setFailed((e as Error).message));
  };
  useEffect(load, []);
  if (failed) return <LoadFailed message={`وضعیت نصب بررسی نشد: ${failed}`} onRetry={load} />;
  if (!h) return null;
  const here = `${window.location.origin}${h.basePath}`;
  const rows: { ok: boolean; optional?: boolean; title: string; detail: string }[] = [
    { ok: window.location.protocol === 'https:', title: 'اتصال امن (https)', detail: window.location.protocol === 'https:' ? 'برقرار است.' : 'سایت با http باز شده است. در cPanel گواهی SSL را فعال کنید (SSL/TLS Status → Run AutoSSL). بدون https دوربین ثبت حضور و حالت آفلاین کار نمی‌کنند.' },
    { ok: h.nodeOk, title: 'نسخه Node.js', detail: h.nodeOk ? `نسخه ${h.node}` : `نسخه ${h.node} قدیمی است؛ در Setup Node.js App نسخه ۲۰ یا بالاتر را انتخاب کنید (نسخه‌های قبلی دیگر به‌روزرسانی امنیتی نمی‌گیرند).` },
    { ok: h.dataWritable, title: 'پوشه اطلاعات قابل نوشتن است', detail: h.dataWritable ? h.dataDir : `برنامه نمی‌تواند در ${h.dataDir} بنویسد. مسیر DATA_DIR را بررسی کنید.` },
    { ok: h.dataOutsideApp && h.dataNotPublic, title: 'پوشه اطلاعات جای امنی است', detail: !h.dataOutsideApp ? 'پوشه اطلاعات داخل پوشه برنامه است و با به‌روزرسانی پاک می‌شود. DATA_DIR را بیرون از پوشه برنامه بگذارید.' : !h.dataNotPublic ? 'پوشه اطلاعات داخل public_html است و ممکن است از اینترنت قابل دیدن باشد. آن را بیرون از public_html بگذارید.' : 'بیرون از پوشه برنامه و public_html.' },
    { ok: h.ipOk, title: 'تشخیص IP بازدیدکننده', detail: h.ipOk ? `IP شما از دید سرور: ${h.ip}` : `سرور IP واقعی بازدیدکننده‌ها را نمی‌بیند (${h.ip}). محدودیت‌های امنیتی بین همه مشترک می‌شود؛ به پشتیبانی هاست بگویید هدر X-Forwarded-For را به برنامه Node.js بفرستد.` },
    { ok: !!h.publicUrl && h.publicUrl === here, title: 'آدرس عمومی (PUBLIC_URL)', detail: !h.publicUrl ? `تنظیم نشده است؛ مقدار ${here} را وارد کنید.` : h.publicUrl === here ? h.publicUrl : `${h.publicUrl} با آدرس فعلی (${here}) یکی نیست؛ پیش‌نمایش لینک‌ها در تلگرام/واتس‌اپ اشتباه می‌شود.` },
    {
      ok: !h.damaged.length,
      title: 'سلامت فایل‌های اطلاعات',
      detail: !h.damaged.length
        ? 'فایل آسیب‌دیده‌ای دیده نشده است.'
        : h.damaged.map(d => `${d.file}: ${d.recovered ? 'آسیب دیده؛ نسخه قبلی آن استفاده می‌شود' : 'آسیب دیده و باید از پشتیبان هاست برگردانده شود'}`).join(' — '),
    },
    { ok: h.passwordStrong, title: 'رمز مدیر قوی است', detail: h.passwordStrong ? 'حداقل ۱۰ حرف.' : 'رمز مدیر کوتاه است؛ دست‌کم ۱۰ حرف شامل عدد و حروف انتخاب کنید.' },
    { ok: h.ffmpeg, optional: true, title: 'پردازش ویدئو (ffmpeg) — اختیاری', detail: h.ffmpeg ? 'فعال است.' : 'روی این هاست نصب نیست؛ فقط ویدئوی MP4 و WebM پذیرفته می‌شود. مشکلی نیست.' },
    { ok: h.sms, optional: true, title: 'پنل پیامک — اختیاری', detail: h.sms ? 'تنظیم شده است.' : 'تنظیم نشده؛ اگر اعلان پیامکی می‌خواهید، پایین همین صفحه وارد کنید.' },
  ];
  const problems = rows.filter(r => !r.ok && !r.optional).length;
  return (
    <Section title="وضعیت نصب" description={problems ? `${problems.toLocaleString('fa-IR')} مورد نیاز به بررسی دارد.` : 'همه موارد ضروری درست است.'}>
      <ul className="space-y-2">
        {rows.map(r => (
          <li key={r.title} className="flex items-start gap-2.5 text-sm">
            {r.ok ? <CircleCheck className="w-5 h-5 shrink-0 text-emerald-600" /> : <TriangleAlert className={`w-5 h-5 shrink-0 ${r.optional ? 'text-slate-400' : 'text-amber-600'}`} />}
            <span>
              <span className="font-bold">{r.title}</span>
              <span className="block text-xs text-slate-500 leading-relaxed break-all">{r.detail}</span>
            </span>
          </li>
        ))}
      </ul>
      {h.version && (
        <p className="text-xs text-slate-500">
          نسخه نصب‌شده: <span dir="ltr">{h.version}</span>
        </p>
      )}
    </Section>
  );
}

/** How the studio hears about its clients' messages, and the default for new invitations. */
function StudioSection({ saved, onSaved }: { saved: SettingsView; onSaved: (s: SettingsView) => void }) {
  const [studio, setStudio] = useState<StudioSettings>(saved.studio);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (patch: Partial<StudioSettings>) => (setStudio(s => ({ ...s, ...patch })), setMsg(null));
  return (
    <Section title="کار با کارفرما" description="وقتی کارفرما نظر می‌دهد، نسخه‌ای را تأیید می‌کند یا اطلاعات می‌فرستد، به مسئول همان دعوتنامه و شماره‌های زیر پیامک می‌رود.">
      <a href={route('team')} className="inline-block text-sm font-bold text-(color:--ad-ink) underline underline-offset-4">مدیریت اعضا و موبایل آن‌ها</a>
      <Toggle checked={studio.notifySms} onChange={notifySms => set({ notifySms })} label="پیامک پیام‌های کارفرما" />
      {studio.notifySms && (
        <>
          {saved.sms.provider === 'none' && <p className="text-xs text-amber-700">پنل پیامک هنوز تنظیم نشده؛ تا آن زمان پیام‌ها فقط در صفحه اصلی و ویرایش دعوتنامه دیده می‌شوند.</p>}
          <Field label="شماره‌های همیشگی استودیو (اختیاری)" hint="هر شماره در یک خط یا با ویرگول.">
            <TextArea dir="ltr" className="text-left" rows={2} value={studio.numbers} onChange={e => set({ numbers: e.target.value })} placeholder="0912…, 0935…" />
          </Field>
        </>
      )}
      <Toggle checked={studio.requireApproval} onChange={requireApproval => set({ requireApproval })} label="دعوتنامه‌های جدید فقط بعد از تأیید کارفرما منتشر شوند" />
      <div className="flex items-center gap-3">
        <button
          onClick={() =>
            api
              .saveStudio(studio)
              .then(r => (onSaved(r), setMsg({ ok: true, text: 'ذخیره شد.' })))
              .catch(e => setMsg({ ok: false, text: (e as Error).message }))
          }
          className="inline-flex items-center gap-2 rounded-xl btn-ink font-bold px-5 py-2.5 text-sm"
        >
          <Save className="w-4 h-4" /> ذخیره این بخش
        </button>
        {msg && <span role="status" className={`text-sm font-bold ${msg.ok ? 'text-emerald-600' : 'text-rose-600'}`}>{msg.text}</span>}
      </div>
    </Section>
  );
}
