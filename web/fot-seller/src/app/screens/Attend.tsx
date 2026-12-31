import { useEffect, useRef, useState, type ReactNode } from 'react';
import { isNative } from '../../config';
import { deviceInfo } from '../../team';
import { Badge, I, Sheet, Skeleton, clockLabel, toast } from '../kit';
import {
  allowLocation,
  cancelBreakAlarms,
  haptic,
  openLocationSettings,
  openWifiSettings,
  readLocation,
  readWifi,
  scheduleBreakAlarms,
  scheduleShiftReminders,
  type WifiState,
} from '../native';
import { HttpError, attendApi, dateTiny, time12, useLoad, type AttendRec, type AttendState, type GeoPayload, type HoursSpan } from '../work';

/* ─────────────────────────────────────────────────────────────────────────────
 * الحضور والانصراف والاستراحة — من شبكة المحل فقط (يتحقق الخادم من BSSID و IP).
 * عدّاد حي للاستراحة، ومنبّه محلي قبل نهايتها وعندها يعمل والتطبيق مغلق.
 * ───────────────────────────────────────────────────────────────────────────── */

const two = (n: number) => String(Math.max(0, Math.floor(n))).padStart(2, '0');
export const hhmm = (min: number) => `${Math.floor(min / 60)}:${two(min % 60)}`;
/** مدة مقروءة: «25 د» أو «2 س 10 د» */
export const dur = (min: number) => (min < 60 ? `${min} د` : `${Math.floor(min / 60)} س${min % 60 ? ` ${min % 60} د` : ''}`);
const iraqAt = (date: string, hm: string) => Date.parse(`${date}T${hm}:00+03:00`);

function useTick(active: boolean) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!active) return;
    const id = window.setInterval(() => set(x => x + 1), 1000);
    return () => window.clearInterval(id);
  }, [active]);
}

/** حالة الشبكة الحالية: يقرأ الواي فاي ويسأل الخادم إن كانت شبكة المحل. */
function useNetwork(enabled: boolean) {
  const [wifi, setWifi] = useState<WifiState | null>(null);
  const [probe, setProbe] = useState<{ ok: boolean; network: string | null; viaIp?: boolean; error: string | null } | null>(null);
  const check = async () => {
    const w = await readWifi();
    setWifi(w);
    try {
      setProbe(await attendApi.probe(w.bssid));
    } catch {
      setProbe(null);
    }
    return w;
  };
  useEffect(() => {
    if (!enabled) return;
    void check();
    const id = window.setInterval(() => void check(), 30_000);
    const vis = () => document.visibilityState === 'visible' && void check();
    document.addEventListener('visibilitychange', vis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', vis);
    };
  }, [enabled]); // eslint-disable-line react-hooks/exhaustive-deps
  return { wifi, probe, check };
}

function NetLine({ wifi, probe, geo, onRetry }: { wifi: WifiState | null; probe: { ok: boolean; network: string | null; viaIp?: boolean; error: string | null } | null; geo?: boolean; onRetry: () => void }) {
  if (wifi?.permission === 'denied')
    return (
      <div className="t-net bad">
        <I.info size={16} /> اسمح للتطبيق بالموقع لقراءة شبكة المحل
        <button type="button" onClick={() => void allowLocation().then(onRetry)}>
          السماح
        </button>
      </div>
    );
  if (wifi && wifi.locationEnabled === false)
    return (
      <div className="t-net bad">
        <I.info size={16} /> شغّل خدمة الموقع (GPS) لقراءة الواي فاي
        <button type="button" onClick={() => void openLocationSettings()}>
          تشغيل
        </button>
      </div>
    );
  if (!probe) return <div className="t-net">جارٍ فحص الشبكة…</div>;
  if (probe.ok)
    return (
      <div className="t-net ok">
        <I.check size={15} /> {probe.viaIp ? 'متصل بإنترنت المحل' : 'متصل بشبكة المحل'}{probe.network && !probe.viaIp ? ` · ${probe.network}` : ''}
      </div>
    );
  return (
    <div className="t-net bad">
      <I.info size={16} />{' '}
      <span style={{ flex: 1 }}>
        {probe.error || `${wifi?.ssid ? `${wifi.ssid} — ` : ''}ليست شبكة المحل`}
        {geo && <small className="t-net-geo">يمكنك التسجيل بموقعك داخل المحل — اضغط زر التسجيل</small>}
      </span>
      <button type="button" onClick={() => (wifi?.wifiEnabled === false ? void openWifiSettings() : onRetry())}>
        {wifi?.wifiEnabled === false ? 'الواي فاي' : 'إعادة'}
      </button>
    </div>
  );
}

type AttendAction = 'in' | 'out' | 'break/start' | 'break/end';

const ACTION_NAME: Record<AttendAction, string> = { in: 'الحضور', out: 'الانصراف', 'break/start': 'بدء الاستراحة', 'break/end': 'العودة من الاستراحة' };

type GeoStep =
  | { k: 'idle' }
  | { k: 'locating'; acc: number | null }
  | { k: 'sending'; acc: number }
  | { k: 'fail'; msg: string; fix?: 'perm' | 'gps' | 'retry' };

/**
 * البديل بموقع الهاتف: يظهر تلقائياً حين يتعذّر التحقق من شبكة المحل والإدارة فعّلت البديل.
 * يحدّد الموقع بدقة عالية ويرسله، والخادم يتحقق (المسافة، الدقة، الحداثة، المواقع الوهمية).
 */
export function GeoPunch({
  req,
  maxAcc,
  onClose,
  send,
}: {
  req: { action: AttendAction; reason: string } | null;
  maxAcc: number;
  onClose: () => void;
  send: (action: AttendAction, geo: GeoPayload) => Promise<void>;
}) {
  const [step, setStep] = useState<GeoStep>({ k: 'idle' });
  const last = useRef<{ action: AttendAction; reason: string }>({ action: 'in', reason: '' });
  if (req) last.current = req;
  const { action, reason } = last.current;
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    if (req) setStep({ k: 'idle' });
    return () => {
      alive.current = false;
    };
  }, [req]);
  const busy = step.k === 'locating' || step.k === 'sending';

  async function go() {
    if (busy) return;
    haptic('tap');
    setStep({ k: 'locating', acc: null });
    const r = await readLocation({ timeoutMs: 15000, goodAccuracy: Math.min(20, maxAcc), onProgress: acc => alive.current && setStep({ k: 'locating', acc }) });
    if (!alive.current) return;
    if ('error' in r) {
      haptic('error');
      const m: Record<typeof r.error, GeoStep> = {
        denied: { k: 'fail', fix: 'perm', msg: isNative() ? 'اسمح للتطبيق بالوصول إلى الموقع («أثناء استخدام التطبيق»).' : 'اسمح للموقع بمعرفة مكانك: اضغط على رمز القفل بجانب العنوان ← الأذونات ← الموقع ← سماح.' },
        off: { k: 'fail', fix: 'gps', msg: 'خدمة الموقع (GPS) مطفأة في الهاتف — شغّلها ثم أعد المحاولة.' },
        timeout: { k: 'fail', fix: 'retry', msg: 'لم نتمكن من تحديد موقعك. اقترب من باب المحل أو نافذة وأعد المحاولة.' },
        unsupported: { k: 'fail', msg: 'هذا المتصفح لا يدعم تحديد الموقع — استخدم Chrome أو Safari.' },
        insecure: { k: 'fail', msg: 'تحديد الموقع يعمل من الرابط الآمن فقط (https://team.deemaalhayat.com).' },
      };
      setStep(m[r.error]);
      return;
    }
    const fix = r.fix;
    if (fix.mocked) {
      haptic('error');
      setStep({ k: 'fail', msg: 'الهاتف يستخدم موقعاً وهمياً — أطفئ تطبيقات تغيير الموقع ثم أعد المحاولة.' });
      return;
    }
    setStep({ k: 'sending', acc: fix.accuracy });
    try {
      await send(action, fix);
    } catch (e) {
      if (!alive.current) return;
      haptic('error');
      setStep({ k: 'fail', fix: 'retry', msg: e instanceof Error ? e.message : 'تعذّر التسجيل' });
    }
  }

  const accLine = (acc: number | null) => (acc == null ? 'جارٍ تحديد موقعك…' : `الدقة الحالية ±${acc} م${acc > maxAcc ? ' — ننتظر دقة أفضل' : ''}`);
  return (
    <Sheet open={!!req} onClose={() => !busy && onClose()}>
      <div className="t-confirm t-geo">
        <span className={`t-geo-pulse ${busy ? 'on' : ''} ${step.k === 'fail' ? 'bad' : ''}`}>
          <I.pin size={26} filled />
        </span>
        <h3>تسجيل {ACTION_NAME[action]} بالموقع</h3>
        <p className="why">
          <I.info size={14} /> تعذّر التحقق من شبكة المحل: {reason}
        </p>
        {step.k === 'idle' && (
          <p>
            يمكنك التسجيل بموقع هاتفك وأنت داخل المحل. سيُحدَّد موقعك بدقة عالية ويُحفظ مع التسجيل، ويظهر للإدارة أنه تمّ بالموقع.
          </p>
        )}
        {step.k === 'locating' && (
          <div className="t-geo-status">
            <span className="spinner" /> {accLine(step.acc)}
          </div>
        )}
        {step.k === 'sending' && (
          <div className="t-geo-status">
            <span className="spinner" /> جارٍ التسجيل (دقة ±{step.acc} م)…
          </div>
        )}
        {step.k === 'fail' && <p className="warn">{step.msg}</p>}
        <div className="t-actions">
          <button type="button" className="t-btn plain press" disabled={busy} onClick={onClose}>
            إلغاء
          </button>
          {step.k === 'fail' && step.fix === 'perm' && isNative() ? (
            <button type="button" className="t-btn press" onClick={() => void allowLocation().then(ok => ok && void go())}>
              السماح بالموقع
            </button>
          ) : step.k === 'fail' && step.fix === 'gps' && isNative() ? (
            <button type="button" className="t-btn press" onClick={() => void openLocationSettings()}>
              تشغيل الموقع
            </button>
          ) : (
            <button type="button" className="t-btn press" disabled={busy} onClick={() => void go()}>
              {busy ? <span className="spinner" /> : step.k === 'fail' ? 'إعادة المحاولة' : (
                <>
                  <I.pin size={18} /> سجّل بموقعي
                </>
              )}
            </button>
          )}
        </div>
        {step.k === 'fail' && step.fix === 'gps' && isNative() && (
          <button type="button" className="t-geo-link" onClick={() => void go()}>
            شغّلته — أعد المحاولة
          </button>
        )}
      </div>
    </Sheet>
  );
}

/** رسالة تأكيد قبل كل حركة دوام: الضغطة الخاطئة لا تُسجَّل */
function ConfirmPunch({ action, data, onCancel, onConfirm }: { action: AttendAction | null; data: AttendState; onCancel: () => void; onConfirm: (a: AttendAction) => void }) {
  // يبقى آخر إجراء ظاهراً أثناء حركة إغلاق النافذة
  const last = useRef<AttendAction>('in');
  if (action) last.current = action;
  const a = last.current;
  const iraqNow = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Baghdad', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
  const nowText = new Date().toLocaleTimeString('ar-IQ-u-nu-latn', { timeZone: 'Asia/Baghdad', hour: 'numeric', minute: '2-digit', hour12: true });
  const s = data.shift;
  const early = !s.hourly && a === 'out' && !data.day?.off && s.start < s.end && iraqNow < s.end;
  const late = !s.hourly && a === 'in' && !data.day?.off && s.start < s.end && iraqNow > s.start;
  const info: Record<AttendAction, { title: string; text: string; ok: string; tone: string; icon: ReactNode }> = {
    in: { title: 'تأكيد تسجيل الحضور', text: `سيُسجَّل حضورك الآن الساعة ${nowText}${s.hourly ? ' وتبدأ ساعات عملك.' : data.day?.off ? ' — اليوم عطلتك، يُحسب حضوراً إضافياً.' : '.'}`, ok: 'نعم، سجّل حضوري', tone: 'ok', icon: <I.store size={24} /> },
    out: { title: 'تأكيد الانصراف', text: s.hourly ? `سيُسجَّل انصرافك الآن الساعة ${nowText} وتتوقف ساعات عملك. إن عدت اليوم سجّل حضورك من جديد.` : `سيُسجَّل انصرافك الآن الساعة ${nowText}، ولن تتمكن من التعديل بعدها.`, ok: 'نعم، سجّل انصرافي', tone: 'bad', icon: <I.out size={24} /> },
    'break/start': { title: 'بدء الاستراحة', text: `يبدأ العدّاد فوراً. المتبقي من استراحتك اليوم ${data.breakLeftMinutes} دقيقة.`, ok: 'نعم، ابدأ الاستراحة', tone: 'accent', icon: <I.coffee size={24} /> },
    'break/end': { title: 'إنهاء الاستراحة', text: `ستُسجَّل عودتك للعمل الآن الساعة ${nowText}.`, ok: 'نعم، عدت للعمل', tone: 'ok', icon: <I.check size={24} /> },
  };
  const c = info[a];
  return (
    <Sheet open={!!action} onClose={onCancel}>
      <div className="t-confirm">
        <span className={`t-tile lg ${c.tone}`}>{c.icon}</span>
        <h3>{c.title}</h3>
        <p>{c.text}</p>
        {early && <p className="warn">لم ينتهِ دوامك بعد — ينتهي الساعة {s.end}.</p>}
        {late && <p className="warn">موعد دوامك كان الساعة {s.start}، وسيُحتسب التأخير.</p>}
        <div className="t-actions">
          <button type="button" className="t-btn plain press" onClick={onCancel}>
            إلغاء
          </button>
          <button type="button" className={`t-btn press ${a === 'out' ? 'danger' : ''}`} onClick={() => onConfirm(a)}>
            {c.ok}
          </button>
        </div>
      </div>
    </Sheet>
  );
}

export function AttendCard({ compact }: { compact?: boolean }) {
  const { data, err, reload, setData } = useLoad(() => attendApi.state(), ['attend']);
  const [busy, setBusy] = useState('');
  const [ask, setAsk] = useState<AttendAction | null>(null);
  const [geoAsk, setGeoAsk] = useState<{ action: AttendAction; reason: string } | null>(null);
  const net = useNetwork(!!data && (!data.attendance?.checkOut || !!data.openBreak));
  const ob = data?.openBreak ?? null;
  useTick(!!data?.attendance && !data.attendance.checkOut);
  const scheduled = useRef('');
  // فرق ساعة الهاتف عن ساعة الخادم: العداد والمنبّه يتبعان وقت الخادم حتى لو كانت ساعة الهاتف خاطئة
  const skew = useRef(0);
  useEffect(() => {
    if (data?.now) skew.current = Date.parse(data.now) - Date.now();
  }, [data]);
  const nowMs = () => Date.now() + skew.current;

  // منبّه الاستراحة وتذكير الدوام (مرة لكل حالة)
  useEffect(() => {
    if (!data) return;
    const key = `${data.attendance?.id ?? 0}:${ob?.id ?? 0}:${data.attendance?.checkOut ?? ''}`;
    if (scheduled.current === key) return;
    scheduled.current = key;
    if (ob) void scheduleBreakAlarms(new Date(Date.parse(ob.endsAt) - skew.current).toISOString(), data.breakWarnMinutes ?? 2);
    else void cancelBreakAlarms();
    const off = data.day?.off || data.shift.hourly;
    void scheduleShiftReminders({
      startAt: !data.attendance && !off ? iraqAt(data.today, data.shift.start) - 5 * 60_000 : null,
      endAt: data.attendance && !data.attendance.checkOut && !data.shift.hourly ? iraqAt(data.today, data.shift.end) : null,
    });
  }, [data, ob]);

  function askFor(action: AttendAction) {
    if (busy) return;
    haptic('tap');
    setAsk(action);
  }

  async function act(action: AttendAction) {
    if (busy) return;
    haptic('tap');
    setBusy(action);
    try {
      let w = await net.check();
      if (w.permission === 'denied' && data?.network.needsBssid) {
        // طلب الإذن بضغطة المستخدم — وإن لم تظهر النافذة تُفتح صفحة أذونات التطبيق
        if (!(await allowLocation())) {
          toast('اسمح للتطبيق بالموقع («أثناء استخدام التطبيق») ثم عُد وسجّل');
          return;
        }
        w = await net.check();
      }
      const dev = await deviceInfo();
      const next = await attendApi.act(action, w.bssid, dev.deviceId);
      done(action, next);
    } catch (e) {
      haptic('error');
      // الشبكة لم تتحقق والإدارة فعّلت البديل: نعرض التسجيل بالموقع بدل رسالة خطأ فقط
      if (e instanceof HttpError && e.code === 'network' && (e.geo || data?.network.geo)) setGeoAsk({ action, reason: e.message });
      else toast(e instanceof Error ? e.message : 'تعذر التسجيل');
      void net.check();
    } finally {
      setBusy('');
    }
  }

  /** التسجيل بالموقع (من نافذة البديل): الخطأ يبقى داخل النافذة لتُعاد المحاولة */
  async function actGeo(action: AttendAction, geo: GeoPayload) {
    const w = net.wifi;
    const dev = await deviceInfo();
    const next = await attendApi.act(action, w?.bssid ?? null, dev.deviceId, geo);
    setGeoAsk(null);
    done(action, next, true);
  }

  function done(action: AttendAction, next: AttendState, viaGeo = false) {
    setData(next);
    haptic('success');
    const how = viaGeo ? ' (بالموقع)' : '';
    toast(
      (
        action === 'in'
          ? data?.attendance?.checkOut
            ? 'أهلاً بعودتك — استُؤنفت ساعاتك'
            : next.attendance?.outsideShift
            ? 'سُجّل حضورك خارج وقت دوامك — يظهر ذلك لمديرك'
            : next.attendance?.lateMinutes
            ? `سُجّل حضورك — متأخر ${dur(next.attendance.lateMinutes)}`
            : 'سُجّل حضورك — يوم موفق ✨'
          : action === 'out'
            ? 'سُجّل انصرافك — شكراً لجهودك'
            : action === 'break/start'
              ? `بدأت استراحتك — ${next.openBreak?.plannedMinutes ?? ''} دقيقة`
              : 'أهلاً بعودتك') + how,
    );
  }

  if (err && !data)
    return (
      <div className="t-attend">
        <div className="t-net bad">
          <I.info size={16} /> {err}
          <button type="button" onClick={() => void reload()}>
            إعادة
          </button>
        </div>
      </div>
    );
  if (!data) return <Skeleton h={compact ? 150 : 300} r={26} />;

  const a = data.attendance;
  const s = data.shift;
  // خادم قديم على الـ VPS: الحضور لن يقبل مهما كانت الشبكة — نقولها صراحة بدل «ليست شبكة المحل»
  const netLine = !data.server ? (
    <div className="t-net bad">
      <I.info size={16} /> خادم الفريق بحاجة إلى تحديث — لن يعمل تسجيل الحضور حتى تحدّثه الإدارة
    </div>
  ) : (
    <NetLine wifi={net.wifi} probe={net.probe} geo={!!data.network.geo} onRetry={() => void net.check()} />
  );

  const confirmEl = (
    <>
    <GeoPunch req={geoAsk} maxAcc={data.network.geoMaxAccuracy ?? 60} onClose={() => setGeoAsk(null)} send={actGeo} />
    <ConfirmPunch
      action={ask}
      data={data}
      onCancel={() => setAsk(null)}
      onConfirm={a => {
        setAsk(null);
        void act(a);
      }}
    />
    </>
  );

  // في استراحة: عداد تنازلي حي
  if (a && !a.checkOut && ob) {
    const end = Date.parse(ob.endsAt);
    const left = (end - nowMs()) / 1000;
    const over = left < 0;
    const total = ob.plannedMinutes * 60;
    const frac = over ? 1 : Math.max(0, Math.min(1, 1 - left / total));
    const R = 84;
    const C = 2 * Math.PI * R;
    const abs = Math.abs(left);
    return (
      <section className={`t-attend ${over ? 'over' : 'on-break'}`}>
        <div className="row">
          <span className="label">{over ? 'تجاوزت وقت الاستراحة' : 'في استراحة'}</span>
          <span className="t-chip-glass">
            <I.coffee size={14} /> بدأت {clockLabel(ob.startAt)}
          </span>
        </div>
        <div className="t-countdown">
          <svg width="190" height="190" aria-hidden>
            <circle cx="95" cy="95" r={R} fill="none" stroke="rgba(255,255,255,.18)" strokeWidth="10" />
            <circle cx="95" cy="95" r={R} fill="none" stroke="#fff" strokeWidth="10" strokeLinecap="round" strokeDasharray={C} strokeDashoffset={C * frac} style={{ transition: 'stroke-dashoffset 1s linear' }} />
          </svg>
          <div className="in">
            <div>
              <b className="num ltr">
                {over ? '+' : ''}
                {two(abs / 60)}:{two(abs % 60)}
              </b>
              <small>{over ? 'دقيقة تجاوز' : `تنتهي ${clockLabel(ob.endsAt)}`}</small>
            </div>
          </div>
        </div>
        <button type="button" className="t-btn white block press" style={{ marginTop: 14 }} disabled={!!busy} onClick={() => askFor('break/end')}>
          {busy === 'break/end' ? <span className="spinner" style={{ borderTopColor: '#241245' }} /> : 'انتهت استراحتي — عدت للعمل'}
        </button>
        {netLine}
        {confirmEl}
      </section>
    );
  }

  // بالساعات في الدوام: الساعات تجري، والخروج بزر الانصراف
  if (a && !a.checkOut && s.hourly) {
    const worked = Math.max(0, Math.round((nowMs() - Date.parse(a.checkIn)) / 60_000) - a.breakMinutes);
    return (
      <section className="t-attend live">
        <div className="row">
          <span className="label">في الدوام منذ {clockLabel(a.checkIn)}{a.inMethod === 'geo' ? ' · بالموقع' : ''}</span>
          <span className="t-chip-glass up">بالساعات</span>
        </div>
        <div className="clock num ltr" style={{ marginTop: 8, textAlign: 'right' }}>
          {hhmm(worked)}
        </div>
        <div className="sub">ساعات اليوم{data.hours ? ` · هذا الأسبوع ${hhmm(data.hours.week.minutes)}` : ''}</div>
        <div className="acts">
          <button type="button" className="t-btn white press" disabled={!!busy} onClick={() => askFor('out')}>
            {busy === 'out' ? <span className="spinner" style={{ borderTopColor: '#241245' }} /> : (
              <>
                <I.out size={18} /> انصراف
              </>
            )}
          </button>
        </div>
        {netLine}
        {confirmEl}
      </section>
    );
  }

  // في الدوام
  if (a && !a.checkOut) {
    const worked = Math.max(0, Math.round((nowMs() - Date.parse(a.checkIn)) / 60_000) - a.breakMinutes);
    // الأوفر تايم الجاري (للمفعّل لهم): ما زاد على الدوام، والاستراحة المقررة تُعدّ مأخوذة وإن لم تُسجَّل
    const net = (() => {
      const [sh, sm] = s.start.split(':').map(Number);
      const [eh, em] = s.end.split(':').map(Number);
      let len = eh * 60 + em - (sh * 60 + sm);
      if (len <= 0) len += 1440;
      const planned = Math.min(s.plannedBreak ?? s.breakMinutes, len);
      return len - planned + Math.max(0, planned - a.breakMinutes);
    })();
    const otNow = s.overtime ? (data.day?.off ? worked : Math.max(0, worked - net)) : 0;
    // موضع اللحظة الحالية داخل الدوام (الوردية الليلية تنتهي في اليوم التالي)
    const startMs = iraqAt(data.shiftDate ?? data.today, s.start);
    let endMs = iraqAt(data.shiftDate ?? data.today, s.end);
    if (endMs <= startMs) endMs += 86_400_000;
    const shiftPct = Math.max(0, Math.min(100, ((nowMs() - startMs) / (endMs - startMs)) * 100));
    const shiftLeft = Math.round((endMs - nowMs()) / 60_000);
    return (
      <section className="t-attend live">
        <div className="row">
          <span className="label">في الدوام منذ {clockLabel(a.checkIn)}{a.inMethod === 'geo' ? ' · بالموقع' : ''}</span>
          {otNow > 0 ? (
            <span className="t-chip-glass up">أوفر تايم {dur(otNow)}</span>
          ) : a.outsideShift ? (
            <span className="t-chip-glass">خارج وقت الدوام</span>
          ) : a.lateMinutes > 0 ? (
            <span className="t-chip-glass down">متأخر {dur(a.lateMinutes)}</span>
          ) : (
            <span className="t-chip-glass up">في الموعد</span>
          )}
        </div>
        <div className="clock num ltr" style={{ marginTop: 8, textAlign: 'right' }}>
          {hhmm(worked)}
        </div>
        <div className="sub">ساعات العمل اليوم</div>
        {!data.day?.off && (
          <div className="t-shiftbar" role="img" aria-label={`الدوام من ${time12(s.start)} إلى ${time12(s.end)}`}>
            <div className="bar">
              <i style={{ width: `${shiftPct}%` }} />
            </div>
            <div className="ends">
              <span>{time12(s.start)}</span>
              <b>{shiftLeft > 0 ? `باقٍ ${dur(shiftLeft)}` : 'انتهى وقت الدوام'}</b>
              <span>{time12(s.end)}</span>
            </div>
          </div>
        )}
        <div className="t-live-chips">
          <span>
            <I.coffee size={14} /> استراحة متبقية {data.breakLeftMinutes} د
          </span>
          <span>{data.breaksLeft} مرات</span>
        </div>
        <div className="acts">
          <button type="button" className="t-btn glass press" disabled={!!busy || data.breakLeftMinutes <= 0 || data.breaksLeft <= 0} onClick={() => askFor('break/start')}>
            {busy === 'break/start' ? <span className="spinner" /> : (
              <>
                <I.coffee size={18} /> استراحة
              </>
            )}
          </button>
          <button type="button" className="t-btn white press" disabled={!!busy} onClick={() => askFor('out')}>
            {busy === 'out' ? <span className="spinner" style={{ borderTopColor: '#241245' }} /> : (
              <>
                <I.out size={18} /> انصراف
              </>
            )}
          </button>
        </div>
        {netLine}
        {confirmEl}
      </section>
    );
  }

  // انتهى اليوم (بالساعات يستطيع العودة في اليوم نفسه)
  if (a && a.checkOut && !s.hourly) {
    return (
      <section className="t-attend">
        <div className="row">
          <span className="label">انتهى دوامك اليوم</span>
          {a.autoClosed ? <Badge tone="warn">أُغلق تلقائياً</Badge> : <Badge tone="ok">مكتمل</Badge>}
        </div>
        <div className="t-stats" style={{ marginTop: 12 }}>
          <div className="t-stat">
            <span>العمل</span>
            <b className="num ltr">{hhmm(a.workedMinutes)}</b>
          </div>
          <div className="t-stat">
            <span>الاستراحة</span>
            <b className="num">{a.breakMinutes} د</b>
          </div>
          {a.overtimeMinutes ? (
            <div className="t-stat">
              <span>أوفر تايم</span>
              <b className="num">{dur(a.overtimeMinutes)}</b>
            </div>
          ) : (
            <div className="t-stat">
              <span>التأخير</span>
              <b className="num">{a.lateMinutes ? dur(a.lateMinutes) : '—'}</b>
            </div>
          )}
        </div>
        <p className="muted" style={{ marginTop: 10, fontSize: 12.5 }}>
          حضور {clockLabel(a.checkIn)}{a.inMethod === 'geo' ? ' (بالموقع)' : ''} · انصراف {clockLabel(a.checkOut)}{a.outMethod === 'geo' ? ' (بالموقع)' : ''}
          {a.overMinutes ? ` · تجاوز استراحة ${a.overMinutes} د` : ''}
          {a.overtimeMinutes && a.lateMinutes ? ` · تأخير ${dur(a.lateMinutes)}` : ''}
        </p>
      </section>
    );
  }

  // لم يحضر بعد — أو خرج وصاحب الساعات قد يعود
  const off = data.day?.off && !s.hourly;
  const weekHours = data.hours ? hhmm(data.hours.week.minutes) : '0:00';
  const noNets = !data.network.configured && data.network.enforced && !data.network.geo;
  const where = data.network.geo ? 'من واي فاي المحل أو بالموقع' : 'من واي فاي المحل';
  // الرئيسية: بطاقة أفقية مختصرة (الزر الدائري الكبير في «دوامي»)
  if (compact)
    return (
      <section className="t-attend t-attend-mini">
        <div className="info">
          <span className="label">{s.hourly ? (a ? `عملت اليوم ${hhmm(a.workedMinutes)}` : 'دوامك بالساعات') : off ? 'اليوم عطلتك' : 'لم تسجّل حضورك بعد'}</span>
          <b className="num ltr">{s.hourly ? weekHours : `${s.start} – ${s.end}`}</b>
          <small>{noNets ? 'البصمة تُفعَّل حين تضيف الإدارة واي فاي المحل' : s.hourly ? `ساعات هذا الأسبوع · ${where}` : `استراحة ${s.breakMinutes} د · ${where}`}</small>
        </div>
        {!noNets && (
          <button type="button" className="t-punch-mini press" disabled={!!busy} onClick={() => askFor('in')} aria-label="تسجيل الحضور">
            {busy === 'in' ? <span className="spinner" /> : <I.store size={26} />}
            <span>حضور</span>
          </button>
        )}
        {confirmEl}
      </section>
    );
  return (
    <section className="t-attend" style={{ textAlign: 'center' }}>
      <div className="row">
        <span className="label" style={{ opacity: 1, color: 'var(--ink-3)' }}>
          {s.hourly ? (a ? `عملت اليوم ${hhmm(a.workedMinutes)}` : 'دوامك بالساعات') : off ? 'اليوم عطلتك' : `دوامك ${s.start} – ${s.end}`}
        </span>
        <span className="t-badge mute">{s.hourly ? `هذا الأسبوع ${weekHours}` : `استراحة ${s.breakMinutes} د`}</span>
      </div>
      {!data.network.configured && data.network.enforced ? (
        <p className="muted" style={{ margin: '18px 0 6px', fontSize: 13.5, lineHeight: 1.8 }}>
          لم تُضبط شبكات المحل بعد.
          <br />
          تُفعَّل البصمة حين تضيف الإدارة واي فاي المحل.
        </p>
      ) : (
        <button type="button" className="t-punch" disabled={!!busy} onClick={() => askFor('in')}>
          <span>
            {busy === 'in' ? <span className="spinner" style={{ width: 30, height: 30 }} /> : <I.store size={40} />}
            <b>{s.hourly && a ? 'تسجيل العودة' : 'تسجيل الحضور'}</b>
            <small>{off ? 'يوم عطلة — تسجيل إضافي' : 'من شبكة المحل'}</small>
          </span>
        </button>
      )}
      {!compact && netLine}
      {confirmEl}
    </section>
  );
}

const money = (n?: number | null) => (n ?? 0).toLocaleString('en-US');

/** حساب الساعات: ساعات الأسبوع والشهر ومستحقها بسعر الساعة */
export function HoursCard() {
  const { data } = useLoad(() => attendApi.state(), ['attend']);
  const h = data?.hours;
  if (!h) return null;
  const span = (s: HoursSpan, label: string) => (
    <div className="t-stat">
      <span>{label}</span>
      <b className="num ltr">{hhmm(s.minutes)}</b>
      <em className="num">{s.pay != null ? `${money(s.pay)} د.ع` : `${s.days} يوم`}</em>
    </div>
  );
  return (
    <section className="t-section">
      <div className="t-section-head">
        <h2>ساعاتي وراتبي</h2>
        {h.rate ? <small className="num">{money(h.rate)} دينار للساعة</small> : null}
      </div>
      <div className="t-stats">
        {span(h.week, 'هذا الأسبوع')}
        {span(h.lastWeek, 'الأسبوع الماضي')}
        {span(h.month, 'هذا الشهر')}
      </div>
      {h.weeks.length > 0 && (
        <div className="t-list" style={{ marginTop: 12 }}>
          {h.weeks.map(w => (
            <div key={w.from} className="t-row">
              <span className="t-tile accent">
                <I.clock size={18} />
              </span>
              <div className="body">
                <div className="title">
                  {dateTiny(w.from)} – {dateTiny(w.to)}
                </div>
                <div className="sub">{w.days === 1 ? 'يوم واحد' : w.days === 2 ? 'يومان' : `${w.days} أيام`} · من السبت إلى الجمعة</div>
              </div>
              <div className="end">
                <b className="num ltr">{hhmm(w.minutes)}</b>
                {w.pay != null && <small className="num">{money(w.pay)} د.ع</small>}
              </div>
            </div>
          ))}
        </div>
      )}
      <p className="muted" style={{ marginTop: 10, fontSize: 12 }}>
        تُحسب الساعات من الحضور إلى الانصراف، ولا يُحسب وقت خروجك بينهما.
      </p>
    </section>
  );
}

export function AttendHistory() {
  const { data } = useLoad(() => attendApi.state(), ['attend']);
  const rows: AttendRec[] = data?.history ?? [];
  if (!rows.length) return null;
  const total = rows.reduce((s, r) => s + r.workedMinutes, 0);
  const late = rows.filter(r => r.lateMinutes > 0).length;
  const ot = data?.overtime;
  const hourly = !!data?.shift.hourly;
  return (
    <section className="t-section">
      <div className="t-section-head">
        <h2>سجل الحضور</h2>
        <small>
          {hhmm(total)} ساعة{hourly ? '' : ` · ${late ? `${late} تأخير` : 'بلا تأخير'}`}
        </small>
      </div>
      {ot && (
        <div className="t-ot-card">
          <div>
            <span>الأوفر تايم هذا الشهر</span>
            <b className="num ltr">{hhmm(ot.monthMinutes)}</b>
            <small>{ot.days ? `في ${ot.days} ${ot.days === 1 ? 'يوم' : ot.days === 2 ? 'يومين' : 'أيام'}` : 'لا ساعات إضافية بعد'}</small>
          </div>
          {ot.pay ? (
            <div className="pay">
              <span>المستحق</span>
              <b className="num">{ot.pay.toLocaleString('en-US')}</b>
              <small>دينار</small>
            </div>
          ) : null}
        </div>
      )}
      <div className="t-list">
        {rows.map(r => (
          <div key={r.id} className="t-row">
            <span className={`t-tile ${r.lateMinutes ? 'accent' : 'ok'}`}>
              <I.clock size={18} />
            </span>
            <div className="body">
              <div className="title">{dateTiny(r.date)}</div>
              <div className="sub">
                {clockLabel(r.checkIn)} – {r.checkOut ? clockLabel(r.checkOut) : '—'}
                {r.breakMinutes ? ` · ${hourly ? 'خروج' : 'استراحة'} ${r.breakMinutes} د` : ''}
                {r.autoClosed ? ' · إغلاق تلقائي' : ''}
                {r.inMethod === 'geo' || r.outMethod === 'geo' ? ' · بالموقع' : ''}
                {r.edited ? ' · معدّل' : ''}
              </div>
            </div>
            <div className="end">
              <b className="num ltr">{hhmm(r.workedMinutes)}</b>
              <small className={r.overtimeMinutes ? 'ot' : undefined}>
                {hourly ? '' : r.overtimeMinutes ? `+${dur(r.overtimeMinutes)} أوفر` : r.lateMinutes ? `تأخير ${dur(r.lateMinutes)}` : r.overMinutes ? `تجاوز ${r.overMinutes} د` : 'منضبط'}
              </small>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

export type { AttendState };
