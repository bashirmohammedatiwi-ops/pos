import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { API_BASE, apiUrl, isNative } from '../config';
import { cleanName, cleanNames } from '../names';
import { getTeamMe, getTeamToken, type TeamStaff } from '../team';

/* ─────────────────────────────────────────────────────────────────────────────
 * وحدات العمل في التطبيق: التبليغات، الإعلانات، الدوام والإجازات، رفع الصور،
 * والقناة الحية (SSE) — للموظف (رمز الفريق) وللمدير (رمز المدير).
 * ───────────────────────────────────────────────────────────────────────────── */

export const MANAGER_TOKEN = 'fot_manager_token';
export const MANAGER_ME = 'fot_manager_me';

export type Role = 'staff' | 'manager';

/** المسؤول من الموظفين: يفتح واجهة الإدارة بحسابه العادي (الخادم يحصره في صلاحياته وفريقه) */
export function supervisorMode() {
  try {
    return !localStorage.getItem(MANAGER_TOKEN) && !!getTeamToken() && !!getTeamMe()?.supervisor;
  } catch {
    return false;
  }
}
export function getManagerToken() {
  try {
    return localStorage.getItem(MANAGER_TOKEN) || (supervisorMode() ? getTeamToken() : null);
  } catch {
    return null;
  }
}
export function getManagerMe(): { id: number; username: string; displayName: string } | null {
  try {
    if (supervisorMode()) {
      const me = getTeamMe();
      return me ? { id: me.id, username: me.code, displayName: cleanName(me.name) } : null;
    }
    const raw = localStorage.getItem(MANAGER_ME);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
export function clearManager() {
  try {
    localStorage.removeItem(MANAGER_TOKEN);
    localStorage.removeItem(MANAGER_ME);
  } catch {
    /* ignore */
  }
  snapCache.clear();
}

/* ═════════════ آخر بيانات معروضة (فتح فوري) ═════════════
 * الشاشات الثقيلة (الصناديق، مبيعات الإداري، حركة الأموال) تعرض آخر ما حُمّل فوراً ثم تُحدّث بصمت.
 * يُمسح عند الخروج. القيمة مع وقت حفظها حتى تُعرض «آخر تحديث قبل…». */
const SNAP_PREFIX = 'deema.snap.';
/** الموقع يعرّف نفسه للخادم: لا يقرأ الواي فاي، فرسائل الحضور تخصه */
const CLIENT: 'web' | undefined = isNative() ? undefined : 'web';

export const snapCache = {
  get<T>(key: string, maxAgeMs = 3 * 86_400_000): { at: number; data: T } | null {
    try {
      const raw = localStorage.getItem(SNAP_PREFIX + key);
      if (!raw) return null;
      const v = JSON.parse(raw) as { at: number; data: T };
      return Date.now() - v.at < maxAgeMs ? v : null;
    } catch {
      return null;
    }
  },
  set(key: string, data: unknown) {
    try {
      localStorage.setItem(SNAP_PREFIX + key, JSON.stringify({ at: Date.now(), data }));
    } catch {
      // التخزين ممتلئ: نمسح اللقطات القديمة ونكتفي
      snapCache.clear();
    }
  },
  clear() {
    try {
      for (const k of Object.keys(localStorage)) if (k.startsWith(SNAP_PREFIX)) localStorage.removeItem(k);
    } catch {
      /* ignore */
    }
  },
};

/* ═════════════ الأنواع ═════════════ */
export interface Notif {
  id: number;
  type: string;
  title: string;
  body?: string | null;
  image?: string | null;
  link?: string | null;
  data?: Record<string, unknown> | null;
  readAt?: string | null;
  createdAt: string;
  /** يتطلب تأكيد الاستلام من الموظف */
  requiresAck?: boolean;
  ackAt?: string | null;
}
/** تبليغ أو إعلان ينتظر تأكيد الموظف */
export interface PendingAck {
  key: string;
  kind: 'notif' | 'post';
  id: number;
  title: string;
  body?: string | null;
  image?: string | null;
  from: string;
  createdAt: string;
  postKind?: string;
}
export interface Post {
  id: number;
  kind: 'news' | 'offer' | 'instruction' | 'congrats' | 'alert' | string;
  title: string;
  body?: string | null;
  images: string[];
  pinned: boolean;
  requiresAck: boolean;
  expiresAt?: string | null;
  createdBy?: string | null;
  createdAt: string;
  read: boolean;
  acked: boolean;
  // للمدير
  audienceLabel?: string;
  targetCount?: number;
  readCount?: number;
  ackCount?: number;
  expired?: boolean;
}
export interface DayState {
  date: string;
  weekday: string;
  off: boolean;
  reason: null | 'weekly' | 'swap' | 'swapped-in' | 'hours' | 'day' | 'sick' | 'urgent';
  leaveId?: number | null;
}
export type LeaveType = 'swap' | 'day' | 'sick' | 'urgent' | 'hours';
export interface LeaveReq {
  id: number;
  staffId: number;
  staffName: string;
  staffKind?: string | null;
  sectionName?: string | null;
  type: LeaveType;
  typeLabel: string;
  dateFrom?: string | null;
  dateTo?: string | null;
  swapFrom?: string | null;
  swapTo?: string | null;
  timeFrom?: string | null;
  timeTo?: string | null;
  reason?: string | null;
  attachment?: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  decidedBy?: string | null;
  decidedNote?: string | null;
  decidedAt?: string | null;
  createdAt: string;
}
export interface MonthBalance {
  month: string;
  allowance: number;
  approved: number;
  pending: number;
  left: number;
}
export interface MyLeave {
  today: string;
  weeklyOff: number;
  plan?: 'weekly' | 'monthly' | 'hourly';
  /** رصيد هذا الشهر والقادم لمن إجازاته شهرية */
  monthly?: MonthBalance[] | null;
  days: DayState[];
  requests: LeaveReq[];
  types: Record<LeaveType, string>;
}
export interface Overview {
  today: string;
  weekday: string;
  staffCount: number;
  offToday: { staffId: number; name: string; kind: string; reason: string }[];
  partial: { staffId: number; name: string; kind: string; timeFrom?: string; timeTo?: string }[];
  pending: number;
  devices: number;
  active7: number;
  posts: Post[];
}
export interface DirStaff {
  id: number;
  code: string;
  name: string;
  kind: string;
  jobTitle?: string | null;
  sectionId?: number | null;
  sectionName?: string | null;
  isActive: boolean;
  weeklyOff: number;
  plan?: 'weekly' | 'monthly' | 'hourly';
  monthlyDays?: number | null;
  device?: string | null;
  lastSeen?: string | null;
}
export interface Audience {
  all?: boolean;
  kinds?: string[];
  sections?: number[];
  staff?: number[];
}

/** صلاحيات المدير (الافتراضي: كلها) */
export interface ManagerPerms {
  approveLeave: boolean;
  viewAttendance: boolean;
  editAttendance: boolean;
  sendPosts: boolean;
  manageChat: boolean;
  viewSales: boolean;
  viewInvoices?: boolean;
  viewPay?: boolean;
  /** دوام المدراء: ساعات كل مدير ومخطط حضوره */
  viewManagers?: boolean;
  /** الصناديق: الأرصدة والحركات من الإداري (مطفأة افتراضياً — مالية حساسة) */
  viewCash?: boolean;
}
export const ALL_PERMS: ManagerPerms = { approveLeave: true, viewAttendance: true, editAttendance: true, sendPosts: true, manageChat: true, viewSales: true, viewInvoices: true, viewPay: true, viewManagers: true, viewCash: false };
/** المسؤول: كل شيء مطفأ حتى يصل رد الخادم */
export const NO_PERMS: ManagerPerms = { approveLeave: false, viewAttendance: false, editAttendance: false, sendPosts: false, manageChat: false, viewSales: false, viewInvoices: false, viewPay: false, viewManagers: false, viewCash: false };
const PermsCtx = createContext<ManagerPerms>(ALL_PERMS);
export const PermsProvider = PermsCtx.Provider;
export const usePerms = () => useContext(PermsCtx);

export const LEAVE_LABEL: Record<LeaveType, string> = {
  swap: 'تبديل العطلة',
  day: 'إجازة',
  sick: 'إجازة مرضية',
  urgent: 'إجازة طارئة',
  hours: 'استئذان',
};
export const STATUS_LABEL: Record<LeaveReq['status'], string> = {
  pending: 'بانتظار الموافقة',
  approved: 'مقبول',
  rejected: 'مرفوض',
  cancelled: 'ملغى',
};
export const POST_KIND: Record<string, { label: string; tone: '' | 'accent' | 'ok' | 'bad' | 'mute' }> = {
  news: { label: 'خبر', tone: '' },
  offer: { label: 'عرض', tone: 'accent' },
  instruction: { label: 'تعليمات', tone: 'mute' },
  congrats: { label: 'تهنئة', tone: 'ok' },
  alert: { label: 'تنبيه', tone: 'bad' },
};
/** السبت أولاً — نفس ترتيب الخادم (البت 0 = السبت) */
export const WEEK_DAYS = ['السبت', 'الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة'];
export const offNames = (mask: number) => WEEK_DAYS.filter((_, i) => (mask >> i) & 1);
const SHORT_DAY: Record<string, string> = { السبت: 'سبت', الأحد: 'أحد', الاثنين: 'إثنين', الثلاثاء: 'ثلاثاء', الأربعاء: 'أربعاء', الخميس: 'خميس', الجمعة: 'جمعة' };
/** اسم اليوم بلا «ال» للخلايا الضيقة */
export const shortDay = (weekday: string) => SHORT_DAY[weekday] ?? weekday;

/* ═════════════ الطلبات ═════════════ */
export class HttpError extends Error {
  status: number;
  /** رمز الخطأ من الخادم (network/device…) وحالة البديل بالموقع إن وُجد */
  code?: string;
  geo?: 'available' | 'rejected';
  constructor(message: string, status: number, extra?: { code?: string; geo?: 'available' | 'rejected' }) {
    super(message);
    this.status = status;
    this.code = extra?.code;
    this.geo = extra?.geo;
  }
}

async function call<T>(role: Role, path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const token = role === 'manager' ? getManagerToken() : getTeamToken();
  let res: Response;
  try {
    res = await fetch(apiUrl(path), {
      method: init?.method ?? 'GET',
      headers: {
        Accept: 'application/json',
        ...(init?.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: init?.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  } catch {
    throw new HttpError('لا اتصال بالخادم — تحقق من الإنترنت', 0);
  }
  const text = await res.text();
  let body: unknown = null;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* ليس JSON */
  }
  if (!res.ok) {
    if (res.status === 404 && !(body as { error?: string })?.error) throw new HttpError('الخادم لا يدعم هذه الميزة بعد — حدّث الـ VPS', 404);
    const b = body as { error?: string; code?: string; geo?: 'available' | 'rejected' } | null;
    throw new HttpError(b?.error || 'تعذر الاتصال', res.status, { code: b?.code, geo: b?.geo });
  }
  if (body === null && text.trimStart().startsWith('<')) throw new HttpError('الخادم لا يدعم هذه الميزة بعد — حدّث الـ VPS', 404);
  return cleanNames(body as T);
}

export const staffApi = {
  notifications: (before?: number) => call<{ items: Notif[]; unread: number }>('staff', `/api/team/notifications${before ? `?before=${before}` : ''}`),
  read: (b: { ids?: number[]; all?: boolean }) => call<{ unread: number }>('staff', '/api/team/notifications/read', { method: 'POST', body: b }),
  posts: () => call<Post[]>('staff', '/api/team/posts'),
  readPost: (id: number, ack = false) => call<Post>('staff', `/api/team/posts/${id}/${ack ? 'ack' : 'read'}`, { method: 'POST', body: {} }),
  /** ما ينتظر تأكيد استلامي (تبليغات وإعلانات) */
  acks: () => call<{ items: PendingAck[]; nagMinutes?: number }>('staff', '/api/team/acks'),
  ackNotif: (id: number) => call<{ ok: true; pending: PendingAck[] }>('staff', `/api/team/notifications/${id}/ack`, { method: 'POST', body: {} }),
  leave: () => call<MyLeave>('staff', '/api/team/leave'),
  me: () => call<TeamStaff & { supervisorPerms?: ManagerPerms | null }>('staff', '/api/team/me'),
  requestLeave: (b: Record<string, unknown>) => call<LeaveReq>('staff', '/api/team/leave', { method: 'POST', body: b }),
  cancelLeave: (id: number) => call<{ ok: true }>('staff', `/api/team/leave/${id}/cancel`, { method: 'POST', body: {} }),
  upload: (dataUrl: string, purpose?: 'chat') => call<{ url: string }>('staff', '/api/team/media', { method: 'POST', body: { data: dataUrl, purpose } }),
  /** تقرير طبي: يُحفظ خاصاً ويعود برابط موقّع قصير العمر */
  uploadLeave: (dataUrl: string) => call<{ url: string }>('staff', '/api/team/media', { method: 'POST', body: { data: dataUrl, purpose: 'leave' } }),
};

export const managerApi = {
  me: () => call<{ id: number; username: string; displayName: string; unread: number; perms?: ManagerPerms; sections?: number[] }>('manager', '/api/team/m/me'),
  overview: () => call<Overview>('manager', '/api/team/m/overview'),
  directory: () => call<DirStaff[]>('manager', '/api/team/m/directory'),
  leave: (status: 'pending' | 'all' | 'approved' | 'rejected') => call<LeaveReq[]>('manager', `/api/team/m/leave?status=${status}`),
  decide: (id: number, approve: boolean, note?: string) => call<LeaveReq>('manager', `/api/team/m/leave/${id}/decide`, { method: 'POST', body: { approve, note } }),
  setWeeklyOff: (id: number, daysMask: number) => call<{ daysMask: number }>('manager', `/api/team/m/staff/${id}/weekly-off`, { method: 'PUT', body: { daysMask } }),
  schedule: (id: number) => call<{ weeklyOff: number; days: DayState[] }>('manager', `/api/team/m/staff/${id}/schedule?days=28`),
  posts: () => call<Post[]>('manager', '/api/team/m/posts'),
  savePost: (b: Record<string, unknown>, id?: number) => call<Post>('manager', id ? `/api/team/m/posts/${id}` : '/api/team/m/posts', { method: id ? 'PUT' : 'POST', body: b }),
  deletePost: (id: number) => call<{ ok: true }>('manager', `/api/team/m/posts/${id}`, { method: 'DELETE' }),
  readers: (id: number) => call<{ staffId: number; name: string; kind: string; readAt?: string | null; ackAt?: string | null }[]>('manager', `/api/team/m/posts/${id}/readers`),
  notify: (b: { title: string; body?: string; image?: string | null; audience: Audience; requiresAck?: boolean }) => call<{ count: number }>('manager', '/api/team/m/notify', { method: 'POST', body: b }),
  notifyLog: () => call<BroadcastRow[]>('manager', '/api/team/m/notify/log'),
  notifyReaders: (id: number) => call<{ staffId: number; name: string; kind: string; readAt?: string | null; ackAt?: string | null }[]>('manager', `/api/team/m/notify/${id}/readers`),
  notifications: (before?: number) => call<{ items: Notif[]; unread: number }>('manager', `/api/team/m/notifications${before ? `?before=${before}` : ''}`),
  read: (b: { ids?: number[]; all?: boolean }) => call<{ unread: number }>('manager', '/api/team/m/notifications/read', { method: 'POST', body: b }),
  upload: (dataUrl: string, purpose?: 'chat') => call<{ url: string }>('manager', '/api/team/m/media', { method: 'POST', body: { data: dataUrl, purpose } }),
};

export interface BroadcastRow {
  id: number;
  title: string;
  body?: string;
  audienceLabel: string;
  targetCount: number;
  readCount: number;
  requiresAck?: boolean;
  ackCount?: number;
  createdBy?: string;
  createdAt: string;
}
/** اسم من قرّر أو أرسل: «manager:سارة» ← «سارة»، وحساب لوحة التحكم ← «الإدارة» */
export function byName(by?: string | null) {
  if (!by) return 'الإدارة';
  if (/^(manager|supervisor):/.test(by)) return by.replace(/^(manager|supervisor):/, '');
  return /^(admin|system)$/i.test(by) ? 'الإدارة' : by;
}

/* ═════════════ الصناديق (من الإداري عبر سيرفر المحل — صلاحية viewCash) ═════════════ */
export interface CashDay {
  date: string;
  in: number;
  out: number;
  count: number;
  /** الرصيد في نهاية اليوم */
  closing: number;
}
export interface CashBox {
  seq: number;
  num: string;
  name: string;
  /** عملة الصندوق وحركاته */
  currency: 'IQD' | 'USD';
  /** من الصناديق البارزة (الدولار، الخشن، الناعم، بطاقة كي) */
  featured: boolean;
  /** النقد الآن: المثبّت + الحركات بعده */
  balance: number;
  ledgerBalance: number;
  fixDate?: string | null;
  fixBalance?: number | null;
  todayIn: number;
  todayOut: number;
  todayCount: number;
  /** آخر 14 يوماً، الأحدث أولاً */
  days: CashDay[];
  /** مختار لـ«عرض المزيد» من لوحة التحكم */
  extra?: boolean;
}
/** صندوق كاشير يعمل اليوم — من فواتير المحل مباشرة */
export interface CashierLive {
  seq: number;
  cashiers: string[];
  pos?: string | null;
  section?: string | null;
  lastSeen?: string | null;
  online: boolean;
  sales: number;
  salesTotal: number;
  returns: number;
  returnsTotal: number;
  gifts: number;
  /** النقد المتوقع في الدرج: المبيعات − المرتجعات */
  cash: number;
  cardCount: number;
  cardTotal: number;
  /** النقد + البطاقة */
  total: number;
  discount: number;
  voids: number;
  voidsAmount: number;
  pieces: number;
  firstAt?: string | null;
  lastAt?: string | null;
  /** صافي كل ساعة 0–23 */
  hours: number[];
}
export interface CashBoxes {
  today: string | null;
  boxes: CashBox[];
  featured: string[];
  /** صناديق «عرض المزيد» بترتيبها؛ null = تلقائي (كل كاشير يعمل اليوم) */
  extra?: string[] | null;
  /** صناديق الكاشير العاملة اليوم (سيرفر محل أحدث) */
  cashiers?: CashierLive[] | null;
  receivedAt: string | null;
  /** سيرفر المحل لم يرفع منذ دقائق */
  stale: boolean;
  shopOnline: boolean;
  error: string | null;
}
export interface CashLine {
  seq: number;
  num: string;
  date: string;
  time?: string | null;
  description: string;
  in: number;
  out: number;
  /** الرصيد بعد الحركة */
  balance: number;
  /** الحساب المقابل */
  other?: string | null;
  billNum?: string | null;
  rate?: number | null;
}
export interface CashStatement {
  box: CashBox;
  from: string;
  to: string;
  opening: number;
  closing: number;
  totalIn: number;
  totalOut: number;
  count: number;
  truncated: boolean;
  lines: CashLine[];
  days: CashDay[];
}
/** حساب مقابل في حركة الصناديق: من أين جاء المال وإلى أين ذهب */
export interface CashFlowRow {
  seq: number;
  num: string;
  name: string;
  group: string;
  groupSeq: number;
  in: number;
  out: number;
  count: number;
  /** صندوق آخر: تحويل داخلي */
  transfer: boolean;
}
export interface CashFlowGroup {
  seq: number;
  name: string;
  in: number;
  out: number;
  count: number;
  transfer: boolean;
}
export interface CashFlowCurrency {
  currency: 'IQD' | 'USD';
  in: number;
  out: number;
  transferIn: number;
  transferOut: number;
  groups: CashFlowGroup[];
  rows: CashFlowRow[];
}
export interface CashFlow {
  from: string;
  to: string;
  seq: number | null;
  scope: string;
  boxes: number;
  currencies: CashFlowCurrency[];
}
export interface CashAlerts {
  /** صرف كبير من صندوق بالدينار (0 = إيقاف) */
  bigOut: number;
  bigOutUsd: number;
  negative: boolean;
  dailyClose: boolean;
  closeAt: string;
}

export const cashApi = {
  boxes: () => call<CashBoxes>('manager', '/api/team/m/cash/boxes'),
  /** من أين جاء المال وإلى أين ذهب — كل الصناديق أو صندوق واحد */
  flow: (from: string, to: string, seq?: number | null) => call<CashFlow>('manager', '/api/team/m/cash/flow', { method: 'POST', body: seq ? { from, to, seq } : { from, to } }),
  alerts: () => call<CashAlerts>('manager', '/api/team/m/cash/alerts'),
  saveAlerts: (b: CashAlerts) => call<CashAlerts>('manager', '/api/team/m/cash/alerts', { method: 'PUT', body: b }),
  /** كشف صندوق لفترة — يُنفَّذ على سيرفر المحل لحظتها */
  statement: (seq: number, from: string, to: string) => call<CashStatement>('manager', '/api/team/m/cash/statement', { method: 'POST', body: { seq, from, to } }),
};

/* ═════════════ تقرير مبيعات الإداري (أشجار المواد والفروع) ═════════════ */
export interface EdSalesCat {
  salesQty: number;
  sales: number;
  /** القطع المهداة: فواتير الهدايا + البونص على فواتير البيع */
  giftsQty: number;
  gifts: number;
  returnsQty: number;
  returns: number;
  /** المبيعات − المردود */
  net: number;
  /** صافي الفترة السابقة المماثلة (مع المقارنة فقط) */
  prevNet?: number | null;
}
export interface EdSalesDay {
  date: string;
  sales: number;
  returns: number;
  gifts: number;
  net: number;
  invoices: number;
}
export interface EdSalesBranch {
  /** فارغ = فواتير بلا فرع (حسابات أخرى) */
  code: string;
  label: string;
  numbered: boolean;
  sales: number;
  returns: number;
  gifts: number;
  net: number;
  invoices: number;
}
export interface EdSalesNode {
  seq: number;
  num: string;
  name: string;
}
export interface EdSalesItem extends EdSalesCat {
  seq: number;
  num: string;
  name: string;
  leaf: boolean;
  barcode?: string | null;
  tree?: string | null;
  /** شجرة خارج إجمالي النظام (رقمها 1000 فأكثر) */
  excluded: boolean;
}
export interface EdSalesLine {
  date: string;
  invNum: string;
  kind: number;
  kindLabel: string;
  branch: string;
  account?: string | null;
  seller?: string | null;
  mat: number;
  matNum: string;
  matName: string;
  qty: number;
  bonus: number;
  price: number;
  total: number;
}
export interface EdSalesReport {
  from: string;
  to: string;
  at: string;
  branchFilter: string[];
  totals: EdSalesCat;
  invoices: number;
  excludedNet: number;
  days: EdSalesDay[];
  branches: EdSalesBranch[];
  node: EdSalesNode | null;
  path: EdSalesNode[];
  nodeTotals: EdSalesCat;
  items: EdSalesItem[];
  topMaterials: EdSalesItem[];
  lines: EdSalesLine[] | null;
  linesTruncated: boolean;
  search: string | null;
  /** الفترة السابقة المماثلة (مع المقارنة فقط) */
  prevFrom?: string | null;
  prevTo?: string | null;
  prevTotals?: EdSalesCat | null;
  prevNodeTotals?: EdSalesCat | null;
  prevDays?: EdSalesDay[] | null;
}
export const EDARI_SALES_MAX_DAYS = 93;
export const edariSalesApi = {
  /** يُنفَّذ على سيرفر المحل لحظتها (من الإداري مباشرة) */
  report: (b: { from: string; to: string; branches?: string[]; node?: number | null; q?: string; lines?: boolean; fresh?: boolean; compare?: boolean }) =>
    call<EdSalesReport>('manager', '/api/team/m/edari/sales', { method: 'POST', body: b }),
};

/* ═════════════ بصمة المدراء (بالساعات) ═════════════ */
export interface MgrSession {
  id: number;
  managerId: number;
  date: string;
  checkIn: string;
  checkOut?: string | null;
  minutes: number;
  autoClosed: boolean;
  edited: boolean;
  editedBy?: string | null;
  note?: string | null;
  inMethod?: AttendMethod | null;
  outMethod?: AttendMethod | null;
  inGeo?: AttendGeo | null;
  outGeo?: AttendGeo | null;
}
export interface MgrDay {
  date: string;
  weekday: string;
  minutes: number;
  sessions: MgrSession[];
}
export interface MgrSpan {
  from: string;
  to: string;
  minutes: number;
  days: number;
}
export interface MgrSelf {
  now: string;
  today: string;
  open: MgrSession | null;
  todayMinutes: number;
  week: MgrSpan;
  lastWeek: MgrSpan;
  month: MgrSpan;
  days: MgrDay[];
  network: AttendNet;
}
export interface MgrReportRow {
  managerId: number;
  name: string;
  username: string;
  isActive: boolean;
  minutes: number;
  days: number;
  open: boolean;
  openSince?: string | null;
  autoClosed: number;
  edited: number;
  daily: MgrDay[];
}
export interface MgrReport {
  from: string;
  to: string;
  today: string;
  totalMinutes: number;
  presentNow: number;
  rows: MgrReportRow[];
}
export const managerSelfApi = {
  state: () => call<MgrSelf>('manager', '/api/team/m/self-attend'),
  act: (action: 'in' | 'out', bssid?: string | null, geo?: GeoPayload) => call<MgrSelf>('manager', `/api/team/m/self-attend/${action}`, { method: 'POST', body: { bssid, client: CLIENT, ...(geo ? { geo } : {}) } }),
  report: (from: string, to: string) => call<MgrReport>('manager', `/api/team/m/mgr-attend?from=${from}&to=${to}`),
  save: (b: { managerId?: number; checkIn?: string; checkOut?: string | null; note?: string }, id?: number) =>
    call<MgrSession>('manager', id ? `/api/team/m/mgr-attend/${id}` : '/api/team/m/mgr-attend/manual', { method: id ? 'PUT' : 'POST', body: b }),
  remove: (id: number) => call<{ ok: true }>('manager', `/api/team/m/mgr-attend/${id}`, { method: 'DELETE' }),
};

/* ═════════════ الحضور والاستراحة ═════════════ */
/** تحقق الحضور: الشبكة، و geo = البديل بموقع الهاتف مفعّل (وفيه موقع للمحل) */
export interface AttendNet {
  enforced: boolean;
  configured: boolean;
  needsBssid: boolean;
  geo?: boolean;
  geoMaxAccuracy?: number;
}
export type AttendMethod = 'network' | 'geo';
/** الموقع المحفوظ مع تسجيل تمّ بالموقع */
export interface AttendGeo {
  lat: number;
  lng: number;
  acc: number | null;
  dist?: number;
  siteId?: number;
  siteName?: string;
  radius?: number;
}
/** موقع المحل للتسجيل البديل */
export interface ShopSite {
  id: number;
  name: string;
  lat: number;
  lng: number;
  radius: number;
  isActive: boolean;
  createdBy?: string | null;
  createdAt: string;
}
/** حقول الموقع المرسلة مع الطلب */
export type GeoPayload = { lat: number; lng: number; accuracy: number; ageMs: number; mocked?: boolean };
export interface BreakRec {
  id: number;
  startAt: string;
  endAt?: string | null;
  plannedMinutes: number;
  endsAt: string;
  overMinutes: number;
}
export interface AttendRec {
  id: number;
  date: string;
  checkIn: string;
  checkOut?: string | null;
  lateMinutes: number;
  autoClosed: boolean;
  /** سجّل حضوره خارج وقت دوامه */
  outsideShift?: boolean;
  /** طريقة التحقق عند الحضور/الانصراف */
  inMethod?: AttendMethod | null;
  outMethod?: AttendMethod | null;
  inGeo?: AttendGeo | null;
  outGeo?: AttendGeo | null;
  edited: boolean;
  note?: string | null;
  workedMinutes: number;
  overtimeMinutes?: number;
  breakMinutes: number;
  overMinutes: number;
  breaks: BreakRec[];
  // في السجل
  staffId?: number;
  staffName?: string;
  staffKind?: string | null;
  sectionName?: string | null;
}
export interface Shift {
  start: string;
  end: string;
  breakMinutes: number;
  /** الاستراحة كما كانت مقررة يوم السجل */
  plannedBreak?: number;
  maxBreaks: number;
  custom?: boolean;
  overtime?: boolean;
  overtimeRate?: number | null;
  /** حساب بالساعات: بلا وردية ولا تأخير ولا استراحة */
  hourly?: boolean;
}
export interface HoursSpan {
  from: string;
  to: string;
  minutes: number;
  pay: number | null;
  days: number;
}
export interface MyHours {
  rate: number | null;
  week: HoursSpan;
  lastWeek: HoursSpan;
  month: HoursSpan;
  weeks: HoursSpan[];
}
export interface HoursReport {
  from: string;
  to: string;
  showPay: boolean;
  totalMinutes: number;
  totalPay: number | null;
  rows: { staffId: number; name: string; kind: string; sectionName?: string | null; rate: number | null; minutes: number; pay: number | null; days: number; open: number; autoClosed: number; edited: number; noRate: number; weeks: HoursSpan[] }[];
}
export interface AttendState {
  now: string;
  /** نسخة خادم الفريق — غائبة في الخوادم القديمة التي لا تدعم الحضور الحالي */
  server?: string;
  today: string;
  /** يوم الوردية الجارية (الليلية تبقى على يوم بدايتها بعد منتصف الليل) */
  shiftDate?: string;
  day?: DayState | null;
  shift: Shift;
  attendance: AttendRec | null;
  openBreak: BreakRec | null;
  breakLeftMinutes: number;
  breaksLeft: number;
  history: AttendRec[];
  network: AttendNet;
  breakWarnMinutes?: number;
  /** الأوفر تايم هذا الشهر — null إن لم يكن مفعّلاً للموظف */
  overtime?: { monthMinutes: number; days: number; rate: number | null; pay: number | null } | null;
  /** ساعات الدوام والمستحق — لحساب الساعات فقط */
  hours?: MyHours | null;
}
export type BoardStatus = 'in' | 'break' | 'over' | 'out' | 'off' | 'soon' | 'missing' | 'absent' | 'hourly';
export interface BoardRow {
  /** دخل التطبيق: من لم يدخل لا يُعدّ غائباً */
  joined?: boolean;
  staffId: number;
  name: string;
  kind: string;
  sectionName?: string | null;
  shift: Shift;
  day?: DayState | null;
  status: BoardStatus;
  attendance: AttendRec | null;
  /** حضر في يوم عطلته أو إجازته */
  offDay?: boolean;
  /** سجّل حضوره خارج وقت دوامه */
  outside?: boolean;
}
export interface Board {
  date: string;
  now: string;
  rows: BoardRow[];
  counts: Record<'in' | 'break' | 'over' | 'out' | 'off' | 'missing' | 'soon' | 'late', number> & { notJoined?: number; notYet?: number; absent?: number; present?: number; offDay?: number; outside?: number };
  network: { enforced: boolean; count: number };
}
export interface ShopNetwork {
  id: number;
  name: string;
  bssid?: string | null;
  bssids?: string[];
  ip?: string | null;
  ipMode?: 'fixed' | 'auto';
  ssid?: string | null;
  isActive: boolean;
  createdBy?: string | null;
  createdAt: string;
}
export interface AttendSettings {
  enforceNetwork: boolean;
  shiftStart: string;
  shiftEnd: string;
  breakMinutes: number;
  maxBreaks: number;
  graceMinutes: number;
  earlyMinutes: number;
  autoCloseHours: number;
  breakWarnMinutes: number;
  geoFallback?: boolean;
  geoMaxAccuracy?: number;
  geoNotify?: boolean;
}

/** طلب واحد جارٍ: شاشة «دوامي» تطلب الحالة من عدة بطاقات في اللحظة نفسها */
let attendInflight: Promise<AttendState> | null = null;
export type MyMonthData = {
  month: string;
  row: SummaryRow | null;
  days: { date: string; before?: boolean; off: boolean; reason?: string | null; checkIn?: string | null; checkOut?: string | null; lateMinutes: number; workedMinutes: number; breakMinutes: number; overtimeMinutes: number; autoClosed: boolean }[];
  leaves: { type: string; n: number }[];
};
/** تجربة إشعارات الهاتف: count = الهواتف المسجلة، ok = ما قبله Firebase */
export const pushTest = (role: Role) => call<{ configured: boolean; count: number; ok: number }>(role, role === 'manager' ? '/api/team/m/push-test' : '/api/team/push-test', { method: 'POST', body: {} });
export const attendApi = {
  state: () => (attendInflight ??= call<AttendState>('staff', '/api/team/attend').finally(() => (attendInflight = null))),
  month: (month: string) => call<MyMonthData>('staff', `/api/team/attend/month?month=${month}`),
  probe: (bssid?: string | null) =>
    call<{ ok: boolean; ip: string; network: string | null; viaIp?: boolean; error: string | null; geo?: boolean }>('staff', `/api/team/attend/probe?${new URLSearchParams({ ...(bssid ? { bssid } : {}), ...(CLIENT ? { client: CLIENT } : {}) })}`),
  act: (action: 'in' | 'out' | 'break/start' | 'break/end', bssid?: string | null, deviceId?: string, geo?: GeoPayload) =>
    call<AttendState>('staff', `/api/team/attend/${action}`, { method: 'POST', body: { bssid, deviceId, client: CLIENT, ...(geo ? { geo } : {}) } }),
};
export const managerAttendApi = {
  board: () => call<Board>('manager', '/api/team/m/attend/board'),
  log: (from: string, to: string, staffId?: number) => call<AttendRec[]>('manager', `/api/team/m/attend/log?from=${from}&to=${to}${staffId ? `&staffId=${staffId}` : ''}`),
  settings: () => call<{ settings: AttendSettings; networks: ShopNetwork[]; sites?: ShopSite[]; shopIp?: { ip: string; at: string } | null }>('manager', '/api/team/m/attend/settings'),
  saveSettings: (b: Partial<AttendSettings>) => call<AttendSettings>('manager', '/api/team/m/attend/settings', { method: 'PUT', body: b }),
  saveSite: (b: { name: string; lat: number; lng: number; radius: number; isActive?: boolean }, id?: number) =>
    call<ShopSite>('manager', id ? `/api/team/m/sites/${id}` : '/api/team/m/sites', { method: id ? 'PUT' : 'POST', body: b }),
  deleteSite: (id: number) => call<{ ok: true }>('manager', `/api/team/m/sites/${id}`, { method: 'DELETE' }),
  capture: (b: { bssid?: string | null; ssid?: string | null; name?: string; ipOnly?: boolean; withIp?: boolean }) => call<ShopNetwork>('manager', '/api/team/m/networks/capture', { method: 'POST', body: b }),
  probe: (bssid?: string | null) =>
    call<{ ok: boolean; ip: string; bssid?: string | null; network: string | null; error: string | null }>('manager', `/api/team/m/networks/probe?${new URLSearchParams({ ...(bssid ? { bssid } : {}), ...(CLIENT ? { client: CLIENT } : {}) })}`),
  deleteNetwork: (id: number) => call<{ ok: true }>('manager', `/api/team/m/networks/${id}`, { method: 'DELETE' }),
  saveNetwork: (b: { name: string; ssid?: string | null; bssids?: string[]; bssid?: string | null; ip?: string | null; isActive?: boolean }, id?: number) =>
    call<ShopNetwork>('manager', id ? `/api/team/m/networks/${id}` : '/api/team/m/networks', { method: id ? 'PUT' : 'POST', body: b }),
  correct: (id: number, b: { checkIn?: string; checkOut?: string | null; note?: string }) => call<AttendRec>('manager', `/api/team/m/attend/${id}`, { method: 'PUT', body: b }),
  setShift: (staffId: number, b: Partial<Shift> & { reset?: boolean }) => call<Shift>('manager', `/api/team/m/staff/${staffId}/shift`, { method: 'PUT', body: b }),
  shift: (staffId: number) => call<Shift>('manager', `/api/team/m/staff/${staffId}/shift`),
  summary: (from: string, to: string) => call<{ from: string; to: string; days: number; rows: SummaryRow[] }>('manager', `/api/team/m/attend/summary?from=${from}&to=${to}`),
  roster: (from: string, days = 7) => call<Roster>('manager', `/api/team/m/roster?from=${from}&days=${days}`),
  hours: (from: string, to: string) => call<HoursReport>('manager', `/api/team/m/attend/hours?from=${from}&to=${to}`),
};
export interface SummaryRow {
  staffId: number;
  /** دخل التطبيق: قبل ذلك لا تُحسب عليه أيام غياب */
  joined?: boolean;
  hourly?: boolean;
  name: string;
  kind: string;
  sectionName?: string | null;
  scheduledDays: number;
  presentDays: number;
  absentDays: number;
  offDays: number;
  leaveDays: number;
  workedMinutes: number;
  avgMinutes: number;
  lateDays: number;
  lateMinutes: number;
  breakMinutes: number;
  overMinutes: number;
  overtimeEnabled: boolean;
  overtimeRate?: number | null;
  overtimeMinutes: number;
  overtimeDays: number;
  overtimePay?: number | null;
  attendanceRate: number | null;
}
export interface Roster {
  from: string;
  dates: string[];
  rows: { staffId: number; name: string; kind: string; sectionName?: string | null; cells: { date: string; off: boolean; reason?: string | null }[] }[];
  working: number[];
  staffCount: number;
}

/* ═════════════ المحادثات ═════════════ */
export interface ChatPerson {
  key: string;
  kind: 'staff' | 'manager';
  id: number;
  name: string;
  role: string;
  sub?: string | null;
  /** مشرف المجموعة */
  admin?: boolean;
}
export interface ChatPresence {
  online?: boolean;
  lastSeen?: string | null;
}
export interface ChatMsg {
  id: number;
  convId: number;
  sender: { key: string; name: string; role?: string | null };
  body?: string | null;
  image?: string | null;
  audio?: string | null;
  audioMs?: number | null;
  kind?: 'text' | 'system';
  edited?: boolean;
  forwarded?: boolean;
  pinned?: boolean;
  reactions?: { key: string; emoji: string; name: string }[];
  replyTo?: { id: number; senderName: string; body: string } | null;
  createdAt: string;
  deleted: boolean;
  /** محلي: قيد الإرسال */
  pending?: boolean;
}
export interface ChatConv {
  id: number;
  kind: 'direct' | 'group';
  auto?: string | null;
  title: string;
  other?: { key: string; role: string; sub?: string | null } | null;
  memberCount: number;
  lastAt: string;
  last?: { body: string; senderName: string; mine: boolean; at: string; system?: boolean } | null;
  unread: number;
  muted: boolean;
  pinned?: boolean;
  isAdmin: boolean;
}

export function chatApi(role: Role) {
  const base = role === 'manager' ? '/api/team/m/chat' : '/api/team/chat';
  return {
    me: () => (role === 'manager' ? `manager:${getManagerMe()?.id ?? 0}` : `staff:${getTeamMe()?.id ?? 0}`),
    list: () => call<ChatConv[]>(role, base),
    unread: () => call<{ total: number }>(role, `${base}/unread`),
    people: () => call<ChatPerson[]>(role, `${base}/people`),
    direct: (key: string) => call<ChatConv>(role, `${base}/direct`, { method: 'POST', body: { key } }),
    createGroup: (title: string, members: string[]) => call<ChatConv>(role, `${base}/groups`, { method: 'POST', body: { title, members } }),
    updateGroup: (id: number, b: { title?: string; add?: string[]; remove?: string[]; delete?: boolean }) => call<ChatConv>(role, `${base}/groups/${id}`, { method: 'PUT', body: b }),
    messages: (id: number, before?: number, from?: number) =>
      call<{ conversation: ChatConv; messages: ChatMsg[]; members: (ChatPerson & { lastRead: number })[]; hasMore: boolean; pinned?: ChatMsg[]; lastRead?: number; presence?: ChatPresence | null }>(
        role,
        `${base}/${id}/messages${from ? `?from=${from}` : before ? `?before=${before}` : ''}`,
      ),
    edit: (mid: number, body: string) => call<ChatMsg>(role, `${base}/messages/${mid}`, { method: 'PUT', body: { body } }),
    react: (mid: number, emoji: string | null) => call<{ id: number; reactions: NonNullable<ChatMsg['reactions']> }>(role, `${base}/messages/${mid}/react`, { method: 'POST', body: { emoji } }),
    pin: (mid: number, pinned: boolean) => call<{ pinned: ChatMsg[] }>(role, `${base}/messages/${mid}/pin`, { method: 'POST', body: { pinned } }),
    hide: (mid: number) => call<{ ok: true }>(role, `${base}/messages/${mid}/hide`, { method: 'POST', body: {} }),
    info: (mid: number) => call<{ createdAt: string; editedAt?: string | null; read: { key: string; name: string }[]; unread: { key: string; name: string }[] }>(role, `${base}/messages/${mid}/info`),
    forward: (messageIds: number[], convIds: number[]) => call<{ ok: true; sent: number }>(role, `${base}/forward`, { method: 'POST', body: { messageIds, convIds } }),
    search: (id: number, q: string) => call<ChatMsg[]>(role, `${base}/${id}/search?q=${encodeURIComponent(q)}`),
    clear: (id: number) => call<{ ok: true }>(role, `${base}/${id}/clear`, { method: 'POST', body: {} }),
    presence: (id: number) => call<ChatPresence>(role, `${base}/${id}/presence`),
    pinConv: (id: number, pinned: boolean) => call<ChatConv>(role, `${base}/${id}/pin-conv`, { method: 'POST', body: { pinned } }),
    send: (id: number, b: { body?: string; image?: string | null; audio?: string | null; audioMs?: number | null; replyTo?: number | null }) => call<ChatMsg>(role, `${base}/${id}/messages`, { method: 'POST', body: b }),
    leave: (id: number) => call<{ ok: true }>(role, `${base}/${id}/leave`, { method: 'POST', body: {} }),
    media: (id: number) => call<string[]>(role, `${base}/${id}/media`),
    read: (id: number, lastId?: number) => call<{ total: number }>(role, `${base}/${id}/read`, { method: 'POST', body: { lastId } }),
    typing: (id: number) => call<{ ok: true }>(role, `${base}/${id}/typing`, { method: 'POST', body: {} }),
    remove: (mid: number) => call<{ ok: true }>(role, `${base}/messages/${mid}`, { method: 'DELETE' }),
    mute: (id: number, muted: boolean) => call<ChatConv>(role, `${base}/${id}/mute`, { method: 'POST', body: { muted } }),
    /** صور المحادثات والرسائل الصوتية (حد أصغر على الخادم) */
    upload: (data: string) => (role === 'manager' ? managerApi.upload(data, 'chat') : staffApi.upload(data, 'chat')),
  };
}

/** عدد رسائل المحادثات غير المقروءة (يتحدث مع كل رسالة). */
export function useChatUnread(role: Role | null) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!role) return;
    const api = chatApi(role);
    let alive = true;
    let t = 0;
    const load = () => api.unread().then(r => alive && setN(r.total)).catch(() => undefined);
    void load();
    const off = onLive(m => {
      if (m.event === 'chat-unread' && typeof m.data.total === 'number') setN(m.data.total);
      else if (m.event === 'chat') {
        window.clearTimeout(t);
        t = window.setTimeout(load, 400);
      }
    });
    return () => {
      alive = false;
      off();
      window.clearTimeout(t);
    };
  }, [role]);
  return n;
}

/**
 * رابط صورة أو صوت من الخادم (مسار نسبي ← عنوان الخادم داخل التطبيق).
 * التطبيق صفحته https والخادم http، فيحظر WebView الوسائط المباشرة:
 * تمر عبر /_media على نفس الأصل، وتجلبها الطبقة الأصلية (MediaProxyClient.java).
 */
export function mediaUrl(u?: string | null) {
  if (!u) return '';
  if (/^https?:|^data:/.test(u)) return u;
  return isNative() && API_BASE.startsWith('http:') ? `/_media${u}` : apiUrl(u);
}

/* ═════════════ ضغط الصور قبل الرفع ═════════════ */
/** حجم الملف الفعلي من رابط base64 */
export const dataUrlBytes = (d: string) => Math.floor(((d.length - d.indexOf(',') - 1) * 3) / 4);

/**
 * صورة المحادثة: تُصغَّر قبل الرفع لتوفير مساحة الخادم وباقة الموظف.
 * WebP إن توفّر (أصغر بنحو الثلث)، وتُخفَّض الأبعاد والجودة تدريجياً حتى 200 كيلوبايت تقريباً.
 */
export async function compressChatImage(file: File, target = 200 * 1024): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, fail) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => fail(new Error('تعذر قراءة الصورة'));
      i.src = url;
    });
    const canvas = document.createElement('canvas');
    let best = '';
    for (const [max, q] of [[1080, 0.62], [960, 0.52], [800, 0.45], [640, 0.4]] as const) {
      const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const g = canvas.getContext('2d');
      if (!g) throw new Error('تعذر معالجة الصورة');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, canvas.width, canvas.height);
      g.drawImage(img, 0, 0, canvas.width, canvas.height);
      const webp = canvas.toDataURL('image/webp', q);
      best = webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', q);
      if (dataUrlBytes(best) <= target) break;
    }
    return best;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function compressImage(file: File, max = 1600, quality = 0.82): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, fail) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => fail(new Error('تعذر قراءة الصورة'));
      i.src = url;
    });
    const scale = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(1, Math.round(img.naturalWidth * scale));
    const h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const g = canvas.getContext('2d');
    if (!g) throw new Error('تعذر معالجة الصورة');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, w, h);
    g.drawImage(img, 0, 0, w, h);
    return canvas.toDataURL('image/jpeg', quality);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/* ═════════════ مبيعات المحل (المدير — صلاحية viewSales) ═════════════ */
export type SaleTotals = {
  net: number;
  gross: number;
  receipts: number;
  pieces: number;
  returnsTotal: number;
  returnsCount: number;
  gifts: number;
  offersDiscount: number;
  userDiscount: number;
  itemsDiscount: number;
  cardTotal: number;
  cardCount: number;
  firstAt?: string | null;
  lastAt?: string | null;
};
export type SaleHour = { h: number; t: number; n: number };
/** صف مسمّى: t الصافي، n الفواتير، q القطع (للكاشير: عدد المرتجعات) */
export type SaleNamed = { id: number; name: string; sub?: string | null; barcode?: string | null; t: number; n: number; q: number; lastAt?: string | null; days?: number; d?: number; v?: number; va?: number };
export type SalePack = {
  day: string;
  totals: SaleTotals;
  hours: SaleHour[];
  sections: SaleNamed[];
  terminals: SaleNamed[];
  cashiers: SaleNamed[];
  sellers: SaleNamed[];
  products: SaleNamed[];
};
export type SaleReceipt = { id: number; number: number; at: string; kind: number; total: number; items: number; cashier?: string | null; pos?: string | null; seller?: string | null; card: boolean };
export type SaleTerminal = { id: number; name: string; section?: string | null; lastSeen?: string | null; lastSaleAt?: string | null; active: boolean };
export type SalesDay = {
  day: string;
  isToday: boolean;
  pack: SalePack | null;
  recent: SaleReceipt[];
  terminalsLive: SaleTerminal[];
  at: string | null;
  receivedAt: string | null;
  compare: { prev: SalePack | null; lastWeek: SalePack | null; avg4: { weeks: number; net: number; hours: SaleHour[] } | null };
  bounds: { min: string | null; max: string };
};
export type SalesDailyRow = { day: string; net: number; receipts: number; returnsTotal: number; pieces: number };
export type SalesRangeSum = { net: number; receipts: number; pieces: number; returnsTotal: number; days: number };
export type SalesRange = {
  from: string;
  to: string;
  span: number;
  days: SalesDailyRow[];
  sum: SalesRangeSum;
  prev: { from: string; to: string; sum: SalesRangeSum; days: SalesDailyRow[] };
  detail: (Omit<SalePack, 'day'> & { dayCount: number }) | null;
  heat: number[][];
  weekday: { w: number; net: number; days: number }[];
  bounds: { min: string | null; max: string };
};
export type SalesAlerts = { bigSale: number; bigReturn: number; terminalOffline: boolean; slowPace: boolean; dailyClose: boolean; closeAt: string };
/* ═════════════ الفواتير الكاملة (المدير — صلاحية viewInvoices) ═════════════ */
export type InvoiceRow = {
  id: number;
  number: number;
  at: string;
  day: string;
  kind: number;
  total: number;
  lines: number;
  pieces: number;
  card: boolean;
  cashier?: string | null;
  pos?: string | null;
  seller?: string | null;
  preview?: string | null;
  edited: boolean;
  returnOf?: number | null;
};
export type InvoiceBrief = { id: number; number: number; at: string; kind: number; total: number };
export type InvoiceLine = { name: string; barcode?: string | null; qty: number; price: number; original: number; discount: number; seller?: string | null; group?: string | null };
export type InvoiceDetail = Omit<InvoiceRow, 'lines' | 'card'> & {
  systemNumber: number;
  itemsDiscount: number;
  offersDiscount: number;
  userDiscount: number;
  payment: number;
  cashBack: number;
  section?: string | null;
  remarks?: string | null;
  voucher?: string | null;
  discountPerson?: string | null;
  card: { type?: string | null; acquirer?: string | null; last4?: string | null; ref?: string | null; terminal?: string | null } | null;
  lines: InvoiceLine[];
  returnOfInvoice: InvoiceBrief | null;
  returns: InvoiceBrief[];
  newer: number | null;
  older: number | null;
};
export type InvoiceSync = { count: number; firstDay: string | null; lastAt: string | null; shopCount: number | null; pendingDays: number | null; checkedAt: string | null };
export type InvoiceList = {
  rows: InvoiceRow[];
  summary: { count: number; net: number; sales: number; salesTotal: number; returns: number; returnsTotal: number; gifts: number; giftsTotal: number; pieces: number; cardTotal: number };
  days: Record<string, { n: number; net: number }>;
  hasMore: boolean;
  sync: InvoiceSync;
};
export type InvoiceFacets = { cashiers: string[]; pos: string[]; sellers: string[] };
export const invoicesApi = {
  list: (params: URLSearchParams, offset: number) => {
    const q = new URLSearchParams(params);
    if (offset) q.set('offset', String(offset));
    return call<InvoiceList>('manager', `/api/team/m/invoices?${q}`);
  },
  facets: (params: URLSearchParams) => call<InvoiceFacets>('manager', `/api/team/m/invoices/facets?${params}`),
  get: (id: number) => call<InvoiceDetail>('manager', `/api/team/m/invoices/${id}`),
};

export const salesApi = {
  alerts: () => call<SalesAlerts>('manager', '/api/team/m/sales/alerts'),
  saveAlerts: (b: Partial<SalesAlerts>) => call<SalesAlerts>('manager', '/api/team/m/sales/alerts', { method: 'PUT', body: b }),
  live: () => call<SalesDay>('manager', '/api/team/m/sales/live'),
  day: (date: string) => call<SalesDay>('manager', `/api/team/m/sales/day?date=${date}`),
  range: (from: string, to: string) => call<SalesRange>('manager', `/api/team/m/sales/range?from=${from}&to=${to}`),
};

/* ═════════════ أداء الفريق (نفس بيانات تحليلات المدراء) ═════════════ */
export type PerfWeek = { weekStart: string; weekEnd: string; isCurrent: boolean; salesAmount: number; commissionAmount: number; receiptCount: number; pieceCount: number; sellerCount: number; cashierCount: number };
export type PerfSeller = { salesmanId: number; name: string; salesAmount: number; commissionAmount: number; receiptCount: number; pieceCount: number; goalCount: number; goalsHit: number; goalPercent: number; balanceDue: number };
export type PerfGoal = { ruleId: number; ruleName: string; targetType: string; salesmanId: number; salesmanName: string; sold: number; weeklyTarget: number; percent: number };
export type PerfLine = { id: number; salesmanId?: number; salesmanName?: string | null; productName: string; groupName?: string | null; quantity: number; salesAmount: number; commissionAmount: number; receiptNumber?: number | null; occurredAt: string; cashierName?: string | null; mallName?: string | null };
export type PerfCashier = { cashierId: number; name: string; salesAmount: number; commissionAmount: number; receiptCount: number; pieceCount: number };
export type PerfProduct = { name: string; quantity: number; salesAmount: number; commissionAmount: number; count: number };
export type PerfDay = { day: string; salesAmount: number; receiptCount: number; pieceCount: number };
export type PerfDash = { week: PerfWeek; sellers: PerfSeller[]; cashiers: PerfCashier[]; goals: PerfGoal[]; products: PerfProduct[]; lines: PerfLine[]; days?: PerfDay[]; lastSyncAt?: string | null };
export type PerfSellerDetail = { seller: PerfSeller; goals: PerfGoal[]; lines: PerfLine[] };
export const performanceApi = {
  weeks: () => call<PerfWeek[]>('manager', '/api/manager/weeks'),
  dashboard: (week: string) => call<PerfDash>('manager', `/api/manager/dashboard?weekStart=${encodeURIComponent(week)}`),
  products: (week: string) => call<PerfProduct[]>('manager', `/api/manager/products?weekStart=${encodeURIComponent(week)}`),
  sellers: (week: string) => call<PerfSeller[]>('manager', `/api/manager/sellers?weekStart=${encodeURIComponent(week)}`),
  goals: (week: string) => call<PerfGoal[]>('manager', `/api/manager/goals?weekStart=${encodeURIComponent(week)}`),
  seller: (id: number, week: string) => call<PerfSellerDetail>('manager', `/api/manager/sellers/${id}?weekStart=${encodeURIComponent(week)}`),
};

/* ═════════════ القناة الحية + عدّاد غير المقروء ═════════════ */
const LIVE_EVENT = 'fot-team-live';
export type LiveEvent = 'hello' | 'notify' | 'unread' | 'post' | 'leave' | 'attend' | 'chat' | 'typing' | 'chat-read' | 'chat-unread' | 'perms' | 'sales' | 'invoices' | 'mattend' | 'ack' | 'nag' | 'cash';
export type LiveMsg = {
  event: LiveEvent;
  data: {
    unread?: number;
    item?: Notif;
    /** تذكير بما ينتظر التأكيد */
    count?: number;
    title?: string;
    id?: number;
    deleted?: boolean;
    weekly?: boolean;
    staffId?: number;
    // المحادثات
    convId?: number;
    message?: ChatMsg;
    edited?: ChatMsg;
    reacted?: { id: number; reactions: NonNullable<ChatMsg['reactions']> };
    pins?: ChatMsg[];
    deletedId?: number;
    key?: string;
    name?: string;
    lastId?: number;
    total?: number;
    created?: boolean;
    updated?: boolean;
    // مبيعات المحل المباشرة
    day?: string;
    net?: number;
    receipts?: number;
    fresh?: SaleReceipt[];
    // خروج من مجموعة
    removed?: boolean;
    gone?: boolean;
  };
};

/* حالة القناة الحية (للمؤشر «متصل مباشرة» في القائمة الجانبية) */
let liveUp = false;
const LIVE_STATE = 'fot-team-live-state';
function setLiveUp(v: boolean) {
  if (liveUp === v) return;
  liveUp = v;
  window.dispatchEvent(new Event(LIVE_STATE));
}
/** 'on' القناة الحية متصلة · 'retry' يعيد الاتصال · 'offline' لا إنترنت */
export function useLiveState(): 'on' | 'retry' | 'offline' {
  const read = () => (typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : liveUp ? 'on' : 'retry');
  const [v, setV] = useState<'on' | 'retry' | 'offline'>(read);
  useEffect(() => {
    const f = () => setV(read());
    window.addEventListener(LIVE_STATE, f);
    window.addEventListener('online', f);
    window.addEventListener('offline', f);
    f();
    return () => {
      window.removeEventListener(LIVE_STATE, f);
      window.removeEventListener('online', f);
      window.removeEventListener('offline', f);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return v;
}

export function onLive(fn: (m: LiveMsg) => void) {
  const h = (e: Event) => fn((e as CustomEvent<LiveMsg>).detail);
  window.addEventListener(LIVE_EVENT, h);
  return () => window.removeEventListener(LIVE_EVENT, h);
}

/** يفتح القناة الحية للدور الحالي ويعيد الاتصال تلقائياً؛ ينشر الرسائل كأحداث نافذة. */
export function useLiveChannel(role: Role | null) {
  useEffect(() => {
    if (!role || typeof EventSource === 'undefined') return;
    const token = role === 'manager' ? getManagerToken() : getTeamToken();
    if (!token) return;
    const path = role === 'manager' ? '/api/team/m/events' : '/api/team/events';
    let es: EventSource | null = null;
    let stopped = false;
    let retry = 0;
    let timer = 0;
    const publish = (event: LiveMsg['event'], raw: string) => {
      try {
        window.dispatchEvent(new CustomEvent<LiveMsg>(LIVE_EVENT, { detail: { event, data: JSON.parse(raw) } }));
      } catch {
        /* ignore */
      }
    };
    const connect = () => {
      if (stopped) return;
      es = new EventSource(apiUrl(`${path}?token=${encodeURIComponent(token)}`));
      for (const ev of ['hello', 'notify', 'unread', 'post', 'leave', 'attend', 'chat', 'typing', 'chat-read', 'chat-unread', 'perms', 'sales', 'mattend', 'ack', 'nag', 'cash'] as const)
        es.addEventListener(ev, e => publish(ev, (e as MessageEvent).data));
      es.onopen = () => {
        retry = 0;
        setLiveUp(true);
      };
      es.onerror = () => {
        setLiveUp(false);
        // الخادم يرد 401/404 بلا قناة: نتوقف ونعيد بتمهّل
        if (es?.readyState === EventSource.CLOSED) {
          es.close();
          retry = Math.min(retry + 1, 6);
          timer = window.setTimeout(connect, 2000 * retry);
        }
      };
    };
    connect();
    return () => {
      stopped = true;
      setLiveUp(false);
      window.clearTimeout(timer);
      es?.close();
    };
  }, [role]);
}

/** عدّاد التبليغات غير المقروءة (يتحدث من القناة الحية، ويُطلب عند البدء). */
export function useUnread(role: Role | null) {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    if (!role) return;
    let alive = true;
    (role === 'manager' ? managerApi.notifications() : staffApi.notifications())
      .then(r => alive && setUnread(r.unread))
      .catch(() => undefined);
    const off = onLive(m => {
      if (typeof m.data.unread === 'number') setUnread(m.data.unread);
    });
    return () => {
      alive = false;
      off();
    };
  }, [role]);
  return unread;
}

/** تحميل بيانات مع إعادة عند حدث حي معيّن. */
export function useLoad<T>(fn: () => Promise<T>, reloadOn: LiveEvent[] = [], deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(true);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setData(await fnRef.current());
      setErr('');
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'تعذر التحميل');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    void reload();
  }, deps); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!reloadOn.length) return;
    return onLive(m => {
      if (reloadOn.includes(m.event)) void reload();
    });
  }, [reloadOn.join(','), reload]); // eslint-disable-line react-hooks/exhaustive-deps
  return { data, err, loading, reload, setData };
}

/* ═════════════ تنسيق ═════════════ */
const LOC = 'ar-IQ-u-nu-latn';
export function relTime(iso: string) {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return '';
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 45) return 'الآن';
  const m = Math.round(s / 60);
  if (m < 60) return `قبل ${m} د`;
  const h = Math.round(m / 60);
  if (h < 24) return `قبل ${h} س`;
  const d = Math.round(h / 24);
  if (d < 7) return `قبل ${d} ${d === 1 ? 'يوم' : 'أيام'}`;
  return new Date(t).toLocaleDateString(LOC, { day: 'numeric', month: 'short' });
}
export function dateShort(iso?: string | null) {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(LOC, { weekday: 'short', day: 'numeric', month: 'short' });
}
/** تاريخ مختصر للقوائم الضيقة: «الثلاثاء 27/10» (أشهر العراق طويلة حتى بالصيغة المختصرة) */
export function dateTiny(iso?: string | null) {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${d.toLocaleDateString(LOC, { weekday: 'long' })} ${d.getDate()}/${d.getMonth() + 1}`;
}
export function time12(hm?: string | null) {
  if (!hm) return '';
  const [h, m] = hm.split(':').map(Number);
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:${String(m).padStart(2, '0')} ${h < 12 ? 'ص' : 'م'}`;
}
export function leaveWhen(r: Pick<LeaveReq, 'type' | 'dateFrom' | 'dateTo' | 'swapFrom' | 'swapTo' | 'timeFrom' | 'timeTo'>) {
  if (r.type === 'swap') return `${dateTiny(r.swapFrom)} ← ${dateTiny(r.swapTo)}`;
  if (r.type === 'hours') return `${dateShort(r.dateFrom)} · ${time12(r.timeFrom)} – ${time12(r.timeTo)}`;
  return r.dateFrom === r.dateTo || !r.dateTo ? dateShort(r.dateFrom) : `${dateTiny(r.dateFrom)} – ${dateTiny(r.dateTo)}`;
}
export function dayGroup(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date(Date.now() - 86_400_000);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  if (same(d, today)) return 'اليوم';
  if (same(d, y)) return 'أمس';
  if (Date.now() - d.getTime() < 7 * 86_400_000) return 'هذا الأسبوع';
  return 'أقدم';
}
