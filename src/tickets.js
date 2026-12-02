'use strict';
/**
 * «مناسباتك» — تذاكر الدخول (QR)
 *
 * الفكرة: صاحب المناسبة يفتح «تذاكر دخول» لدفتره، فيصير لكل ضيف تذكرة على
 * رابطها الخاص /t/<token> فيها رمز QR موقَّع من الخادم. عند الباب يمسح
 * المشرف الرمز فيتسجّل الحضور بوقتِه، وثاني مسح لنفس الرمز مرفوض.
 *
 * الأمان:
 *  · الرمز موقَّع بـ HMAC-SHA256 بمفتاح خادم (TICKET_SECRET وإلا JWT_SECRET)
 *    ويحمل: رقم الضيف، رقم المناسبة، ووقت الانتهاء — بلا رقم هاتف ولا اسم.
 *  · المسح مربوط بالمناسبة: رمز مناسبة ثانية يُرفض، وختم التوقيع لا يُلفّق.
 *  · الاستخدام مرة واحدة: UPDATE شرطي على attended_at IS NULL داخل القاعدة.
 *  · الصلاحية: صاحب المناسبة، أو صاحب الصالة التي فيها المناسبة، أو المدير.
 *  · الانتهاء: آخر لحظة من اليوم التالي لتاريخ المناسبة (بتوقيت صنعاء +03:00).
 *  · كل محاولة مسح تُسجَّل في ticket_scans (ناجحة أو مرفوضة) للمراجعة.
 */

const express = require('express');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const rateLimit = require('express-rate-limit');

const db = require('./db');
const auth = require('./auth');

const router = express.Router();

const PUBLIC_BASE = String(process.env.PUBLIC_API_BASE || 'https://eyheen-ursak-backend.onrender.com').replace(/\/+$/, '');
const FRONTEND_BASE = String(process.env.FRONTEND_BASE || 'https://eyheen-ursak-site.onrender.com').replace(/\/+$/, '');

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const fail = (res, status, error, extra) => res.status(status).json({ error, ...(extra || {}) });

function toInt(value, fallback = null) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

function isoDate(value) {
  const s = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + 'T00:00:00Z');
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10) === s ? s : null;
}

function isoOf(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function addDays(iso, days) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const SLOT_AR = { morning: 'صباحي', evening: 'مسائي', full: 'يوم كامل' };

function dateAr(iso) {
  const s = isoOf(iso);
  if (!s) return '';
  const p = s.split('-');
  if (p.length !== 3) return s;
  const d = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])));
  if (Number.isNaN(d.getTime())) return s;
  return `${WEEKDAYS[d.getUTCDay()]} ${Number(p[2])} ${MONTHS[Number(p[1]) - 1]} ${p[0]}`;
}

/** ساعة المسح بتوقيت صنعاء/عدن بصيغة 12 ساعة عربية. */
function timeAr(value) {
  if (!value) return '';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  const aden = new Date(d.getTime() + 3 * 3600 * 1000);
  let h = aden.getUTCHours();
  const m = String(aden.getUTCMinutes()).padStart(2, '0');
  const suffix = h < 12 ? 'ص' : 'م';
  h = h % 12 || 12;
  return `${h}:${m} ${suffix}`;
}

function stamp(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function H(value) {
  return String(value === undefined || value === null ? '' : value).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );
}

/* ═══════════════════════ الرمز الموقَّع ═══════════════════════ */

const SECRET = String(process.env.TICKET_SECRET || process.env.JWT_SECRET || 'manasatk-ticket-dev-secret');
const TICKET_KEY = crypto.createHash('sha256').update(`manasatk-ticket-v1|${SECRET}`).digest();

function b64url(buf) {
  return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(text) {
  return Buffer.from(String(text).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

/** وقت انتهاء التذاكر: آخر لحظة من اليوم الذي يلي المناسبة (توقيت صنعاء). */
function expiryFor(notebook) {
  const day = isoOf(notebook && notebook.event_date);
  if (!day) return null;
  return Math.floor(new Date(`${addDays(day, 1)}T23:59:59+03:00`).getTime() / 1000);
}

function expiryIsoFor(notebook) {
  const day = isoOf(notebook && notebook.event_date);
  return day ? addDays(day, 1) : null;
}

function signPayload(payload) {
  return b64url(crypto.createHmac('sha256', TICKET_KEY).update(payload).digest().subarray(0, 16));
}

/** رمز التذكرة: MTK1.<payload>.<sig> — ثابت لنفس الضيف والمناسبة والوقت. */
function ticketToken(guestId, notebookId, exp) {
  const payload = `v1.${guestId}.${notebookId}.${exp}`;
  return `MTK1.${b64url(payload)}.${signPayload(payload)}`;
}

/** يفكّ الرمز ويتحقق من التوقيع والانتهاء — بلا أي لمس لقاعدة البيانات. */
function verifyTicketToken(raw) {
  const token = String(raw || '').trim().slice(0, 400);
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'MTK1') return { ok: false, code: 'invalid' };
  let payload = '';
  try {
    payload = unb64url(parts[1]).toString('utf8');
  } catch (_) {
    return { ok: false, code: 'invalid' };
  }
  if (!/^v1\.\d{1,9}\.\d{1,9}\.\d{10}$/.test(payload)) return { ok: false, code: 'invalid' };
  const expected = Buffer.from(signPayload(payload), 'utf8');
  const given = Buffer.from(String(parts[2]), 'utf8');
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return { ok: false, code: 'invalid' };
  const bits = payload.split('.');
  const exp = Number(bits[3]);
  if (Math.floor(Date.now() / 1000) > exp) return { ok: false, code: 'expired', exp };
  return { ok: true, guestId: Number(bits[1]), notebookId: Number(bits[2]), exp };
}

/* ═══════════════════════ قراءة المناسبة والصلاحية ═══════════════════════ */

const SERIES_SELECT = `
  SELECT n.id, n.customer_id, n.title, n.occasion, n.event_date, n.slot, n.venue_name,
         n.hall_id, n.tickets_enabled, n.card_show_place,
         h.name AS hall_name, h.area AS hall_area, h.owner_id AS hall_owner
    FROM notebooks n
    LEFT JOIN halls h ON h.id = n.hall_id`;

async function loadSeries(id) {
  const nb = await db.get(`${SERIES_SELECT} WHERE n.id = $1`, [id]);
  if (nb) nb.event_date = isoOf(nb.event_date);
  return nb;
}

async function loadOwnSeries(userId) {
  let nb = await db.get(`${SERIES_SELECT} WHERE n.customer_id = $1 AND n.is_active ORDER BY n.id DESC LIMIT 1`, [userId]);
  if (nb) nb.event_date = isoOf(nb.event_date);
  return nb;
}

/** من يحق له المسح: صاحب المناسبة، أو صاحب صالتها، أو المدير. */
function canScan(user, nb) {
  if (!user || !nb) return false;
  if (user.role === 'admin') return true;
  if (Number(nb.customer_id) === Number(user.id)) return true;
  if (nb.hall_owner && Number(nb.hall_owner) === Number(user.id)) return true;
  return false;
}

function placeOf(nb) {
  if (!nb || nb.card_show_place === false) return '';
  const venue = nb.venue_name || nb.hall_name || '';
  const area = nb.hall_area || '';
  return area ? `${venue} · ${area}` : venue;
}

function seriesJson(nb) {
  return {
    id: nb.id,
    title: nb.title,
    occasion: nb.occasion,
    event_date: nb.event_date,
    slot: nb.slot,
    slot_text: SLOT_AR[nb.slot] || '',
    hall_id: nb.hall_id || null,
    venue: placeOf(nb),
    tickets_enabled: Boolean(nb.tickets_enabled),
    expires_on: expiryIsoFor(nb),
  };
}

function ticketUrlFor(guestId, nb) {
  const exp = expiryFor(nb);
  if (!exp) return null;
  return `${PUBLIC_BASE}/t/${ticketToken(guestId, nb.id, exp)}`;
}

/** تذكرة ضيف واحد بصيغة الواجهة. */
function guestTicketJson(g, nb) {
  return {
    id: g.id,
    name: g.name,
    status: g.status,
    headcount: Number(g.headcount || 0),
    attended: Boolean(g.attended_at),
    attended_at: stamp(g.attended_at),
    attended_time: timeAr(g.attended_at),
    url: ticketUrlFor(g.id, nb),
    code: ticketUrlFor(g.id, nb) ? ticketToken(g.id, nb.id, expiryFor(nb)) : null,
  };
}

async function dashboardFor(nb) {
  const guests = await db.all(
    'SELECT id, name, phone, status, headcount, attended_at FROM guests WHERE notebook_id = $1 ORDER BY name ASC',
    [nb.id]
  );
  const attended = guests.filter((g) => g.attended_at);
  const recent = await db.all(
    `SELECT s.result, s.created_at, g.name AS guest_name, u.name AS scanner_name
       FROM ticket_scans s
       LEFT JOIN guests g ON g.id = s.guest_id
       LEFT JOIN users u ON u.id = s.scanner_id
      WHERE s.notebook_id = $1
      ORDER BY s.created_at DESC, s.id DESC
      LIMIT 15`,
    [nb.id]
  );
  const hourly = await db.all(
    `SELECT to_char(date_trunc('hour', attended_at AT TIME ZONE 'Asia/Aden'), 'HH24') AS hour,
            count(*)::int AS n
       FROM guests
      WHERE notebook_id = $1 AND attended_at IS NOT NULL
      GROUP BY 1 ORDER BY 1`,
    [nb.id]
  );

  return {
    notebook: seriesJson(nb),
    counts: {
      invited: guests.length,
      confirmed: guests.filter((g) => g.status === 'confirmed').length,
      pending: guests.filter((g) => g.status === 'pending').length,
      declined: guests.filter((g) => g.status === 'declined').length,
      attended: attended.length,
      attended_people: attended.reduce((s, g) => s + Number(g.headcount || 0), 0),
      remaining: guests.length - attended.length,
    },
    tickets: guests.map((g) => guestTicketJson(g, nb)),
    recent: recent.map((r) => ({
      result: r.result,
      at: stamp(r.created_at),
      time: timeAr(r.created_at),
      guest_name: r.guest_name || '',
      scanner_name: r.scanner_name || '',
    })),
    hourly: hourly.map((h) => ({ hour: Number(h.hour), count: Number(h.n) })),
  };
}

/* ═══════════════════════ حدود الطلبات ═══════════════════════ */

const scanLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.TICKET_SCAN_RATE_LIMIT || 600),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'محاولات مسح كثيرة من هذا الجهاز — جرّب بعد ربع ساعة' },
});

const pageLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.TICKET_PAGE_RATE_LIMIT || 600),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'طلبات كثيرة على هذه الصفحة. جرّب بعد شوي' },
});

/* ═══════════════════════ المسارات ═══════════════════════ */

/* GET /api/tickets — لوحة تذاكر المناسبة: أعداد، قائمة، آخر المسح، إحصاء الساعات. */
router.get('/api/tickets', auth.requireAuth, asyncRoute(async (req, res) => {
  const wanted = toInt((req.query || {}).notebook_id);
  const nb = wanted ? await loadSeries(wanted) : await loadOwnSeries(req.user.id);
  if (!nb) return fail(res, 404, 'ما لقينا مناسبة للتذاكر');
  if (!canScan(req.user, nb)) return fail(res, 403, 'ما عندك صلاحية تذاكر هذه المناسبة');
  const out = await dashboardFor(nb);
  out.can_scan = true;
  res.json(out);
}));

/* GET /api/tickets/occasions — مناسبات صاحب الصالة التي عليها تذاكر (لبوابة الشريك). */
router.get('/api/tickets/occasions', auth.requireAuth, asyncRoute(async (req, res) => {
  const user = req.user;
  const isAdmin = user.role === 'admin';
  const rows = await db.all(
    `${SERIES_SELECT}
      WHERE n.tickets_enabled
        AND (${isAdmin ? 'TRUE' : 'h.owner_id = $1 OR n.customer_id = $1'})
      ORDER BY n.event_date DESC NULLS LAST, n.id DESC
      LIMIT 50`,
    isAdmin ? [] : [user.id]
  );
  const list = [];
  for (const row of rows) {
    row.event_date = isoOf(row.event_date);
    const c = await db.get(
      `SELECT count(*)::int AS invited,
              count(attended_at)::int AS attended
         FROM guests WHERE notebook_id = $1`,
      [row.id]
    );
    list.push({ ...seriesJson(row), invited: Number(c.invited || 0), attended: Number(c.attended || 0) });
  }
  res.json({ occasions: list });
}));

/* PATCH /api/tickets/settings — تشغيل/إيقاف التذاكر لهذه المناسبة. */
router.patch('/api/tickets/settings', auth.requireAuth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  if (body.enabled === undefined) return fail(res, 400, 'حدد تشغيل التذاكر أو إيقافها');
  const enabled = Boolean(body.enabled);
  const wanted = toInt(body.notebook_id);
  const nb = wanted ? await loadSeries(wanted) : await loadOwnSeries(req.user.id);
  if (!nb) return fail(res, 404, 'ما لقينا مناسبة للتذاكر');
  if (!canScan(req.user, nb)) return fail(res, 403, 'ما عندك صلاحية تذاكر هذه المناسبة');
  if (Number(nb.customer_id) !== Number(req.user.id) && req.user.role !== 'admin') {
    return fail(res, 403, 'تشغيل التذاكر من حق صاحب المناسبة فقط');
  }
  if (enabled && !nb.event_date) return fail(res, 400, 'حدّد تاريخ المناسبة أول — عليه تنتهي التذاكر');

  await db.query('UPDATE notebooks SET tickets_enabled = $2, updated_at = now() WHERE id = $1', [nb.id, enabled]);
  const fresh = await loadSeries(nb.id);
  const out = await dashboardFor(fresh);
  const guestCount = out.counts.invited;
  res.json({
    ...out,
    message: enabled
      ? `تذاكر الدخول مفعّلة — ${guestCount} تذكرة جاهزة، وتنتهي بعد ${dateAr(expiryIsoFor(fresh))}.`
      : 'تذاكر الدخول موقوفة لهذه المناسبة — الروابط القديمة ما تفتح تذكرة.',
  });
}));

/* POST /api/tickets/scan — مسح رمز QR عند الباب. */
router.post('/api/tickets/scan', auth.requireAuth, scanLimiter, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const raw = String(body.token || body.code || '').trim();
  const scannerNotebook = toInt(body.notebook_id);
  if (!raw) return fail(res, 400, 'ما وصل رمز التذكرة — امسح الـQR أو الصقه');

  const parsed = verifyTicketToken(raw);
  const hint = parsed.ok ? `n${parsed.notebookId}` : 'bad';

  /** يسجّل المحاولة ويرد — كل مسح يترك أثراً. */
  const reject = async (status, code, error, notebookId, guestId, extra) => {
    const logNotebook = notebookId || scannerNotebook || null;
    if (logNotebook) {
      await db.query(
        'INSERT INTO ticket_scans (notebook_id, guest_id, scanner_id, result, token_hint) VALUES ($1,$2,$3,$4,$5)',
        [logNotebook, guestId || null, req.user.id, code, hint]
      ).catch(() => {});
    }
    return fail(res, status, error, { result: code, code, ...(extra || {}) });
  };

  if (!parsed.ok) {
    const expired = parsed.code === 'expired';
    return reject(expired ? 410 : 400, expired ? 'expired' : 'invalid',
      expired ? 'انتهت صلاحية هذه التذكرة — التذاكر تنتهي بعد يوم من المناسبة' : 'رمز التذكرة غير صالح',
      scannerNotebook, null);
  }

  // الرمز لمناسبة ثانية؟ ما نكشف بياناتها أصلاً — رفض صريح.
  if (scannerNotebook && scannerNotebook !== parsed.notebookId) {
    return reject(403, 'foreign', 'هذه التذكرة ليست لمناسبة هذه المناسبة', scannerNotebook, null);
  }

  const nb = await loadSeries(parsed.notebookId);
  if (!nb) return reject(404, 'invalid', 'التذكرة غير مرتبطة بمناسبة موجودة', scannerNotebook, null);
  if (!canScan(req.user, nb)) {
    return reject(403, 'forbidden', 'ما عندك صلاحية مسح تذاكر هذه المناسبة', nb.id, null);
  }
  if (!nb.tickets_enabled) {
    return reject(409, 'disabled', 'تذاكر الدخول موقوفة لهذه المناسبة', nb.id, null);
  }

  const guest = await db.get(
    'SELECT id, name, status, headcount, attended_at FROM guests WHERE id = $1 AND notebook_id = $2',
    [parsed.guestId, nb.id]
  );
  if (!guest) return reject(400, 'invalid', 'رمز التذكرة غير صالح', nb.id, null);
  if (guest.attended_at) {
    return reject(409, 'repeat', 'تم مسح هذه التذكرة من قبل', nb.id, guest.id, {
      guest: { name: guest.name, headcount: Number(guest.headcount || 0) },
      attended_at: stamp(guest.attended_at),
      attended_time: timeAr(guest.attended_at),
      attended: true,
    });
  }

  const marked = await db.get(
    `UPDATE guests SET attended_at = now(), attended_by = $2
      WHERE id = $1 AND attended_at IS NULL
      RETURNING attended_at`,
    [guest.id, req.user.id]
  );
  if (!marked) {
    const again = await db.get('SELECT attended_at FROM guests WHERE id = $1', [guest.id]);
    return reject(409, 'repeat', 'تم مسح هذه التذكرة من قبل', nb.id, guest.id, {
      guest: { name: guest.name, headcount: Number(guest.headcount || 0) },
      attended_at: stamp(again && again.attended_at),
      attended_time: timeAr(again && again.attended_at),
      attended: true,
    });
  }

  await db.query(
    'INSERT INTO ticket_scans (notebook_id, guest_id, scanner_id, result, token_hint) VALUES ($1,$2,$3,$4,$5)',
    [nb.id, guest.id, req.user.id, 'ok', hint]
  ).catch(() => {});

  const counts = await db.get(
    `SELECT count(*)::int AS invited, count(attended_at)::int AS attended,
            COALESCE(sum(headcount), 0)::int AS people
       FROM guests WHERE notebook_id = $1`,
    [nb.id]
  );

  res.json({
    result: 'ok',
    code: 'ok',
    message: `أهلاً ${guest.name} — تم تسجيل الحضور`,
    guest: { name: guest.name, headcount: Number(guest.headcount || 0) },
    attended_at: stamp(marked.attended_at),
    attended_time: timeAr(marked.attended_at),
    counts: {
      invited: Number(counts.invited || 0),
      attended: Number(counts.attended || 0),
      remaining: Number(counts.invited || 0) - Number(counts.attended || 0),
    },
  });
}));

/* GET /api/tickets/attended.txt — قائمة الحضور نصاً (نسخ/حفظ). */
router.get('/api/tickets/attended.txt', auth.requireAuth, asyncRoute(async (req, res) => {
  const wanted = toInt((req.query || {}).notebook_id);
  const nb = wanted ? await loadSeries(wanted) : await loadOwnSeries(req.user.id);
  if (!nb) return fail(res, 404, 'ما لقينا مناسبة للتذاكر');
  if (!canScan(req.user, nb)) return fail(res, 403, 'ما عندك صلاحية تذاكر هذه المناسبة');
  const rows = await db.all(
    `SELECT name, phone, headcount, attended_at FROM guests WHERE notebook_id = $1
      ORDER BY attended_at NULLS LAST, name ASC`,
    [nb.id]
  );
  const attendedRows = rows.filter((r) => r.attended_at);
  const lines = [
    `قائمة حضور «${nb.title}»`,
    `${dateAr(nb.event_date)}${placeOf(nb) ? ' · ' + placeOf(nb) : ''}`,
    `المدعوون: ${rows.length} · الحضور: ${attendedRows.length}`,
    '—'.repeat(18),
  ];
  attendedRows.forEach((r, i) => {
    lines.push(`${i + 1}. ${r.name} · ${r.phone || '—'} · ${timeAr(r.attended_at)}`);
  });
  if (!attendedRows.length) lines.push('ما سجّلنا حضور أحد بعد.');
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.send(lines.join('\n'));
}));

/* GET /api/tickets/preview/:token — معاينة عامة للتذكرة (للتشخيص والعرض). */
router.get('/api/tickets/preview/:token', pageLimiter, asyncRoute(async (req, res) => {
  const parsed = verifyTicketToken(req.params.token);
  if (!parsed.ok) return fail(res, parsed.code === 'expired' ? 410 : 400, parsed.code === 'expired' ? 'انتهت صلاحية التذكرة' : 'رمز التذكرة غير صالح', { code: parsed.code });
  const nb = await loadSeries(parsed.notebookId);
  const guest = await db.get('SELECT id, name, status, headcount, attended_at FROM guests WHERE id = $1 AND notebook_id = $2', [parsed.guestId, parsed.notebookId]);
  if (!nb || !guest) return fail(res, 404, 'التذكرة غير موجودة', { code: 'invalid' });
  res.json({
    ok: true,
    guest: { name: guest.name, headcount: Number(guest.headcount || 0), attended: Boolean(guest.attended_at) },
    notebook: seriesJson(nb),
    expires_at: new Date(parsed.exp * 1000).toISOString(),
  });
}));

/* ═══════════════════════ صفحة التذكرة العامة ═══════════════════════ */

function ticketCss() {
  return `<style>
@font-face{font-family:Amiri;src:url(${FRONTEND_BASE}/assets/fonts/amiri-arabic-700.woff2) format('woff2');font-weight:700;font-display:swap}
@font-face{font-family:Tajawal;src:url(${FRONTEND_BASE}/assets/fonts/tajawal-arabic-400.woff2) format('woff2');font-weight:400;font-display:swap}
@font-face{font-family:Tajawal;src:url(${FRONTEND_BASE}/assets/fonts/tajawal-arabic-700.woff2) format('woff2');font-weight:700;font-display:swap}
*{box-sizing:border-box}
html,body{margin:0;padding:0}
body{padding:18px 14px 30px;background:#fdf6f2;color:#2f2a2a;font-family:Tajawal,system-ui,sans-serif;line-height:1.7;-webkit-font-smoothing:antialiased}
.card{max-width:400px;margin:0 auto;background:#fff;border:1px solid #f0e2dd;border-radius:24px;overflow:hidden;box-shadow:0 14px 34px rgba(190,88,110,.12)}
.top{background:linear-gradient(135deg,#b45f4e 0%,#bd5d70 55%,#873650 100%);color:#fff;padding:18px 18px 16px;position:relative}
.brand{font-family:Amiri,serif;font-weight:700;font-size:13px;color:#ffe7ec;display:flex;align-items:center;gap:7px;margin:0 0 10px;letter-spacing:.3px}
.mono{width:26px;height:26px;border-radius:9px;background:rgba(255,255,255,.18);display:flex;align-items:center;justify-content:center;font-size:14px}
h1{font-family:Amiri,serif;font-size:22px;margin:0 0 4px;line-height:1.4}
.chip{display:inline-block;background:rgba(255,255,255,.2);border-radius:999px;padding:2px 11px;font-size:11px;font-weight:700;margin:2px 0 10px}
.meta{font-size:12.5px;color:#ffeef1;line-height:1.9}
.meta b{color:#fff;font-weight:700}
.body{padding:16px 18px 18px;text-align:center}
.owner{font-size:10.5px;color:#9b8d88;letter-spacing:.4px;margin:0 0 2px}
.guest{font-family:Amiri,serif;font-size:24px;font-weight:700;color:#873650;margin:0 0 2px;line-height:1.4}
.with{font-size:12px;color:#7c6f6b;margin:0 0 12px}
.qrbox{display:inline-block;padding:10px;border:1px solid #f0e2dd;border-radius:18px;background:#fff}
#qr{display:block;width:210px;height:210px;image-rendering:pixelated}
.code{direction:ltr;font-family:ui-monospace,Menlo,monospace;font-size:9.5px;color:#a99a95;margin:8px 0 0;word-break:break-all;line-height:1.5}
.dash{border-top:1px dashed #ecd9d3;margin:14px 0 12px}
.btn{display:block;width:100%;text-align:center;text-decoration:none;border-radius:15px;padding:13px 12px;font-weight:700;font-size:14px;margin:8px 0 0;border:1px solid transparent;cursor:pointer;font-family:inherit}
.btn.main{background:#c85d70;color:#fff}
.btn.ghost{background:#fff;border-color:#f0dcd4;color:#a8455a}
.ok{background:#eef7f1;border:1px solid #cfe6d8;color:#225f45;border-radius:14px;padding:11px;font-size:13px;margin:0 0 10px}
.warn{background:#fff5e8;border:1px solid #f2ddbd;color:#8a5a16;border-radius:14px;padding:11px;font-size:12.5px;margin:0 0 10px}
.bad{background:#fdeeee;border:1px solid #f2c9c9;color:#a33b3b;border-radius:14px;padding:11px;font-size:12.5px;margin:0 0 10px}
.note{font-size:10.5px;color:#9b8d88;margin-top:12px;line-height:1.7}
.foot{margin-top:14px;text-align:center;font-size:10.5px;color:#a99a95}
</style>`;
}

function renderTicketHtml(res, opts) {
  const o = opts || {};
  res.status(o.status || 200);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader(
    'Content-Security-Policy',
    `default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src ${FRONTEND_BASE}; script-src 'self' 'unsafe-inline'; connect-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`
  );
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.send(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<meta name="theme-color" content="#c85d70"><meta name="robots" content="noindex,nofollow">
<title>${H(o.title || 'تذكرة دخول — مناسباتك')}</title>
${o.canonical ? `<link rel="canonical" href="${H(o.canonical)}">` : ''}
${ticketCss()}</head><body>${o.body || ''}</body></html>`);
}

/* GET /t/qr.js — مُرمِّز QR نفسه المستخدم في التطبيق (بلا CDN). */
router.get('/t/qr.js', (req, res) => {
  let src = '';
  try {
    src = fs.readFileSync(path.join(__dirname, 'ticket-qr.txt'), 'utf8');
  } catch (_) {
    src = '';
  }
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.send(src);
});

/* GET /t/:token — صفحة التذكرة: تعمل بلا تسجيل دخول، وبلا رقم هاتف. */
router.get('/t/:token', pageLimiter, asyncRoute(async (req, res) => {
  const token = String(req.params.token || '');
  const parsed = verifyTicketToken(token);

  const shell = (inner, status, title) => renderTicketHtml(res, {
    status,
    title,
    canonical: `${PUBLIC_BASE}/t/${encodeURIComponent(token.slice(0, 400))}`,
    body: inner,
  });

  const problemPage = (headline, text) => shell(
    `<div class="card">
      <div class="top"><div class="brand"><span class="mono">م</span> مناسباتك</div><h1>${H(headline)}</h1></div>
      <div class="body"><div class="bad">${H(text)}</div>
      <div class="note">تأكد من الرابط اللي وصلك، أو اطلب من صاحب المناسبة يرسل تذكرتك من جديد.</div></div>
    </div>`,
    404,
    `${headline} — مناسباتك`
  );

  if (!parsed.ok) {
    return parsed.code === 'expired'
      ? problemPage('انتهت صلاحية التذكرة', 'التذكرة تنتهي بعد يوم من تاريخ المناسبة.')
      : problemPage('التذكرة غير صحيحة', 'الرابط مو تذكرة صحيحة، أو انمسح حرف منه.');
  }

  const nb = await loadSeries(parsed.notebookId);
  if (!nb || !nb.tickets_enabled) {
    return problemPage('التذاكر موقوفة', 'تذاكر الدخول لهذه المناسبة مو مفعّلة حالياً.');
  }
  const guest = await db.get(
    'SELECT id, name, status, headcount, attended_at FROM guests WHERE id = $1 AND notebook_id = $2',
    [parsed.guestId, nb.id]
  );
  if (!guest) return problemPage('التذكرة غير صحيحة', 'ما لقينا هذه التذكرة في قائمة الضيوف.');

  const place = placeOf(nb);
  const attended = Boolean(guest.attended_at);
  const people = Number(guest.headcount || 0);
  const expiryIso = expiryIsoFor(nb);

  return shell(
    `<div class="card">
      <div class="top">
        <div class="brand"><span class="mono">م</span> مناسباتك · تذكرة دخول</div>
        <h1>${H(nb.title)}</h1>
        <span class="chip">${H(nb.occasion)}</span>
        <div class="meta"><b>${H(dateAr(nb.event_date))}</b> · ${H(SLOT_AR[nb.slot] || '')}${place ? `<br>${H(place)}` : ''}</div>
      </div>
      <div class="body">
        ${attended ? `<div class="ok">✓ تم الدخول ${H(timeAr(guest.attended_at))} — هذه التذكرة استُخدمت.</div>` : ''}
        <p class="owner">الضيف</p>
        <p class="guest">${H(guest.name)}</p>
        <p class="with">${people > 1 ? `تذكرة لـ ${people} أشخاص` : 'تذكرة لشخص واحد'}</p>
        ${attended ? '' : '<div class="qrbox"><canvas id="qr" width="210" height="210" aria-label="رمز دخول"></canvas></div>'}
        <div class="code">${H(token.length > 120 ? token.slice(0, 120) + '…' : token)}</div>
        <div class="dash"></div>
        ${attended ? '' : '<button class="btn main" id="dl" type="button">حمّل التذكرة صورة</button>'}
        <div class="note">التذكرة صالحة مرة واحدة عند الباب، ومرتبطة بهذه المناسبة فقط. تنتهي بعد ${H(expiryIso ? dateAr(expiryIso) : '')}.</div>
      </div>
    </div>
    <div class="foot">مناسباتك · كل مناسبتك في مكان واحد</div>
    <script src="/t/qr.js"></script>
    <script>
    (function(){
      var token = ${JSON.stringify(token)};
      var name = ${JSON.stringify(guest.name)};
      var title = ${JSON.stringify(nb.title)};
      var canvas = document.getElementById('qr');
      function draw(size, quiet){
        var q = window.EyhQR && window.EyhQR.encode(token);
        if (!q) return null;
        var pad = quiet || 4;
        var total = q.size + pad * 2;
        var scale = Math.max(1, Math.floor(size / total));
        var px = total * scale;
        var c = canvas;
        c.width = px; c.height = px;
        c.style.width = size + 'px'; c.style.height = size + 'px';
        var ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, px, px);
        ctx.fillStyle = '#1b1416';
        for (var y = 0; y < q.size; y++) for (var x = 0; x < q.size; x++) {
          if (q.matrix[y][x]) ctx.fillRect((x + pad) * scale, (y + pad) * scale, scale, scale);
        }
        return { px: px, canvas: c };
      }
      var drawn = canvas ? draw(210, 4) : null;
      var btn = document.getElementById('dl');
      if (btn && drawn) {
        btn.addEventListener('click', function(){
          var big = document.createElement('canvas');
          var side = 420, cap = 46, pad = 16;
          big.width = side; big.height = side + cap;
          var ctx = big.getContext('2d');
          ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, big.width, big.height);
          ctx.drawImage(drawn.canvas, pad, pad, side - pad * 2, side - pad * 2);
          ctx.fillStyle = '#873650'; ctx.font = '700 18px Tajawal, system-ui, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillText('مناسباتك · ' + name, side / 2, side + 30);
          try {
            var a = document.createElement('a');
            a.href = big.toDataURL('image/png');
            a.download = 'ticket-' + (name || 'guest').replace(/\\s+/g, '-') + '.png';
            document.body.appendChild(a); a.click(); a.remove();
            btn.textContent = 'تم التنزيل ✓';
          } catch (e) { btn.textContent = 'ما قدرنا ننزّل الصورة — اعمل لقطة للشاشة'; }
        });
      }
      if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
        document.documentElement.style.colorScheme = 'light';
      }
    })();
    </script>`,
    200,
    `${nb.title} — تذكرة ${guest.name}`
  );
}));

module.exports = { router, verifyTicketToken, ticketToken, expiryFor };
