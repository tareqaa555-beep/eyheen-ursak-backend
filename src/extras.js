'use strict';
/**
 * «مناسباتك» — ميزات ما بعد الحجز الأساسي.
 *
 * يُركَّب هذا الراوتر في app.js تحت /api قبل مسار 404، ويستخدم نفس أدوات
 * المصادقة والصلاحيات والتنسيق المستخدمة في التطبيق، فلا يأتي بمصادقة ثانية.
 *
 * الحزمة الأولى (هذا الملف):
 *   ١) «اطلب عرض سعر» — طلب واحد لتاريخ/فترة على أي عدد من الصالات، صاحب كل صالة
 *      يرد بسعر أو يعتذر، والطلب ينتهي بعد 48 ساعة، والعميل يحوّل عرضاً إلى حجز.
 *   ٢) «طلب معاينة» — قبول / اقتراح وقت ثانٍ / اعتذار، تذكير قبل الزيارة،
 *      وحقول محفوظة (نتيجة الزيارة والحجز الناتج) لحساب الزيارات والتحويلات.
 *
 * كل مسار يحكم الصلاحية على مستوى الصف نفسه: صاحب الصالة يرى ويعدّل صفّه فقط،
 * والعميل يرى طلباته فقط، وأي محاولة خارج ذلك ترجع 401 (بلا جلسة) أو 403.
 */
const express = require('express');
const crypto = require('node:crypto');

const db = require('./db');
const auth = require('./auth');

const router = express.Router();

/* ─────────────────────────── أدوات مشتركة ─────────────────────────── */

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const fail = (res, status, error) => res.status(status).json({ error });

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

/** تاريخ اليوم في صنعاء/عدن (UTC+3 بلا توقيت صيفي). */
function adenToday() {
  return new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10);
}

function addDays(iso, days) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function newCode(prefix) {
  return prefix + crypto.randomBytes(7).toString('hex');
}

const SLOTS = ['morning', 'evening', 'full'];
const OCCASIONS = ['عرس', 'خطوبة', 'تخرج', 'عيد ميلاد', 'مؤتمر', 'معرض'];
const slotOk = (v) => SLOTS.includes(v);

function cleanText(value, max) {
  const s = String(value === undefined || value === null ? '' : value).trim();
  return s ? s.slice(0, max) : null;
}

function clientIp(req) {
  return String((req.headers['x-forwarded-for'] || '').split(',')[0] || req.ip || '').slice(0, 60);
}

function stamp(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** هل الفترة مشغولة في تقويم الصالة؟ (يوم كامل يحجب الفترتين، والفترة تحجب نفسها فقط) */
async function hallSlotBusy(client, hallId, date, slot) {
  const q = await client.query(
    `SELECT slot FROM hall_dates
      WHERE hall_id = $1 AND date = $2::date AND state IN ('booked', 'hold')
        AND (slot = 'full' OR slot = $3 OR $3 = 'full')`,
    [hallId, date, slot]
  );
  return q.rows.length > 0;
}

/* ═════════════════════════ ١) اطلب عرض سعر ═════════════════════════ */

/** ينقضي الطلب وعروضه بانقضاء الـ48 ساعة — يُستدعى قبل كل قراءة/كتابة. */
async function expireQuotes() {
  await db.query(
    `UPDATE quotes q
        SET status = 'expired'
       FROM quote_requests qr
      WHERE q.request_id = qr.id AND q.status IN ('pending', 'offered') AND qr.expires_at < now()`
  );
  await db.query(`UPDATE quote_requests SET status = 'expired' WHERE status = 'open' AND expires_at < now()`);
}

function hoursLeft(expiresAt) {
  const ms = new Date(expiresAt).getTime() - Date.now();
  return ms <= 0 ? 0 : Math.ceil(ms / 3600000);
}

function quoteJson(row) {
  return {
    id: row.id,
    hall_id: row.hall_id,
    hall_name: row.hall_name,
    hall_area: row.hall_area || '',
    hall_city: row.hall_city || '',
    hall_cover: row.hall_cover || null,
    phone: row.phone || '',
    status: row.status,
    price: row.price === null || row.price === undefined ? null : Number(row.price),
    message: row.message || '',
    booking_id: row.booking_id || null,
    responded_at: stamp(row.responded_at),
    created_at: stamp(row.created_at),
  };
}

function requestJson(row, quotes) {
  return {
    id: row.id,
    code: row.code,
    occasion: row.occasion || 'عرس',
    date: row.date,
    slot: row.slot || 'full',
    guests: row.guests === null || row.guests === undefined ? null : Number(row.guests),
    budget: row.budget === null || row.budget === undefined ? null : Number(row.budget),
    note: row.note || '',
    status: row.status,
    expires_at: stamp(row.expires_at),
    hours_left: hoursLeft(row.expires_at),
    created_at: stamp(row.created_at),
    quotes: (quotes || []).map(quoteJson),
    halls_count: (quotes || []).length,
    offers_count: (quotes || []).filter((q) => q.status === 'offered' || q.status === 'converted').length,
  };
}

const REQUEST_SELECT = `
  SELECT qr.id, qr.code, qr.occasion, to_char(qr.event_date, 'YYYY-MM-DD') AS date,
         qr.slot, qr.guests, qr.budget, qr.note, qr.status, qr.expires_at, qr.created_at
    FROM quote_requests qr`;

async function quotesFor(requestIds) {
  if (!requestIds.length) return [];
  return db.all(
    `SELECT q.id, q.request_id, q.hall_id, q.status, q.price, q.message, q.booking_id, q.responded_at, q.created_at,
            h.name AS hall_name, h.area AS hall_area, h.city AS hall_city, h.cover_url AS hall_cover,
            CASE WHEN h.phone_is_reserved THEN '' ELSE h.phone END AS phone
       FROM quotes q JOIN halls h ON h.id = q.hall_id
      WHERE q.request_id = ANY($1::int[])
      ORDER BY q.price NULLS LAST, q.id`,
    [requestIds]
  );
}

/* POST /api/quotes/requests — العميل يطلب عرض سعر من أي عدد من الصالات. */
router.post('/api/quotes/requests', auth.requireAuth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const rawIds = Array.isArray(body.hall_ids) ? body.hall_ids : [];
  const hallIds = [...new Set(rawIds.map((x) => toInt(x, 0)).filter((x) => x > 0))];
  const date = isoDate(body.date);
  const slot = String(body.slot || 'full');
  const guests = body.guests === undefined || body.guests === null || body.guests === '' ? null : toInt(body.guests, null);
  const budget = body.budget === undefined || body.budget === null || body.budget === '' ? null : toInt(body.budget, null);
  const occasion = OCCASIONS.includes(String(body.occasion || '').trim()) ? String(body.occasion).trim() : 'عرس';

  if (!hallIds.length) return fail(res, 400, 'اختر صالة واحدة على الأقل');
  if (hallIds.length > 500) return fail(res, 400, 'العدد كبير مرة — اختر 500 صالة أو أقل');
  if (!date) return fail(res, 400, 'اختر تاريخ المناسبة بصيغة سنة-شهر-يوم');
  if (date < adenToday()) return fail(res, 400, 'التاريخ فات، اختر يوم جاي');
  if (!slotOk(slot)) return fail(res, 400, 'الفترة لازم تكون صباحي أو مسائي أو يوم كامل');
  if (guests !== null && (guests < 1 || guests > 5000)) return fail(res, 400, 'عدد الحضور غير منطقي');
  if (budget !== null && (budget < 0 || budget > 500000000)) return fail(res, 400, 'الميزانية غير منطقية');

  const halls = await db.all(
    `SELECT id, owner_id FROM halls WHERE id = ANY($1::int[]) AND status = 'published' AND visible = true`,
    [hallIds]
  );
  if (!halls.length) return fail(res, 409, 'الصالات المختارة غير متاحة لعروض الأسعار حالياً');

  await expireQuotes();

  const code = newCode('q');
  const request = await db.tx(async (client) => {
    const row = await client.query(
      `INSERT INTO quote_requests (code, customer_id, occasion, event_date, slot, guests, budget, note)
       VALUES ($1,$2,$3,$4::date,$5,$6,$7,$8) RETURNING id`,
      [code, req.user.id, occasion, date, slot, guests, budget, cleanText(body.note, 500)]
    );
    const id = row.rows[0].id;
    for (const h of halls) {
      await client.query(
        `INSERT INTO quotes (request_id, hall_id, owner_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
        [id, h.id, h.owner_id || null]
      );
    }
    return id;
  });

  const head_ = await db.get(`${REQUEST_SELECT} WHERE qr.id = $1`, [request]);
  const qs = await quotesFor([request]);
  res.status(201).json({
    request: requestJson(head_, qs),
    skipped_halls: hallIds.filter((id) => !halls.some((h) => h.id === id)).length,
    message: 'وصل طلبك لكل صالة اخترتها — الرد توصلك هنا، والعروض تنتهي بعد 48 ساعة.',
  });
}));

/* GET /api/quotes/mine — طلبات العميل وعروضها. */
router.get('/api/quotes/mine', auth.requireAuth, asyncRoute(async (req, res) => {
  await expireQuotes();
  const rows = await db.all(`${REQUEST_SELECT} WHERE qr.customer_id = $1 ORDER BY qr.created_at DESC LIMIT 60`, [req.user.id]);
  const qs = await quotesFor(rows.map((r) => r.id));
  const byRequest = new Map();
  for (const q of qs) {
    if (!byRequest.has(q.request_id)) byRequest.set(q.request_id, []);
    byRequest.get(q.request_id).push(q);
  }
  res.json({
    requests: rows.map((r) => requestJson(r, byRequest.get(r.id) || [])),
    count: rows.length,
  });
}));

/* GET /api/quotes/:id — تفاصيل طلب للعميل صاحبه فقط. */
router.get('/api/quotes/:id', auth.requireAuth, asyncRoute(async (req, res) => {
  await expireQuotes();
  const id = toInt(req.params.id);
  if (!id) return fail(res, 400, 'رقم الطلب غير صحيح');
  const row = await db.get(`${REQUEST_SELECT} WHERE qr.id = $1`, [id]);
  if (!row) return fail(res, 404, 'الطلب غير موجود');
  const owner = await db.get('SELECT customer_id FROM quote_requests WHERE id = $1', [id]);
  if (owner.customer_id !== req.user.id && req.user.role !== 'admin') {
    return fail(res, 403, 'هذا الطلب مو لك');
  }
  const qs = await quotesFor([id]);
  res.json({ request: requestJson(row, qs) });
}));

/* GET /api/owner/quotes — عروض صالات صاحب الحساب فقط. */
router.get('/api/owner/quotes', auth.requireAuth, auth.requireRole('owner', 'admin'), asyncRoute(async (req, res) => {
  await expireQuotes();
  const asAdmin = req.user.role === 'admin';
  const wanted = String((req.query && req.query.status) || 'open');
  const rows = await db.all(
    `SELECT q.id, q.status, q.price, q.message, q.responded_at, q.created_at,
            qr.id AS request_id, qr.code, qr.occasion, to_char(qr.event_date, 'YYYY-MM-DD') AS date,
            qr.slot, qr.guests, qr.budget, qr.note, qr.expires_at, qr.status AS request_status,
            h.id AS hall_id, h.name AS hall_name, u.name AS customer_name
       FROM quotes q
       JOIN quote_requests qr ON qr.id = q.request_id
       JOIN halls h ON h.id = q.hall_id
       LEFT JOIN users u ON u.id = qr.customer_id
      WHERE ($1::boolean OR h.owner_id = $2)
        AND ($3 = 'all' OR qr.status = 'open')
      ORDER BY qr.event_date ASC, q.id ASC
      LIMIT 200`,
    [asAdmin, req.user.id, wanted]
  );
  res.json({
    quotes: rows.map((r) => ({
      id: r.id,
      request_id: r.request_id,
      code: r.code,
      occasion: r.occasion,
      date: r.date,
      slot: r.slot,
      guests: r.guests === null ? null : Number(r.guests),
      budget: r.budget === null ? null : Number(r.budget),
      note: r.note || '',
      customer_name: r.customer_name || 'عميل',
      hall_id: r.hall_id,
      hall_name: r.hall_name,
      status: r.status,
      price: r.price === null ? null : Number(r.price),
      message: r.message || '',
      expires_at: stamp(r.expires_at),
      hours_left: hoursLeft(r.expires_at),
      responded_at: stamp(r.responded_at),
      created_at: stamp(r.created_at),
    })),
    count: rows.length,
  });
}));

/** يجيب عرضاً بصلاحية صاحب الصالة، أو يرسل الرد المناسب ويرجع null. */
async function ownerQuote(req, res) {
  const id = toInt(req.params.id);
  if (!id) { fail(res, 400, 'رقم العرض غير صحيح'); return null; }
  const row = await db.get(
    `SELECT q.*, qr.status AS request_status, qr.expires_at, qr.event_date, qr.slot AS request_slot,
            qr.customer_id, h.owner_id, h.name AS hall_name
       FROM quotes q
       JOIN quote_requests qr ON qr.id = q.request_id
       JOIN halls h ON h.id = q.hall_id
      WHERE q.id = $1`,
    [id]
  );
  if (!row) { fail(res, 404, 'العرض غير موجود'); return null; }
  if (row.owner_id !== req.user.id && req.user.role !== 'admin') {
    fail(res, 403, 'هذا العرض لصالة ثانية — ما عندك صلاحية عليه');
    return null;
  }
  return row;
}

function quoteExpired(row) {
  return row.request_status !== 'open' || new Date(row.expires_at).getTime() <= Date.now();
}

/* POST /api/quotes/:id/offer — صاحب الصالة يرد بسعر. */
router.post('/api/quotes/:id/offer', auth.requireAuth, auth.requireRole('owner', 'admin'), asyncRoute(async (req, res) => {
  const row = await ownerQuote(req, res);
  if (!row) return undefined;
  const price = toInt((req.body || {}).price, 0);
  const message = cleanText((req.body || {}).message, 400);
  if (!price || price < 1000 || price > 200000000) return fail(res, 400, 'اكتب سعراً صحيحاً (بالريال اليمني)');
  if (quoteExpired(row)) return fail(res, 409, 'انتهت مدة هذا الطلب (48 ساعة) — ما نقدر نرسل عرض');
  if (!['pending', 'offered'].includes(row.status)) return fail(res, 409, 'هذا العرض مغلق');

  const updated = await db.get(
    `UPDATE quotes SET status = 'offered', price = $2, message = $3, responded_at = now()
      WHERE id = $1 RETURNING id, status, price, message, responded_at`,
    [row.id, price, message]
  );
  res.json({
    quote: {
      id: updated.id, status: updated.status, price: Number(updated.price),
      message: updated.message || '', responded_at: stamp(updated.responded_at),
    },
    hall_name: row.hall_name,
    message_text: 'تم إرسال عرضك للعميل، ويقدر يحوّله لحجز من التطبيق.',
  });
}));

/* POST /api/quotes/:id/decline — صاحب الصالة يعتذر عن الطلب. */
router.post('/api/quotes/:id/decline', auth.requireAuth, auth.requireRole('owner', 'admin'), asyncRoute(async (req, res) => {
  const row = await ownerQuote(req, res);
  if (!row) return undefined;
  if (quoteExpired(row)) return fail(res, 409, 'انتهت مدة هذا الطلب');
  if (!['pending', 'offered'].includes(row.status)) return fail(res, 409, 'هذا العرض مغلق');
  const message = cleanText((req.body || {}).message, 300);
  await db.query(
    `UPDATE quotes SET status = 'declined', message = $2, responded_at = now() WHERE id = $1`,
    [row.id, message]
  );
  res.json({ ok: true, status: 'declined', message_text: 'تم الاعتذار عن الطلب، والعميل يشوف الرد.' });
}));

/* POST /api/quotes/:id/convert — العميل يحوّل عرض السعر إلى حجز. */
router.post('/api/quotes/:id/convert', auth.requireAuth, asyncRoute(async (req, res) => {
  await expireQuotes();
  const id = toInt(req.params.id);
  if (!id) return fail(res, 400, 'رقم العرض غير صحيح');
  const row = await db.get(
    `SELECT q.*, qr.customer_id, qr.status AS request_status, qr.expires_at, qr.occasion,
            to_char(qr.event_date, 'YYYY-MM-DD') AS date, qr.slot, qr.guests, qr.note, qr.budget,
            h.name AS hall_name, h.owner_id, h.deposit_amount, h.price_from
       FROM quotes q
       JOIN quote_requests qr ON qr.id = q.request_id
       JOIN halls h ON h.id = q.hall_id
      WHERE q.id = $1`,
    [id]
  );
  if (!row) return fail(res, 404, 'العرض غير موجود');
  if (row.customer_id !== req.user.id && req.user.role !== 'admin') return fail(res, 403, 'هذا العرض مو لك');
  if (row.status !== 'offered') return fail(res, 409, 'ما فيه عرض سعر من الصالة على هذا الطلب بعد');
  if (quoteExpired(row)) return fail(res, 409, 'انتهت مدة العرض (48 ساعة) — اطلب عرضاً جديداً');

  const deposit = Number(row.deposit_amount || 0);
  let bookingId = null;
  try {
    bookingId = await db.tx(async (client) => {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`hall:${row.hall_id}:${row.date}:${row.slot}`]);
      if (await hallSlotBusy(client, row.hall_id, row.date, row.slot)) {
        throw Object.assign(new Error('الموعد انحجز في هذه الصالة — جرّب فترة ثانية أو عرض صالة أخرى'), { status: 409 });
      }
      const inserted = await client.query(
        `INSERT INTO bookings (hall_id, customer_id, date, slot, guests, note, status, price, occasion, event_type,
                               deposit_amount, deposit_state, payment_status, notice)
         VALUES ($1,$2,$3::date,$4,$5,$6,'requested',$7,$8,$8,$9,$10,$11,$12) RETURNING id`,
        [
          row.hall_id, row.customer_id, row.date, row.slot, row.guests,
          (row.note || '') + (row.note ? ' · ' : '') + 'محوّل من عرض سعر ' + (row.code || ''),
          Number(row.price || 0), row.occasion || 'عرس', deposit,
          deposit > 0 ? 'due' : 'none',
          deposit > 0 ? 'بانتظار دفع العربون' : 'بدون عربون',
          deposit > 0
            ? `حجزك جاهز من عرض السعر، وباقي عربون ${deposit.toLocaleString('en-US')} ريال لتثبيت الموعد.`
            : 'حجزك جاهز من عرض السعر، والصالة بانتظارك.',
        ]
      );
      const newId = inserted.rows[0].id;
      await client.query(
        `UPDATE quotes SET status = 'converted', booking_id = $2 WHERE id = $1`,
        [row.id, newId]
      );
      // بقية الصالات في نفس الطلب: الطلب انحجز، فتُقفل عروضها.
      await client.query(
        `UPDATE quotes SET status = 'expired' WHERE request_id = $1 AND id <> $2 AND status IN ('pending', 'offered')`,
        [row.request_id, row.id]
      );
      await client.query(`UPDATE quote_requests SET status = 'booked' WHERE id = $1`, [row.request_id]);
      return newId;
    });
  } catch (err) {
    if (err && err.status) return fail(res, err.status, err.message);
    if (err && err.code === '23505') return fail(res, 409, 'الموعد انحجز في هذه الصالة — جرّب فترة ثانية أو صالة أخرى');
    throw err;
  }

  res.status(201).json({
    booking_id: bookingId,
    hall_name: row.hall_name,
    price: Number(row.price || 0),
    deposit_amount: deposit,
    message: 'تم تحويل عرض السعر إلى حجز — تلقاه في «طلباتي» وباقي تثبيت العربون لو مطلوب.',
  });
}));

/* ═════════════════════════ ٢) طلب معاينة ═════════════════════════ */

function visitJson(row) {
  return {
    id: row.id,
    code: row.code,
    hall_id: row.hall_id,
    hall_name: row.hall_name || null,
    hall_area: row.hall_area || '',
    date: row.date,
    time_text: row.time_text || '',
    note: row.note || '',
    status: row.status,
    proposed_date: row.proposed_date || null,
    proposed_time: row.proposed_time || '',
    owner_reply: row.owner_reply || '',
    customer_name: row.customer_name || null,
    customer_phone: row.customer_phone || null,
    outcome: row.outcome || null,
    converted_booking_id: row.converted_booking_id || null,
    reminder_at: stamp(row.reminder_at),
    reminder_sent: Boolean(row.reminder_sent),
    created_at: stamp(row.created_at),
  };
}

const VISIT_SELECT = `
  SELECT v.id, v.code, v.hall_id, v.visit_date::text AS date, v.time_text, v.note, v.status,
         v.proposed_date::text AS proposed_date, v.proposed_time, v.owner_reply, v.outcome,
         v.converted_booking_id, v.reminder_at, v.reminder_sent, v.created_at,
         h.name AS hall_name, h.area AS hall_area,
         u.name AS customer_name,
         CASE WHEN h.phone_is_reserved THEN '' ELSE h.phone END AS customer_phone
    FROM visits v
    JOIN halls h ON h.id = v.hall_id
    JOIN users u ON u.id = v.customer_id`;

/* POST /api/visits — العميل يطلب معاينة صالة. */
router.post('/api/visits', auth.requireAuth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const hallId = toInt(body.hall_id);
  const date = isoDate(body.date);
  const timeText = cleanText(body.time_text, 60);
  if (!hallId) return fail(res, 400, 'حدد الصالة');
  if (!date) return fail(res, 400, 'اختر يوم المعاينة');
  if (date < adenToday()) return fail(res, 400, 'التاريخ فات، اختر يوم جاي');
  if (date > addDays(adenToday(), 365)) return fail(res, 400, 'المعاينة بعيدة مرة — أقصى شيء سنة');

  const hall = await db.get(`SELECT id, owner_id, status FROM halls WHERE id = $1`, [hallId]);
  if (!hall) return fail(res, 404, 'الصالة غير موجودة');
  if (hall.status !== 'published') return fail(res, 409, 'هذه الصالة غير متاحة للمعاينة حالياً');

  const dup = await db.get(
    `SELECT id FROM visits WHERE hall_id = $1 AND customer_id = $2 AND visit_date = $3::date
        AND status IN ('requested', 'accepted', 'rescheduled')`,
    [hallId, req.user.id, date]
  );
  if (dup) return fail(res, 409, 'عندك طلب معاينة لنفس اليوم — تلقى الرد في «طلباتي»');

  const row = await db.get(
    `INSERT INTO visits (code, hall_id, customer_id, visit_date, time_text, note)
     VALUES ($1,$2,$3,$4::date,$5,$6) RETURNING id`,
    [newCode('v'), hallId, req.user.id, date, timeText, cleanText(body.note, 400)]
  );
  const full = await db.get(`${VISIT_SELECT} WHERE v.id = $1`, [row.id]);
  res.status(201).json({ visit: visitJson(full), message: 'وصل طلب المعاينة للصالة، ويردون عليك بالقبول أو بوقت ثاني.' });
}));

/* GET /api/visits/mine — معاينات العميل. */
router.get('/api/visits/mine', auth.requireAuth, asyncRoute(async (req, res) => {
  const rows = await db.all(
    `${VISIT_SELECT} WHERE v.customer_id = $1 ORDER BY v.visit_date DESC, v.id DESC LIMIT 50`,
    [req.user.id]
  );
  res.json({ visits: rows.map(visitJson), count: rows.length });
}));

/* GET /api/owner/visits — معاينات صالات صاحب الحساب فقط (+ إحصاء بسيط). */
router.get('/api/owner/visits', auth.requireAuth, auth.requireRole('owner', 'admin'), asyncRoute(async (req, res) => {
  const asAdmin = req.user.role === 'admin';
  const from = isoDate(req.query && req.query.from) || adenToday();
  const to = isoDate(req.query && req.query.to) || addDays(from, 60);
  const rows = await db.all(
    `${VISIT_SELECT}
      WHERE ($1::boolean OR h.owner_id = $2)
        AND v.visit_date BETWEEN $3::date AND $4::date
      ORDER BY v.visit_date ASC, v.id ASC
      LIMIT 200`,
    [asAdmin, req.user.id, from, to]
  );
  const stats = await db.all(
    `SELECT h.id AS hall_id, h.name AS hall_name,
            count(v.id) AS visits,
            count(v.id) FILTER (WHERE v.status IN ('accepted', 'done')) AS accepted,
            count(v.id) FILTER (WHERE v.outcome = 'converted' OR v.converted_booking_id IS NOT NULL) AS converted
       FROM halls h LEFT JOIN visits v ON v.hall_id = h.id AND v.visit_date >= $3::date
      WHERE ($1::boolean OR h.owner_id = $2)
      GROUP BY h.id, h.name ORDER BY h.id`,
    [asAdmin, req.user.id, from]
  );
  res.json({
    from, to,
    visits: rows.map(visitJson),
    count: rows.length,
    stats: stats.map((s) => ({
      hall_id: s.hall_id,
      hall_name: s.hall_name,
      visits: Number(s.visits),
      accepted: Number(s.accepted),
      converted: Number(s.converted),
      conversion: Number(s.visits) ? Math.round((Number(s.converted) / Number(s.visits)) * 100) : 0,
    })),
  });
}));

/* PATCH /api/visits/:id — قبول / اقتراح وقت ثانٍ / اعتذار / تسجيل الزيارة / إلغاء العميل. */
router.patch('/api/visits/:id', auth.requireAuth, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  const body = req.body || {};
  const action = String(body.action || body.status || '').trim();
  if (!id) return fail(res, 400, 'رقم الطلب غير صحيح');
  if (!['accept', 'reschedule', 'decline', 'done', 'cancel', 'confirm'].includes(action)) {
    return fail(res, 400, 'الإجراء لازم يكون accept أو reschedule أو decline أو done أو cancel أو confirm');
  }

  const row = await db.get(
    `SELECT v.*, h.owner_id, h.name AS hall_name FROM visits v JOIN halls h ON h.id = v.hall_id WHERE v.id = $1`,
    [id]
  );
  if (!row) return fail(res, 404, 'طلب المعاينة غير موجود');
  const isOwner = row.owner_id === req.user.id || req.user.role === 'admin';
  const isCustomer = row.customer_id === req.user.id || req.user.role === 'admin';
  if (!isOwner && !isCustomer) return fail(res, 403, 'هذا الطلب مو لك');

  const reply = cleanText(body.message || body.owner_reply, 300);
  const openStatuses = ['requested', 'accepted', 'rescheduled'];

  if (action === 'cancel') {
    if (!isCustomer) return fail(res, 403, 'الإلغاء من حق العميل صاحب الطلب');
    if (!openStatuses.includes(row.status)) return fail(res, 409, 'هذا الطلب مغلق');
    await db.query(`UPDATE visits SET status = 'cancelled', updated_at = now() WHERE id = $1`, [id]);
    return res.json({ ok: true, status: 'cancelled' });
  }

  if (action === 'confirm') {
    // العميل يوافق على الوقت البديل الذي اقترحه صاحب الصالة.
    if (row.customer_id !== req.user.id && req.user.role !== 'admin') return fail(res, 403, 'التأكيد من حق العميل صاحب الطلب');
    if (row.status !== 'rescheduled' || !row.proposed_date) return fail(res, 409, 'ما فيه وقت بديل بانتظار موافقتك');
    const accepted = await db.get(
      `UPDATE visits
          SET visit_date = proposed_date, time_text = COALESCE(proposed_time, time_text),
              status = 'accepted', reminder_at = (proposed_date::timestamp - interval '1 day'),
              reminder_sent = false, proposed_date = NULL, proposed_time = NULL, updated_at = now()
        WHERE id = $1 RETURNING id`,
      [id]
    );
    const full = await db.get(`${VISIT_SELECT} WHERE v.id = $1`, [accepted.id]);
    return res.json({ visit: visitJson(full), message: 'تم تثبيت المعاينة في الوقت البديل.' });
  }

  if (!isOwner) return fail(res, 403, 'الرد على المعاينة من حق صاحب الصالة');
  if (!openStatuses.includes(row.status)) return fail(res, 409, 'هذا الطلب مغلق');

  if (action === 'accept') {
    await db.query(
      `UPDATE visits
          SET status = 'accepted', owner_reply = COALESCE($2, owner_reply),
              reminder_at = (visit_date::timestamp - interval '1 day'), reminder_sent = false, updated_at = now()
        WHERE id = $1`,
      [id, reply]
    );
  } else if (action === 'reschedule') {
    const proposed = isoDate(body.proposed_date);
    if (!proposed) return fail(res, 400, 'حدد اليوم البديل');
    if (proposed < adenToday()) return fail(res, 400, 'اليوم البديل فات');
    await db.query(
      `UPDATE visits
          SET status = 'rescheduled', proposed_date = $2::date, proposed_time = $3,
              owner_reply = COALESCE($4, owner_reply), updated_at = now()
        WHERE id = $1`,
      [id, proposed, cleanText(body.proposed_time, 60), reply]
    );
  } else if (action === 'decline') {
    await db.query(
      `UPDATE visits SET status = 'declined', owner_reply = COALESCE($2, owner_reply), updated_at = now() WHERE id = $1`,
      [id, reply]
    );
  } else if (action === 'done') {
    const outcome = ['visited', 'converted', 'no_show'].includes(String(body.outcome || ''))
      ? String(body.outcome)
      : 'visited';
    // ربط الزيارة بالحجز الفعلي (لو صار) حتى تُحسب التحويلات بدقة.
    const booking = await db.get(
      `SELECT id FROM bookings WHERE hall_id = $1 AND customer_id = $2 AND status IN ('requested', 'confirmed')
        ORDER BY created_at DESC LIMIT 1`,
      [row.hall_id, row.customer_id]
    );
    await db.query(
      `UPDATE visits
          SET status = 'done', outcome = $2, converted_booking_id = COALESCE($3, converted_booking_id),
              owner_reply = COALESCE($4, owner_reply), updated_at = now()
        WHERE id = $1`,
      [id, outcome === 'visited' && booking ? 'converted' : outcome, booking ? booking.id : null, reply]
    );
  }

  const full = await db.get(`${VISIT_SELECT} WHERE v.id = $1`, [id]);
  res.json({ visit: visitJson(full) });
}));

/* POST /api/jobs/visit-reminders — تذكير قبل المعاينة (X-Job-Token، سياج /api/jobs في app.js). */
router.post('/api/jobs/visit-reminders', asyncRoute(async (req, res) => {
  const today = isoDate((req.query && req.query.today) || (req.body && req.body.today)) || adenToday();
  const tomorrow = addDays(today, 1);
  const rows = await db.all(
    `SELECT v.id, v.code, to_char(v.visit_date, 'YYYY-MM-DD') AS date, v.time_text,
            h.name AS hall_name, h.area AS hall_area,
            CASE WHEN h.phone_is_reserved THEN NULL ELSE h.phone END AS hall_phone,
            u.id AS customer_id, u.name AS customer_name, u.phone AS customer_phone,
            o.id AS owner_id, o.phone AS owner_phone
       FROM visits v
       JOIN halls h ON h.id = v.hall_id
       JOIN users u ON u.id = v.customer_id
       LEFT JOIN users o ON o.id = h.owner_id
      WHERE v.status = 'accepted' AND v.visit_date = $1::date`,
    [tomorrow]
  );

  let created = 0;
  for (const r of rows) {
    const when = r.time_text ? `الساعة ${r.time_text}` : 'بالوقت اللي اتفقتم عليه';
    const customerMsg = `تذكير: معاينتك في ${r.hall_name} بكرة (${r.date}) ${when}. إذا ما عاد يناسبك بلّغ الصالة.`;
    const ownerMsg = `تذكير: عندك معاينة بكرة (${r.date}) في ${r.hall_name} للعميل ${r.customer_name} ${
      r.customer_phone ? '— ' + r.customer_phone : ''}`;
    const ins = await db.query(
      `INSERT INTO visit_reminders (visit_id, role, user_id, phone, message, wa_link)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (visit_id, role) DO NOTHING RETURNING id`,
      [
        r.id, 'customer', r.customer_id, r.customer_phone, customerMsg,
        r.customer_phone ? `https://wa.me/967${String(r.customer_phone).replace(/\D/g, '').replace(/^0/, '')}?text=${encodeURIComponent(customerMsg)}` : null,
      ]
    );
    const insOwner = await db.query(
      `INSERT INTO visit_reminders (visit_id, role, user_id, phone, message, wa_link)
       VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (visit_id, role) DO NOTHING RETURNING id`,
      [
        r.id, 'owner', r.owner_id, r.owner_phone, ownerMsg,
        r.owner_phone ? `https://wa.me/967${String(r.owner_phone).replace(/\D/g, '').replace(/^0/, '')}?text=${encodeURIComponent(ownerMsg)}` : null,
      ]
    );
    created += ins.rows.length + insOwner.rows.length;
    await db.query(`UPDATE visits SET reminder_sent = true WHERE id = $1`, [r.id]);
  }

  res.json({ today, visits: rows.length, reminders: created });
}));

module.exports = { router };
