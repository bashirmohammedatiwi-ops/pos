import { useEffect, useState } from 'react';
import { I, Segmented, Sheet, Switch, toast } from '../kit';
import { haptic, openExternal, readLocation, type GeoFix } from '../native';
import { managerAttendApi, relTime, type AttendSettings, type ShopSite } from '../work';

/* ─────────────────────────────────────────────────────────────────────────────
 * البديل بالموقع: حين تتعذّر شبكة المحل (عطل راوتر، تغيّر الإنترنت…) يسجّل الموظف بموقع هاتفه
 * داخل دائرة حول المحل. المدير يحفظ موقع المحل من هاتفه وهو داخله، ويحدد نصف القطر والدقة المطلوبة.
 * ───────────────────────────────────────────────────────────────────────────── */

/** المسافة بالأمتار (هافرساين) */
export function meters(a1: number, o1: number, a2: number, o2: number) {
  const r = (d: number) => (d * Math.PI) / 180;
  const x = Math.sin(r(a2 - a1) / 2) ** 2 + Math.cos(r(a1)) * Math.cos(r(a2)) * Math.sin(r(o2 - o1) / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(x)));
}

/** يقرأ إحداثيات من نص: «33.31, 44.36» أو رابط خرائط Google (@lat,lng أو q=lat,lng أو !3dlat!4dlng) */
export function parseCoords(text: string): { lat: number; lng: number } | null {
  const t = text.trim();
  const pats = [/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/, /@(-?\d+(?:\.\d+)?),\s*(-?\d+(?:\.\d+)?)/, /[?&](?:q|query|ll|destination)=(-?\d+(?:\.\d+)?)(?:,|%2C)\s*(-?\d+(?:\.\d+)?)/i, /(-?\d{1,2}\.\d+)\s*[,،\s]\s*(-?\d{1,3}\.\d+)/];
  for (const p of pats) {
    const m = t.match(p);
    if (m) {
      const lat = Number(m[1]);
      const lng = Number(m[2]);
      if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)) return { lat, lng };
    }
  }
  return null;
}

const mapUrl = (lat: number, lng: number) => `https://www.google.com/maps/search/?api=1&query=${lat},${lng}`;
const fmtCoord = (n: number) => n.toFixed(6);

/** رسم صغير: دائرة المحل ونقطة الهاتف بالنسبة لها (بلا خرائط خارجية) */
function Radar({ radius, me }: { radius: number; me?: { dist: number; bearing: number; acc: number } | null }) {
  const R = 64;
  const span = Math.max(radius * 1.6, me ? me.dist * 1.15 + me.acc : 0, 40);
  const k = R / span;
  const rr = radius * k;
  const mx = me ? 80 + Math.sin(me.bearing) * me.dist * k : 0;
  const my = me ? 80 - Math.cos(me.bearing) * me.dist * k : 0;
  const inside = me ? me.dist <= radius : false;
  return (
    <svg className="t-radar" viewBox="0 0 160 160" role="img" aria-label={me ? `أنت على بعد ${Math.round(me.dist)} متر من مركز المحل` : 'دائرة المحل'}>
      <circle cx="80" cy="80" r={R} className="grid" />
      <circle cx="80" cy="80" r={R / 2} className="grid" />
      <circle cx="80" cy="80" r={rr} className="zone" />
      <circle cx="80" cy="80" r="4" className="center" />
      {me && (
        <>
          <circle cx={mx} cy={my} r={Math.max(4, me.acc * k)} className={`acc ${inside ? 'in' : 'out'}`} />
          <circle cx={mx} cy={my} r="4.5" className={`me ${inside ? 'in' : 'out'}`} />
        </>
      )}
      <text x="80" y="154" textAnchor="middle">
        نصف القطر {radius} م
      </text>
    </svg>
  );
}

type Draft = { id?: number; name: string; coords: string; radius: number; isActive: boolean };

function SiteSheet({ draft, onClose, onSaved }: { draft: Draft | null; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState<Draft | null>(draft);
  const [busy, setBusy] = useState(false);
  const [fix, setFix] = useState<GeoFix | null>(null);
  const [locating, setLocating] = useState<number | null | false>(false);
  useEffect(() => {
    setF(draft);
    setFix(null);
    setLocating(false);
  }, [draft]);
  const pt = f ? parseCoords(f.coords) : null;
  const me = pt && fix ? { dist: meters(pt.lat, pt.lng, fix.lat, fix.lng), bearing: Math.atan2(fix.lng - pt.lng, fix.lat - pt.lat), acc: fix.accuracy } : null;

  async function locate(fill: boolean) {
    setLocating(null);
    const r = await readLocation({ timeoutMs: 20000, goodAccuracy: 12, onProgress: acc => setLocating(acc) });
    setLocating(false);
    if ('error' in r) {
      haptic('error');
      toast(r.error === 'denied' ? 'اسمح بالوصول إلى الموقع ثم أعد المحاولة' : r.error === 'off' ? 'شغّل خدمة الموقع (GPS) في الهاتف' : r.error === 'insecure' ? 'تحديد الموقع يعمل من الرابط الآمن فقط' : 'تعذّر تحديد موقعك — أعد المحاولة قرب الباب');
      return;
    }
    setFix(r.fix);
    haptic('success');
    if (fill) setF(x => (x ? { ...x, coords: `${fmtCoord(r.fix.lat)}, ${fmtCoord(r.fix.lng)}` } : x));
    if (r.fix.accuracy > 25) toast(`الدقة ±${r.fix.accuracy} م — للأفضل قف وسط المحل وأعد التحديد`);
  }

  async function save() {
    if (!f) return;
    if (!pt) return toast('أدخل الإحداثيات أو اضغط «موقعي الآن»');
    setBusy(true);
    try {
      await managerAttendApi.saveSite({ name: f.name.trim() || 'المحل', lat: pt.lat, lng: pt.lng, radius: f.radius, isActive: f.isActive }, f.id);
      haptic('success');
      toast('حُفظ موقع المحل');
      onSaved();
    } catch (e) {
      haptic('error');
      toast(e instanceof Error ? e.message : 'تعذر الحفظ');
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!f?.id) return;
    if (!window.confirm('حذف موقع المحل؟ لن يعمل التسجيل بالموقع حتى يُضاف موقع آخر.')) return;
    setBusy(true);
    try {
      await managerAttendApi.deleteSite(f.id);
      haptic('success');
      onSaved();
    } catch (e) {
      toast(e instanceof Error ? e.message : 'تعذر الحذف');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet open={!!draft} onClose={() => !busy && onClose()} title={f?.id ? 'تعديل موقع المحل' : 'موقع المحل'} subtitle="التسجيل بالموقع يُقبل داخل هذه الدائرة فقط">
      {f && (
        <div className="t-geo-form">
          <Radar radius={f.radius} me={me} />
          {me && (
            <div className={`t-geo-me ${me.dist <= f.radius ? 'in' : 'out'}`}>
              {me.dist <= f.radius ? <I.check size={15} /> : <I.info size={15} />} أنت على بعد {Math.round(me.dist)} م من المركز (دقة ±{fix?.accuracy} م)
              {me.dist <= f.radius ? ' — داخل الدائرة' : ' — خارج الدائرة'}
            </div>
          )}
          <label className="t-field">
            <span>الاسم</span>
            <input className="t-input sm" maxLength={80} value={f.name} onChange={e => setF({ ...f, name: e.target.value })} placeholder="مثال: ديما الحياة — المنصور" />
          </label>
          <div className="t-field">
            <span>الإحداثيات</span>
            <div className="t-geo-coords">
              <input
                className="t-input sm num ltr"
                value={f.coords}
                onChange={e => setF({ ...f, coords: e.target.value })}
                placeholder="33.312805, 44.361488 أو رابط خرائط Google"
                inputMode="text"
                dir="ltr"
              />
              <button type="button" className="t-btn sm press" disabled={locating !== false} onClick={() => void locate(true)}>
                {locating !== false ? <span className="spinner" /> : (
                  <>
                    <I.pin size={16} /> موقعي الآن
                  </>
                )}
              </button>
            </div>
            <small className="t-geo-hint">
              {locating !== false
                ? locating == null
                  ? 'جارٍ تحديد موقعك…'
                  : `الدقة الحالية ±${locating} م…`
                : pt
                  ? (
                    <button type="button" className="t-geo-link" onClick={() => void openExternal(mapUrl(pt.lat, pt.lng))}>
                      عرض على الخريطة للتأكد
                    </button>
                  )
                  : f.coords
                    ? 'لم تُفهم الإحداثيات — الصق رابط خرائط Google أو اكتبها هكذا: 33.3128, 44.3614'
                    : 'قف داخل المحل واضغط «موقعي الآن»، أو الصق رابط الموقع من خرائط Google.'}
            </small>
          </div>
          <div className="t-field">
            <span>
              نصف القطر المسموح: <b className="num">{f.radius} م</b>
            </span>
            <input type="range" className="t-range" min={20} max={300} step={5} value={f.radius} onChange={e => setF({ ...f, radius: Number(e.target.value) })} aria-label="نصف القطر بالأمتار" />
            <small className="t-geo-hint">يُنصح بـ 50–100 م: يغطي المحل ومدخله، ولا يقبل من الشارع البعيد. (يُضاف تسامح صغير بقدر دقة الهاتف حتى 25 م)</small>
          </div>
          <div className="t-card" style={{ padding: '4px 14px' }}>
            <div className="t-check" style={{ cursor: 'default' }}>
              <span style={{ flex: 1 }}>مفعّل</span>
              <Switch label="مفعّل" on={f.isActive} onChange={v => setF({ ...f, isActive: v })} />
            </div>
          </div>
          {pt && !fix && (
            <button type="button" className="t-geo-link" disabled={locating !== false} onClick={() => void locate(false)}>
              اختبر: هل أنا داخل الدائرة الآن؟
            </button>
          )}
          <div className="t-actions">
            {f.id ? (
              <button type="button" className="t-btn plain press danger-text" disabled={busy} onClick={() => void remove()}>
                حذف
              </button>
            ) : (
              <button type="button" className="t-btn plain press" disabled={busy} onClick={onClose}>
                إلغاء
              </button>
            )}
            <button type="button" className="t-btn press" disabled={busy || !pt} onClick={() => void save()}>
              {busy ? <span className="spinner" /> : 'حفظ الموقع'}
            </button>
          </div>
        </div>
      )}
    </Sheet>
  );
}

/** قسم «البديل بالموقع» في شاشة شبكات المحل */
export function GeoSites({ sites, settings, canEdit, onChanged }: { sites: ShopSite[] | undefined; settings: AttendSettings | undefined; canEdit: boolean; onChanged: () => void }) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  // خادم أقدم لا يعرف المواقع
  if (!sites || !settings) return null;
  const on = !!settings.geoFallback;
  const active = sites.filter(s => s.isActive).length;

  async function put(b: Partial<AttendSettings>, msg: string) {
    setSaving(true);
    try {
      await managerAttendApi.saveSettings(b);
      haptic('success');
      toast(msg);
      onChanged();
    } catch (e) {
      haptic('error');
      toast(e instanceof Error ? e.message : 'تعذر الحفظ');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="t-section">
      <div className="t-section-head">
        <h2>البديل: التسجيل بالموقع</h2>
        <small>{on && active ? 'مفعّل' : 'متوقف'}</small>
      </div>
      <div className="t-card t-geo-card">
        <div className="t-check" style={{ cursor: 'default' }}>
          <span className={`t-tile ${on && active ? 'ok' : 'mute'}`}>
            <I.pin size={18} />
          </span>
          <span style={{ flex: 1 }}>
            <b>عند تعذّر شبكة المحل</b>
            <small>يسجّل الموظف بموقع هاتفه داخل دائرة المحل، ويُعلَّم السجل «بالموقع»</small>
          </span>
          {canEdit && (
            <Switch
              label="تفعيل البديل بالموقع"
              on={on}
              onChange={v => {
                if (v && !active) {
                  toast('أضف موقع المحل أولاً');
                  return;
                }
                if (!saving) void put({ geoFallback: v }, v ? 'فُعّل التسجيل بالموقع عند تعذّر الشبكة' : 'أُوقف التسجيل بالموقع');
              }}
            />
          )}
        </div>
        {on && !active && <p className="t-geo-warn">لا موقع مفعّل للمحل — البديل لن يعمل حتى تضيف موقعاً.</p>}
        {canEdit && (
          <>
            <div className="t-geo-row">
              <span>أسوأ دقة مقبولة للموقع</span>
              <Segmented
                items={[
                  { id: '30', label: '30 م' },
                  { id: '60', label: '60 م' },
                  { id: '100', label: '100 م' },
                ]}
                value={String([30, 60, 100].reduce((b, x) => (Math.abs(x - (settings.geoMaxAccuracy ?? 60)) < Math.abs(b - (settings.geoMaxAccuracy ?? 60)) ? x : b), 60)) as '30' | '60' | '100'}
                onChange={v => !saving && void put({ geoMaxAccuracy: Number(v) }, `الدقة المطلوبة ±${v} م`)}
              />
            </div>
            <div className="t-check" style={{ cursor: 'default' }}>
              <span style={{ flex: 1 }}>إشعاري بكل تسجيل يتمّ بالموقع</span>
              <Switch label="إشعار المدراء" on={settings.geoNotify !== false} onChange={v => !saving && void put({ geoNotify: v }, v ? 'ستصلك إشعارات التسجيل بالموقع' : 'أُوقفت إشعارات التسجيل بالموقع')} />
            </div>
          </>
        )}
      </div>

      <div className="t-list" style={{ marginTop: 10 }}>
        {sites.map(s => (
          <div key={s.id} className="t-row">
            <span className={`t-tile ${s.isActive ? 'accent' : 'mute'}`}>
              <I.pin size={18} filled />
            </span>
            <div className="body">
              <div className="title">
                {s.name}
                {!s.isActive && ' · متوقف'}
              </div>
              <div className="sub">نصف القطر {s.radius} م · يُقبل التسجيل داخل هذه الدائرة</div>
              <div className="sub">
                {s.createdBy?.replace(/^manager:/, '')} · {relTime(s.createdAt)}
              </div>
            </div>
            <button type="button" className="t-icon-btn ghost press" aria-label="الخريطة" onClick={() => void openExternal(mapUrl(s.lat, s.lng))}>
              <I.target size={18} />
            </button>
            {canEdit && (
              <button
                type="button"
                className="t-icon-btn ghost press"
                aria-label="تعديل"
                onClick={() => (haptic('tap'), setDraft({ id: s.id, name: s.name, coords: `${fmtCoord(s.lat)}, ${fmtCoord(s.lng)}`, radius: s.radius, isActive: s.isActive }))}
              >
                <I.chevron size={18} />
              </button>
            )}
          </div>
        ))}
      </div>
      {canEdit && (
        <button
          type="button"
          className="t-btn block press"
          style={{ marginTop: 10 }}
          onClick={() => (haptic('tap'), setDraft({ name: sites.length ? '' : 'المحل', coords: '', radius: 70, isActive: true }))}
        >
          <I.pin size={18} /> {sites.length ? 'إضافة موقع آخر' : 'إضافة موقع المحل'}
        </button>
      )}
      <SiteSheet draft={draft} onClose={() => setDraft(null)} onSaved={() => (setDraft(null), onChanged())} />
    </section>
  );
}
