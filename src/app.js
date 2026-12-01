'use strict';
/**
 * تطبيق ايحين عرسك؟ — واجهة REST.
 *
 * المصادقة: رقم هاتف + رمز سري (4-6 أرقام) → bcrypt + JWT (7 أيام).
 * الصلاحيات: customer (يحجز ويقيّم) | owner (يدير صالاته وحجوزاتها) | admin (الكل).
 */
const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const crypto = require('node:crypto');

const db = require('./db');
const auth = require('./auth');

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(cors({ origin: '*', methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'] }));
app.use(express.json({ limit: '256kb' }));

/* ─────────────────────────── أدوات مساعدة ─────────────────────────── */

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const fail = (res, status, error) => res.status(status).json({ error });

function parseJson(value, fallback) {
  if (Array.isArray(value)) return value;
  if (!value) return fallback;
  try {
    const out = JSON.parse(value);
    return Array.isArray(out) ? out : fallback;
  } catch (_) {
    return fallback;
  }
}

function toInt(value, fallback = null) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}

/* ─────────────────────────── فترات اليوم ─────────────────────────── */

const SLOTS = ['morning', 'evening', 'full'];
const SLOT_LABEL = { morning: 'صباحي', evening: 'مسائي', full: 'يوم كامل' };

/** فترة صحيحة، والافتراضي «يوم كامل» للتوافق مع الحجوزات القديمة. */
function slotOf(value, fallback = 'full') {
  const s = String(value || '').trim().toLowerCase();
  if (s === 'morning' || s === 'evening' || s === 'full') return s;
  if (s === 'صباحي') return 'morning';
  if (s === 'مسائي') return 'evening';
  if (s === 'يوم كامل' || s === 'كامل') return 'full';
  return fallback;
}

/** يوم كامل يشغل الفترتين، والفترة الواحدة تشغل نفسها. */
function slotsOf(slot) {
  return slot === 'full' ? ['morning', 'evening'] : [slot];
}

const BUSY_SLOT = 'هذا الموعد محجوز أو عليه طلب قيد المراجعة. جرّب الفترة الثانية أو يوم ثاني';
const BUSY_FULL = 'تحب تحجز اليوم كامل، لكن فيه فترة من اليوم محجوزة أو عليها طلب. اختر الفترة المتاحة أو يوم ثاني';

/** تاريخ بصيغة YYYY-MM-DD فقط، بلا منطقة زمنية. */
function isoDate(value) {
  const s = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + 'T00:00:00Z');
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10) === s ? s : null;
}

function hallJson(row) {
  if (!row) return null;
  const services = parseJson(row.services_json, []);
  return {
    id: row.id,
    owner_id: row.owner_id,
    owner_name: row.owner_name || null,
    name: row.name,
    city: row.city,
    area: row.area,
    capacity: row.capacity,
    price_from: row.price_from,
    cover_url: row.cover_url,
    gallery: parseJson(row.gallery_json, []),
    description: row.description,
    services,
    features: services,
    status: row.status,
    tag: row.tag,
    type: row.type,
    rating: Number(row.rating),
    phone: row.phone,
    deposit_amount: Number(row.deposit_amount || 0),
    video_url: row.video_url,
    visible: row.visible,
    reviews_count: row.reviews_count === undefined ? undefined : Number(row.reviews_count),
    created_at: row.created_at,
  };
}

const BOOKING_SELECT = `
  SELECT b.id,
         b.hall_id,
         h.name  AS hall_name,
         h.area  AS hall_area,
         h.city  AS hall_city,
         h.cover_url AS hall_cover,
         h.phone AS hall_phone,
         h.deposit_amount AS hall_deposit,
         b.customer_id,
         u.name  AS customer_name,
         u.phone AS customer_phone,
         to_char(b.date, 'YYYY-MM-DD') AS date,
         b.slot,
         b.guests,
         b.note,
         b.status,
         b.pack,
         b.event_type,
         b.price,
         b.payment_status,
         b.notice,
         b.deposit_state,
         b.deposit_amount,
         b.deposit_ref,
         b.deposit_at,
         b.request_group_id,
         b.package_id,
         b.created_at
    FROM bookings b
    JOIN halls h ON h.id = b.hall_id
    JOIN users u ON u.id = b.customer_id`;

function bookingJson(row) {
  if (!row) return null;
  return {
    id: row.id,
    hall_id: row.hall_id,
    hall_name: row.hall_name,
    hall_area: row.hall_area,
    hall_city: row.hall_city,
    hall_cover: row.hall_cover,
    hall_phone: row.hall_phone || null,
    hall_deposit: row.hall_deposit === undefined ? undefined : Number(row.hall_deposit || 0),
    customer_id: row.customer_id,
    customer_name: row.customer_name,
    customer_phone: row.customer_phone,
    date: row.date,
    slot: row.slot || 'full',
    slot_label: SLOT_LABEL[row.slot || 'full'],
    guests: row.guests,
    note: row.note,
    status: row.status,
    pack: row.pack,
    event_type: row.event_type,
    price: row.price,
    payment_status: row.payment_status,
    notice: row.notice,
    deposit_state: row.deposit_state || 'none',
    deposit_amount: Number(row.deposit_amount || 0),
    deposit_ref: row.deposit_ref || null,
    deposit_at: row.deposit_at || null,
    request_group_id: row.request_group_id || null,
    package_id: row.package_id || null,
    created_at: row.created_at,
  };
}

/** نص الحالة الظاهر للعميل (لهجة يمنية، بلا تواريخ هجرية). */
function noticeFor(status, hallName, depositAmount = 0) {
  const hasDeposit = Number(depositAmount) > 0;
  if (status === 'confirmed') {
    return hasDeposit
      ? `تم تأكيد حجزك في ${hallName}. العربون وصل والموعد مثبّت باسمك.`
      : `تم تأكيد حجزك في ${hallName}. الصالة بانتظارك في الموعد.`;
  }
  if (status === 'rejected') return 'نعتذر، الصالة ما وافقت على هذا الطلب. جرّب تاريخ ثاني أو صالة ثانية.';
  if (status === 'cancelled') return 'تم إلغاء الطلب، والموعد رجع متاح من جديد.';
  return hasDeposit
    ? `وصل طلبك للصالة، وباقي عربون ${Number(depositAmount).toLocaleString('en-US')} ريال لتثبيت الموعد.`
    : 'وصل طلبك للصالة، وبنبلغك هنا أول ما يتم التأكيد.';
}

/** نصوص حالات العربون وأثرها على payment_status. */
const DEPOSIT = {
  due: { notice: 'طلبك مسجّل، وباقي تدفع العربون عشان يثبت الموعد.', payment: 'بانتظار دفع العربون' },
  sent: { notice: 'وصلنا إشعارك بتحويل العربون، والصالة بتتأكد منه وترد عليك.', payment: 'بانتظار تأكيد استلام العربون' },
  paid: { notice: 'تم استلام العربون، حجزك مثبّت وما عليك غير تجهز لليلتك.', payment: 'العربون مستلم' },
  refunded: { notice: 'تم رجيع العربون، والموعد رجع متاح من جديد.', payment: 'تم رجيع العربون' },
};

/* ─────────────────────────── الحدود والحيوية ─────────────────────────── */

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.LOGIN_RATE_LIMIT || 8),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => `${req.ip}:${auth.normalizePhone((req.body && req.body.phone) || '')}`,
  message: { error: 'محاولات كثيرة. انتظر ربع ساعة وجرّب من جديد' },
});

const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: Number(process.env.REGISTER_RATE_LIMIT || 10),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'طلبات تسجيل كثيرة من هذا الجهاز. جرّب بعد ساعة' },
});

const globalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.API_RATE_LIMIT || 900),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'الطلبات كثيرة على الخادم. جرّب بعد شوي' },
});

app.use('/api', globalLimiter, auth.authOptional);

app.get('/api/health', asyncRoute(async (_req, res) => {
  const ok = await db.ping();
  res.json({ ok, service: 'eyheen-ursak-backend', time: new Date().toISOString() });
}));

/* ─────────────────────────── المصادقة ─────────────────────────── */

app.post('/api/auth/register', registerLimiter, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const phone = auth.normalizePhone(body.phone);
  const name = String(body.name || '').trim();
  const pin = String(body.pin || '').trim();
  const wantedRole = String(body.role || 'customer').trim();

  if (!auth.isValidPhone(phone)) return fail(res, 400, 'رقم الهاتف غير صحيح، اكتبه كامل بـ 7 أو 9 أرقام');
  if (name.length < 2) return fail(res, 400, 'اكتب اسمك كامل');
  if (!auth.isValidPin(pin)) return fail(res, 400, 'الرمز السري لازم من 4 إلى 6 أرقام');
  if (!['customer', 'owner'].includes(wantedRole)) return fail(res, 400, 'نوع الحساب غير صحيح');

  const existing = await db.get('SELECT id FROM users WHERE phone = $1', [phone]);
  if (existing) return fail(res, 409, 'هذا الرقم مسجّل من قبل، جرّب تسجيل الدخول');

  const pinHash = await auth.hashPin(pin);
  const user = await db.get(
    `INSERT INTO users (phone, name, pin_hash, role) VALUES ($1, $2, $3, $4)
     RETURNING id, phone, name, role, created_at`,
    [phone, name, pinHash, wantedRole]
  );

  res.status(201).json({ token: auth.signToken(user), user: auth.publicUser(user) });
}));

app.post('/api/auth/login', loginLimiter, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const phone = auth.normalizePhone(body.phone);
  const pin = String(body.pin || '').trim();

  if (!auth.isValidPhone(phone) || !pin) return fail(res, 400, 'اكتب رقم الهاتف والرمز السري');

  const user = await db.get('SELECT * FROM users WHERE phone = $1', [phone]);
  const ok = user ? await auth.verifyPin(pin, user.pin_hash) : false;
  if (!ok) return fail(res, 401, 'الرقم أو الرمز السري غير صحيح');

  res.json({ token: auth.signToken(user), user: auth.publicUser(user) });
}));

app.get('/api/auth/me', auth.requireAuth, (req, res) => {
  res.json({ user: auth.publicUser(req.user) });
});

/* ─────────────────────────── الإحصاءات ─────────────────────────── */

/** بصمة الزائر: هاش لـ IP + متصفح، بدون تخزين أي منهما. */
function visitorKey(req) {
  const ip = String(req.ip || req.get('x-forwarded-for') || '').split(',')[0].trim();
  const ua = String(req.get('user-agent') || '');
  return crypto.createHash('sha256').update(`${ip}|${ua}`).digest('hex').slice(0, 32);
}

/** يسجّل مشاهدة واحدة لكل زائر في اليوم؛ التكرار يتجاهله القيد الفريد. */
async function recordView(table, column, id, req) {
  try {
    await db.query(
      `INSERT INTO ${table} (${column}, day, visitor) VALUES ($1, CURRENT_DATE, $2)
       ON CONFLICT DO NOTHING`,
      [id, visitorKey(req)]
    );
  } catch (err) {
    // الإحصاء ما يوقف فتح الصفحة.
    console.warn('[إحصاء] فشل تسجيل المشاهدة:', err.message);
  }
}

/** سلسلة 30 يوماً مليانة أصفاراً حتى ترسم الواجهة الأعمدة بلا فجوات. */
function daySeries(rows, days = 30) {
  const map = new Map(rows.map((r) => [r.date, Number(r.count || 0)]));
  const out = [];
  const today = new Date();
  for (let i = days - 1; i >= 0; i -= 1) {
    const d = new Date(today.getTime());
    d.setUTCDate(d.getUTCDate() - i);
    const day = d.toISOString().slice(0, 10);
    out.push({ date: day, count: map.get(day) || 0 });
  }
  return out;
}

/* ─────────────────────────── الصالات ─────────────────────────── */

const HALL_COLUMNS = `h.*, u.name AS owner_name,
  (SELECT COUNT(*) FROM ratings r WHERE r.hall_id = h.id) AS reviews_count`;

app.get('/api/halls', asyncRoute(async (req, res) => {
  const q = req.query || {};
  const where = [];
  const params = [];
  const add = (sql, value) => { params.push(value); where.push(sql.replace('?', `$${params.length}`)); };

  if (String(q.mine) === '1') {
    if (!req.user) return fail(res, 401, 'سجّل دخولك أول عشان تكمل');
    add('h.owner_id = ?', req.user.id);
    if (q.status && ['draft', 'published'].includes(String(q.status))) add('h.status = ?', String(q.status));
  } else {
    where.push("h.status = 'published' AND h.visible = true");
  }

  if (q.city) add('h.city = ?', String(q.city));
  if (q.area) add('h.area = ?', String(q.area));
  if (q.q) {
    const like = `%${String(q.q).trim()}%`;
    params.push(like, like);
    where.push(`(h.name ILIKE $${params.length - 1} OR h.area ILIKE $${params.length})`);
  }
  if (q.capacity) add('h.capacity >= ?', toInt(q.capacity, 0));
  if (q.price) add('h.price_from <= ?', toInt(q.price, 0));
  if (q.minPrice) add('h.price_from >= ?', toInt(q.minPrice, 0));
  if (q.maxPrice) add('h.price_from <= ?', toInt(q.maxPrice, 0));

  if (q.package_id) {
    add('EXISTS (SELECT 1 FROM packages p WHERE p.hall_id = h.id AND p.id = ? AND p.active = true)', toInt(q.package_id, 0));
  } else if (String(q.package) === '1' || String(q.has_package) === '1') {
    where.push('EXISTS (SELECT 1 FROM packages p WHERE p.hall_id = h.id AND p.active)');
  }

  const date = q.date ? isoDate(q.date) : null;
  if (date) {
    params.push(date);
    const p = `$${params.length}`;
    const freeSlot = (s) => `(
      NOT EXISTS (SELECT 1 FROM bookings b2 WHERE b2.hall_id = h.id AND b2.date = ${p}
                   AND b2.status IN ('requested','confirmed') AND b2.slot IN ('${s}','full'))
      AND NOT EXISTS (SELECT 1 FROM hall_dates d WHERE d.hall_id = h.id AND d.date = ${p}
                   AND d.state IN ('booked','hold') AND d.slot IN ('${s}','full'))
    )`;
    const wanted = q.slot ? slotOf(q.slot, 'full') : 'any';
    if (wanted === 'morning' || wanted === 'evening') where.push(freeSlot(wanted));
    else where.push(`(${freeSlot('morning')} OR ${freeSlot('evening')})`);
  }

  const rows = await db.all(
    `SELECT ${HALL_COLUMNS} FROM halls h LEFT JOIN users u ON u.id = h.owner_id
      WHERE ${where.join(' AND ')} ORDER BY h.id ASC`,
    params
  );
  res.json({ halls: rows.map(hallJson), count: rows.length });
}));

app.get('/api/halls/:id', asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return fail(res, 400, 'رقم الصالة غير صحيح');

  const row = await db.get(
    `SELECT ${HALL_COLUMNS} FROM halls h LEFT JOIN users u ON u.id = h.owner_id WHERE h.id = $1`,
    [id]
  );
  if (!row) return fail(res, 404, 'الصالة غير موجودة');
  const isOwner = req.user && row.owner_id === req.user.id;
  const isAdmin = req.user && req.user.role === 'admin';
  if (row.status !== 'published' && !isOwner && !isAdmin) return fail(res, 404, 'الصالة غير موجودة');

  // المشاهدات: العميل العادي فقط، مرة واحدة لكل (صالة، يوم، زائر).
  if (!isOwner && !isAdmin) await recordView('hall_views', 'hall_id', id, req);

  const ratings = await db.all(
    `SELECT r.id, r.stars, r.comment, r.created_at, u.name AS user_name
       FROM ratings r JOIN users u ON u.id = r.user_id
      WHERE r.hall_id = $1 ORDER BY r.created_at DESC`,
    [id]
  );
  res.json({ hall: hallJson(row), ratings, reviews_count: ratings.length });
}));

function hallPayload(body, { partial = false } = {}) {
  const out = {};
  const set = (key, value) => { if (value !== undefined) out[key] = value; };

  set('name', body.name === undefined ? undefined : String(body.name).trim());
  set('city', body.city === undefined ? undefined : String(body.city).trim() || 'صنعاء');
  set('area', body.area === undefined ? undefined : String(body.area).trim());
  set('capacity', body.capacity === undefined ? undefined : toInt(body.capacity, 150));
  set('price_from', body.price_from === undefined ? undefined : toInt(body.price_from, 100000));
  if (body.cover_url !== undefined) out.cover_url = String(body.cover_url || '').trim() || null;
  if (body.description !== undefined) out.description = String(body.description || '').trim();
  if (body.gallery !== undefined) {
    const arr = Array.isArray(body.gallery) ? body.gallery : parseJson(body.gallery, []);
    out.gallery_json = JSON.stringify(arr.filter((x) => typeof x === 'string' && x).slice(0, 12));
  }
  if (body.services !== undefined || body.features !== undefined) {
    const src = body.services !== undefined ? body.services : body.features;
    const arr = Array.isArray(src) ? src : parseJson(src, []);
    out.services_json = JSON.stringify(arr.map((x) => String(x).trim()).filter(Boolean).slice(0, 24));
  }
  if (body.status !== undefined) {
    const status = String(body.status);
    if (!['draft', 'published'].includes(status)) return { error: 'حالة الصالة لازم تكون draft أو published' };
    out.status = status;
  }
  if (body.tag !== undefined) out.tag = String(body.tag || '').trim().slice(0, 40) || null;
  if (body.type !== undefined) out.type = String(body.type || 'أعراس').trim().slice(0, 40);
  if (body.phone !== undefined) out.phone = String(body.phone || '').replace(/[^\d+]/g, '') || null;
  if (body.video_url !== undefined) out.video_url = String(body.video_url || '').trim() || null;
  if (body.deposit_amount !== undefined) {
    const dep = toInt(body.deposit_amount, 0);
    if (dep < 0 || dep > 50000000) return { error: 'مبلغ العربون غير منطقي' };
    out.deposit_amount = dep;
  }
  if (body.visible !== undefined) out.visible = Boolean(body.visible);

  if (!partial) {
    if (!out.name || out.name.length < 2) return { error: 'اسم الصالة مطلوب' };
    if (!out.area) return { error: 'منطقة الصالة مطلوبة' };
    out.city = out.city || 'صنعاء';
    out.capacity = out.capacity || 150;
    out.price_from = out.price_from || 100000;
  }
  return { value: out };
}

app.post('/api/halls', auth.requireAuth, auth.requireRole('owner', 'admin'), asyncRoute(async (req, res) => {
  const body = req.body || {};
  const parsed = hallPayload(body);
  if (parsed.error) return fail(res, 400, parsed.error);
  const v = parsed.value;
  const ownerId = req.user.role === 'admin' ? toInt(body.owner_id, req.user.id) : req.user.id;

  const row = await db.get(
    `INSERT INTO halls (owner_id, name, city, area, capacity, price_from, cover_url, gallery_json,
                        description, services_json, status, tag, type, phone, video_url, visible, deposit_amount)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
     RETURNING *`,
    [
      ownerId, v.name, v.city, v.area, v.capacity, v.price_from, v.cover_url || null,
      v.gallery_json || '[]', v.description || null, v.services_json || '[]',
      v.status || 'draft', v.tag || null, v.type || 'أعراس', v.phone || null,
      v.video_url || null, v.visible === undefined ? true : v.visible,
      v.deposit_amount || 0,
    ]
  );
  res.status(201).json({ hall: hallJson(row) });
}));

app.patch('/api/halls/:id', auth.requireAuth, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  const hall = await db.get('SELECT * FROM halls WHERE id = $1', [id]);
  if (!hall) return fail(res, 404, 'الصالة غير موجودة');
  if (hall.owner_id !== req.user.id && req.user.role !== 'admin') {
    return fail(res, 403, 'ما عندك صلاحية تعديل هذه الصالة');
  }

  const parsed = hallPayload(req.body || {}, { partial: true });
  if (parsed.error) return fail(res, 400, parsed.error);
  const v = parsed.value;
  const keys = Object.keys(v);
  if (!keys.length) return fail(res, 400, 'ما فيه أي حقل للتحديث');

  const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
  const row = await db.get(
    `UPDATE halls SET ${sets}, updated_at = now() WHERE id = $1 RETURNING *`,
    [id, ...keys.map((k) => v[k])]
  );
  res.json({ hall: hallJson(row) });
}));

app.get('/api/halls/:id/dates', asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return fail(res, 400, 'رقم الصالة غير صحيح');

  const today = new Date();
  const defaultFrom = today.toISOString().slice(0, 10);
  const threeMonths = new Date(today.getTime());
  threeMonths.setUTCMonth(threeMonths.getUTCMonth() + 3);
  const defaultTo = threeMonths.toISOString().slice(0, 10);

  const q = req.query || {};
  const from = isoDate(q.from) || defaultFrom;
  const to = isoDate(q.to) || defaultTo;
  if (to < from) return fail(res, 400, 'تاريخ النهاية لازم يكون بعد البداية');
  const spanDays = (new Date(to + 'T00:00:00Z') - new Date(from + 'T00:00:00Z')) / 86400000;
  if (spanDays > 400) return fail(res, 400, 'المدة طويلة، أقصى شيء سنة وشوي');

  const explicit = await db.all(
    `SELECT to_char(date, 'YYYY-MM-DD') AS date, slot, state FROM hall_dates
      WHERE hall_id = $1 AND date BETWEEN $2::date AND $3::date ORDER BY date`,
    [id, from, to]
  );
  const active = await db.all(
    `SELECT to_char(date, 'YYYY-MM-DD') AS date, slot, status FROM bookings
      WHERE hall_id = $1 AND status IN ('requested','confirmed')
        AND date BETWEEN $2::date AND $3::date`,
    [id, from, to]
  );

  // خريطة لكل يوم: حالة الصباح وحالة المساء. الحجز «يوم كامل» يحجب الفترتين.
  const RANK = { available: 0, hold: 1, booked: 2 };
  const map = new Map();
  const put = (date, slot, state) => {
    const cur = map.get(date) || { morning: 'available', evening: 'available' };
    for (const s of slotsOf(slot || 'full')) {
      if (RANK[state] >= RANK[cur[s]]) cur[s] = state;
    }
    map.set(date, cur);
  };
  for (const row of active) put(row.date, row.slot, row.status === 'confirmed' ? 'booked' : 'hold');
  for (const row of explicit) {
    if (row.state === 'available') continue; // الافتراضي متاح أصلاً
    put(row.date, row.slot, row.state === 'booked' ? 'booked' : 'hold');
  }

  const days = [];
  const free = [];
  const busy = [];
  for (let cursor = new Date(from + 'T00:00:00Z'); cursor <= new Date(to + 'T00:00:00Z'); cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    const day = cursor.toISOString().slice(0, 10);
    const cur = map.get(day) || { morning: 'available', evening: 'available' };
    const freeSlots = ['morning', 'evening'].filter((s) => cur[s] === 'available');
    const state = freeSlots.length === 0 ? 'booked' : freeSlots.length === 1 ? 'partial' : 'available';
    days.push({ date: day, morning: cur.morning, evening: cur.evening, state, free_slots: freeSlots });
    if (freeSlots.length) free.push(day); else busy.push(day);
  }

  // توافق مع الإصدار السابق: dates = الأيام غير الحرة، free = الأيام اللي فيها فترة متاحة.
  const dates = busy.map((d) => {
    const info = days.find((x) => x.date === d);
    return { date: d, state: info.state === 'booked' ? 'booked' : 'hold', morning: info.morning, evening: info.evening };
  });

  res.json({
    hall_id: id, from, to, slots: ['morning', 'evening'], slot_labels: SLOT_LABEL,
    days, dates, free, free_count: free.length,
  });
}));

/** امتداد للواجهة: صاحب الصالة يحظر/يفتح مواعيد دفعة واحدة. */
app.post('/api/halls/:id/dates', auth.requireAuth, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  const hall = await db.get('SELECT id, owner_id FROM halls WHERE id = $1', [id]);
  if (!hall) return fail(res, 404, 'الصالة غير موجودة');
  if (hall.owner_id !== req.user.id && req.user.role !== 'admin') {
    return fail(res, 403, 'ما عندك صلاحية تعديل مواعيد هذه الصالة');
  }

  const body = req.body || {};
  const raw = Array.isArray(body.dates) ? body.dates : [body.date];
  const dates = raw.map(isoDate).filter(Boolean);
  const state = String(body.state || 'booked');
  const slot = slotOf(body.slot, 'full');
  if (!dates.length) return fail(res, 400, 'اختر التاريخ أول');
  if (!['available', 'booked', 'hold'].includes(state)) return fail(res, 400, 'حالة الموعد غير صحيحة');

  const stateAr = state === 'available' ? 'متاح' : state === 'hold' ? 'قيد المراجعة' : 'محجوز';

  await db.tx(async (client) => {
    for (const date of dates) {
      // حجز قائم يمنع تغيير الحالة يدوياً — تحرير الموعد يكون من الحجز نفسه.
      const taken = await client.query(
        `SELECT slot FROM bookings WHERE hall_id = $1 AND date = $2 AND status IN ('requested','confirmed')`,
        [id, date]
      );
      for (const row of taken.rows) {
        const busy = slotsOf(row.slot || 'full');
        const wanted = slotsOf(slot);
        if (slot === 'full' ? busy.length : wanted.some((s) => busy.includes(s))) {
          const err = new Error(`يوم ${date} فيه حجز فعّال (${SLOT_LABEL[row.slot || 'full']}) — افتح الموعد من الحجز نفسه`);
          err.status = 409;
          throw err;
        }
      }

      if (state === 'available') {
        if (slot === 'full') {
          await client.query(`DELETE FROM hall_dates WHERE hall_id = $1 AND date = $2 AND state <> 'booked'`, [id, date]);
        } else {
          await client.query(`DELETE FROM hall_dates WHERE hall_id = $1 AND date = $2 AND slot = $3 AND state <> 'booked'`, [id, date, slot]);
        }
      } else if (slot === 'full') {
        // حجب اليوم كله يلغي أي تفصيل سابق لفترة واحدة.
        await client.query(`DELETE FROM hall_dates WHERE hall_id = $1 AND date = $2 AND slot <> 'full'`, [id, date]);
        await client.query(
          `INSERT INTO hall_dates (hall_id, date, slot, state) VALUES ($1,$2,'full',$3)
           ON CONFLICT (hall_id, date, slot) DO UPDATE SET state = EXCLUDED.state`,
          [id, date, state]
        );
      } else {
        // حجب فترة واحدة يفكّي حجب اليوم الكامل (المالك يضيّق الحجب لفترة).
        const full = await client.query(`SELECT state FROM hall_dates WHERE hall_id = $1 AND date = $2 AND slot = 'full'`, [id, date]);
        if (full.rows.length) {
          await client.query(`DELETE FROM hall_dates WHERE hall_id = $1 AND date = $2 AND slot = 'full'`, [id, date]);
        }
        await client.query(
          `INSERT INTO hall_dates (hall_id, date, slot, state) VALUES ($1,$2,$3,$4)
           ON CONFLICT (hall_id, date, slot) DO UPDATE SET state = EXCLUDED.state`,
          [id, date, slot, state]
        );
      }
    }
  });

  res.json({ ok: true, hall_id: id, count: dates.length, state, state_label: stateAr, slot, slot_label: SLOT_LABEL[slot] });
}));

/* ─────────────────────────── إحصاءات لوحة المالك ─────────────────────────── */

/**
 * GET /api/owner/metrics[?hall_id=N]
 * صاحب الصالة فقط: مشاهدات آخر 30 يوم (مرة لكل زائر يومياً)، عدد الطلبات،
 * نسبة التأكيد، متوسط السعر، وحالة العربونات — إجمالي أو لصالة واحدة.
 */
app.get('/api/owner/metrics', auth.requireAuth, auth.requireRole('owner', 'admin'), asyncRoute(async (req, res) => {
  const isAdmin = req.user.role === 'admin';
  const hallId = toInt(req.query.hall_id, 0);

  const halls = isAdmin
    ? await db.all('SELECT id, name FROM halls ORDER BY id')
    : await db.all('SELECT id, name FROM halls WHERE owner_id = $1 ORDER BY id', [req.user.id]);
  if (!halls.length) {
    return res.json({
      halls: [], total: emptyMetrics(), range: { days: 30 },
      generated_at: new Date().toISOString(),
    });
  }

  const target = hallId ? halls.filter((h) => Number(h.id) === Number(hallId)) : halls;
  if (!target.length) return fail(res, 404, 'الصالة غير موجودة أو ما تملكها');
  const ids = target.map((h) => Number(h.id));

  const viewRows = await db.all(
    `SELECT to_char(day, 'YYYY-MM-DD') AS date, COUNT(*)::int AS count
       FROM hall_views WHERE hall_id = ANY($1::int[]) AND day >= CURRENT_DATE - 29
      GROUP BY day`,
    [ids]
  );
  const requestRows = await db.all(
    `SELECT to_char(created_at::date, 'YYYY-MM-DD') AS date, COUNT(*)::int AS count
       FROM bookings WHERE hall_id = ANY($1::int[]) AND created_at >= now() - interval '30 days'
      GROUP BY created_at::date`,
    [ids]
  );
  const totals = await db.get(
    `SELECT COUNT(*)::int AS total,
            COUNT(*) FILTER (WHERE status = 'confirmed')::int AS confirmed,
            COUNT(*) FILTER (WHERE status = 'requested')::int AS pending,
            COUNT(*) FILTER (WHERE status IN ('cancelled','rejected'))::int AS closed,
            COALESCE(ROUND(AVG(price) FILTER (WHERE status IN ('requested','confirmed')))::int, 0) AS avg_price,
            COALESCE(SUM(price) FILTER (WHERE status = 'confirmed'), 0)::int AS confirmed_value,
            COALESCE(SUM(deposit_amount) FILTER (WHERE deposit_state = 'paid'), 0)::int AS deposits_paid,
            COUNT(*) FILTER (WHERE deposit_state = 'due')::int AS deposits_due,
            COUNT(*) FILTER (WHERE deposit_state = 'sent')::int AS deposits_sent
       FROM bookings WHERE hall_id = ANY($1::int[]) AND created_at >= now() - interval '30 days'`,
    [ids]
  );
  const perHall = await db.all(
    `SELECT hall_id,
            COUNT(*)::int AS requests,
            COUNT(*) FILTER (WHERE status = 'confirmed')::int AS confirmed,
            COALESCE(ROUND(AVG(price) FILTER (WHERE status IN ('requested','confirmed')))::int, 0) AS avg_price
       FROM bookings WHERE hall_id = ANY($1::int[]) AND created_at >= now() - interval '30 days'
      GROUP BY hall_id`,
    [ids]
  );
  const viewsPerHall = await db.all(
    `SELECT hall_id, COUNT(*)::int AS views FROM hall_views
      WHERE hall_id = ANY($1::int[]) AND day >= CURRENT_DATE - 29 GROUP BY hall_id`,
    [ids]
  );
  const viewsMap = new Map(viewsPerHall.map((r) => [Number(r.hall_id), Number(r.views)]));
  const perHallMap = new Map(perHall.map((r) => [Number(r.hall_id), r]));

  const viewsByDay = daySeries(viewRows);
  const requestsByDay = daySeries(requestRows);
  const viewTotal = viewsByDay.reduce((s, d) => s + d.count, 0);
  const requestTotal = requestsByDay.reduce((s, d) => s + d.count, 0);

  res.json({
    hall_id: hallId || null,
    range: { days: 30, from: viewsByDay[0].date, to: viewsByDay[viewsByDay.length - 1].date },
    views: { total: viewTotal, by_day: viewsByDay },
    requests: { total: requestTotal, by_day: requestsByDay },
    confirmed: Number(totals.confirmed || 0),
    pending: Number(totals.pending || 0),
    closed: Number(totals.closed || 0),
    confirmed_ratio: requestTotal ? Math.round((Number(totals.confirmed || 0) / requestTotal) * 1000) / 1000 : 0,
    avg_price: Number(totals.avg_price || 0),
    confirmed_value: Number(totals.confirmed_value || 0),
    deposits: {
      due: Number(totals.deposits_due || 0),
      sent: Number(totals.deposits_sent || 0),
      paid_amount: Number(totals.deposits_paid || 0),
    },
    halls: halls.map((h) => {
      const row = perHallMap.get(Number(h.id)) || { requests: 0, confirmed: 0, avg_price: 0 };
      const requests = Number(row.requests || 0);
      return {
        hall_id: h.id,
        name: h.name,
        views: viewsMap.get(Number(h.id)) || 0,
        requests,
        confirmed: Number(row.confirmed || 0),
        confirmed_ratio: requests ? Math.round((Number(row.confirmed || 0) / requests) * 1000) / 1000 : 0,
        avg_price: Number(row.avg_price || 0),
      };
    }),
    generated_at: new Date().toISOString(),
  });
}));

function emptyMetrics() {
  return {
    views: { total: 0, by_day: [] }, requests: { total: 0, by_day: [] },
    confirmed: 0, pending: 0, closed: 0, confirmed_ratio: 0, avg_price: 0,
    confirmed_value: 0, deposits: { due: 0, sent: 0, paid_amount: 0 },
  };
}

/* ─────────────────────────── الحجوزات ─────────────────────────── */

const BUSY = 'هذا الموعد محجوز أو عليه طلب قيد المراجعة، اختر يوماً آخر';

/** إنشاء حجز واحد داخل معاملة قائمة. يرجع {row} أو {conflict}. */
async function placeBooking(client, opts) {
  const { userId, hall, date, guests, note, pack, eventType, packageId, groupId, pkg } = opts;
  const slot = slotOf(opts.slot, 'full');
  const wanted = slotsOf(slot);

  // قفل لكل (صالة، يوم) عشان طلبان في اللحظة نفسها ما يتجاوزوا فحص الفترات.
  await client.query(`SELECT pg_advisory_xact_lock(hashtext($1)::bigint)`, [`hall:${hall.id}:${date}`]);

  const blocked = await client.query(
    `SELECT slot FROM hall_dates WHERE hall_id = $1 AND date = $2 AND state IN ('booked','hold')`,
    [hall.id, date]
  );
  const blockedSlots = new Set();
  for (const row of blocked.rows) for (const s of slotsOf(row.slot || 'full')) blockedSlots.add(s);

  const active = await client.query(
    `SELECT slot FROM bookings WHERE hall_id = $1 AND date = $2 AND status IN ('requested','confirmed')`,
    [hall.id, date]
  );
  const busySlots = new Set();
  for (const row of active.rows) for (const s of slotsOf(row.slot || 'full')) busySlots.add(s);

  const isBusy = (s) => busySlots.has(s) || blockedSlots.has(s);
  if (slot === 'full' ? (isBusy('morning') || isBusy('evening')) : isBusy(slot)) {
    const message = slot === 'full'
      ? BUSY_FULL
      : `الفترة ${SLOT_LABEL[slot]} من هذا اليوم محجوزة أو عليها طلب. جرّب الفترة الثانية أو يوم ثاني`;
    return { conflict: message };
  }

  const deposit = pkg && pkg.deposit_amount !== null && pkg.deposit_amount !== undefined
    ? Number(pkg.deposit_amount)
    : Number(hall.deposit_amount || 0);
  const price = pkg ? Number(pkg.total_price) : toInt(opts.price, hall.price_from);

  let inserted;
  try {
    inserted = await client.query(
      `INSERT INTO bookings (hall_id, customer_id, date, slot, guests, note, status, pack, event_type, price,
                             payment_status, notice, deposit_state, deposit_amount, package_id, request_group_id)
       VALUES ($1,$2,$3,$4,$5,$6,'requested',$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING id`,
      [
        hall.id, userId, date, slot, guests, String(note || '').trim() || null,
        String(pack || 'الأساسية').trim().slice(0, 40),
        String(eventType || 'حفل زفاف').trim().slice(0, 40),
        price,
        deposit > 0 ? DEPOSIT.due.payment : 'بدون عربون',
        noticeFor('requested', hall.name, deposit),
        deposit > 0 ? 'due' : 'none',
        deposit,
        packageId || null,
        groupId || null,
      ]
    );
  } catch (err) {
    if (err && err.code === '23505') return { conflict: BUSY_SLOT };
    throw err;
  }

  await client.query(
    `INSERT INTO hall_dates (hall_id, date, slot, state) VALUES ($1,$2,$3,'hold')
     ON CONFLICT (hall_id, date, slot) DO UPDATE SET state = 'hold' WHERE hall_dates.state <> 'booked'`,
    [hall.id, date, slot]
  );

  const row = await client.query(`${BOOKING_SELECT} WHERE b.id = $1`, [inserted.rows[0].id]);
  return { row: row.rows[0] };
}

async function resolvePackage(packageId, hallId) {
  if (!packageId) return { pkg: null };
  const pkg = await db.get(
    'SELECT id, hall_id, total_price, deposit_amount FROM packages WHERE id = $1 AND active = true',
    [packageId]
  );
  if (!pkg) return { error: 'الباقة غير موجودة أو موقوفة', status: 404 };
  if (Number(pkg.hall_id) !== Number(hallId)) return { error: 'هذه الباقة ما تخص الصالة المطلوبة', status: 409 };
  return { pkg };
}

function parseBookingBody(body) {
  return {
    hallId: toInt(body.hall_id !== undefined ? body.hall_id : body.hallId),
    date: isoDate(body.date),
    slot: slotOf(body.slot, 'full'),
    guests: toInt(body.guests, null),
    note: body.note,
    pack: body.pack,
    eventType: body.event_type || body.type,
    price: body.price,
    packageId: toInt(body.package_id !== undefined ? body.package_id : body.packageId, 0) || null,
    groupId: String(body.request_group_id || body.group_id || '').trim().slice(0, 40) || null,
  };
}

app.post('/api/bookings', auth.requireAuth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const p = parseBookingBody(body);
  if (!p.hallId) return fail(res, 400, 'حدد الصالة المطلوبة');
  if (!p.date) return fail(res, 400, 'اختر تاريخ المناسبة بصيغة سنة-شهر-يوم');

  const hall = await db.get('SELECT id, name, status, price_from, phone, deposit_amount FROM halls WHERE id = $1', [p.hallId]);
  if (!hall) return fail(res, 404, 'الصالة غير موجودة');
  if (hall.status !== 'published') return fail(res, 409, 'هذه الصالة غير منشورة للحجز حالياً');
  if (p.guests !== null && (p.guests < 1 || p.guests > 5000)) return fail(res, 400, 'عدد الحضور غير منطقي');

  const resolved = await resolvePackage(p.packageId, hall.id);
  if (resolved.error) return fail(res, resolved.status, resolved.error);

  const outcome = await db.tx((client) => placeBooking(client, {
    userId: req.user.id, hall, date: p.date, slot: p.slot, guests: p.guests, note: p.note, pack: p.pack,
    eventType: p.eventType, price: p.price, packageId: p.packageId, groupId: p.groupId, pkg: resolved.pkg,
  }));

  if (outcome.conflict) return fail(res, 409, outcome.conflict);
  res.status(201).json({ booking: bookingJson(outcome.row) });
}));

/** طلب واحد على عدة صالات (حتى 3) في نفس التاريخ: أول تأكيد يفوز. */
app.post('/api/bookings/multi', auth.requireAuth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const raw = Array.isArray(body.hall_ids) ? body.hall_ids : (Array.isArray(body.halls) ? body.halls : []);
  const hallIds = [...new Set(raw.map((x) => toInt(x)).filter(Boolean))];
  const p = parseBookingBody(body);
  const date = p.date;
  const guests = p.guests;

  if (!hallIds.length) return fail(res, 400, 'اختر الصالات المطلوبة');
  if (hallIds.length > 3) return fail(res, 400, 'أقصى شيء ثلاث صالات في الطلب الواحد');
  if (!date) return fail(res, 400, 'اختر تاريخ المناسبة');
  if (guests !== null && (guests < 1 || guests > 5000)) return fail(res, 400, 'عدد الحضور غير منطقي');

  const groupId = p.groupId || ('grp_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6));
  const created = [];
  const skipped = [];

  for (const hallId of hallIds) {
    const hall = await db.get('SELECT id, name, status, price_from, phone, deposit_amount FROM halls WHERE id = $1', [hallId]);
    if (!hall) { skipped.push({ hall_id: hallId, reason: 'الصالة غير موجودة' }); continue; }
    if (hall.status !== 'published') {
      skipped.push({ hall_id: hallId, hall_name: hall.name, reason: 'هذه الصالة غير متاحة للحجز حالياً' });
      continue;
    }

    let pkg = null;
    if (p.packageId) {
      const resolved = await resolvePackage(p.packageId, hall.id);
      if (resolved.error) {
        skipped.push({ hall_id: hallId, hall_name: hall.name, reason: resolved.error });
        continue;
      }
      pkg = resolved.pkg;
    }

    const outcome = await db.tx((client) => placeBooking(client, {
      userId: req.user.id, hall, date, slot: p.slot, guests, note: p.note, pack: p.pack,
      eventType: p.eventType, price: p.price, packageId: p.packageId, groupId, pkg,
    }));

    if (outcome.conflict) {
      skipped.push({ hall_id: hallId, hall_name: hall.name, reason: outcome.conflict });
    } else {
      created.push(bookingJson(outcome.row));
    }
  }

  if (!created.length) {
    return fail(res, 409, 'التاريخ محجوز في الصالات المختارة كلها، جرّب تاريخ ثاني أو صالة ثانية');
  }

  res.status(201).json({ group_id: groupId, date, created, skipped, count: created.length });
}));

app.get('/api/bookings/mine', auth.requireAuth, asyncRoute(async (req, res) => {
  const as = String((req.query && req.query.as) || 'customer');

  if (as === 'owner') {
    const rows = await db.all(
      `${BOOKING_SELECT} WHERE h.owner_id = $1 ORDER BY b.created_at DESC, b.id DESC`,
      [req.user.id]
    );
    return res.json({ bookings: rows.map(bookingJson), scope: 'owner', count: rows.length });
  }

  const rows = await db.all(
    `${BOOKING_SELECT} WHERE b.customer_id = $1 ORDER BY b.created_at DESC, b.id DESC`,
    [req.user.id]
  );
  res.json({ bookings: rows.map(bookingJson), scope: 'customer', count: rows.length });
}));

app.patch('/api/bookings/:id', auth.requireAuth, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  const wanted = String((req.body || {}).status || '').trim();
  if (!['confirmed', 'rejected', 'cancelled', 'requested'].includes(wanted)) {
    return fail(res, 400, 'حالة الحجز غير معروفة');
  }

  const booking = await db.get(
    `SELECT b.*, h.owner_id, h.name AS hall_name FROM bookings b JOIN halls h ON h.id = b.hall_id WHERE b.id = $1`,
    [id]
  );
  if (!booking) return fail(res, 404, 'الحجز غير موجود');

  const isCustomer = booking.customer_id === req.user.id;
  const isOwner = booking.owner_id === req.user.id;
  const isAdmin = req.user.role === 'admin';

  if (wanted === 'cancelled') {
    if (!isCustomer && !isAdmin) return fail(res, 403, 'الإلغاء من حق صاحب الحجز فقط');
    if (!['requested', 'confirmed'].includes(booking.status)) {
      return fail(res, 409, 'هذا الحجز ما يمكن إلغاؤه في حالته الحالية');
    }
  } else {
    if (!isOwner && !isAdmin) return fail(res, 403, 'تأكيد الحجز أو رفضه من حق صاحب الصالة فقط');
    if (!['requested', 'confirmed'].includes(booking.status)) {
      return fail(res, 409, 'هذا الحجز مغلق، ما يمكن تغيير حالته');
    }
    if (booking.status === 'confirmed' && wanted === 'confirmed') return fail(res, 409, 'هذا الحجز مؤكد من قبل');
    if (wanted === 'confirmed' && Number(booking.deposit_amount || 0) > 0 && booking.deposit_state !== 'paid') {
      return fail(res, 409, 'ما نقدر نأكد الحجز قبل استلام العربون. سجّل «استلمت العربون» أول ثم أكّد.');
    }
  }

  const updated = await db.tx(async (client) => {
    const row = await client.query(
      `UPDATE bookings SET status = $2, notice = $3, payment_status = $4, updated_at = now()
        WHERE id = $1 RETURNING id`,
      [
        id,
        wanted,
        noticeFor(wanted, booking.hall_name, booking.deposit_amount),
        wanted === 'confirmed'
          ? (booking.deposit_state === 'paid' ? DEPOSIT.paid.payment : DEPOSIT.due.payment)
          : booking.payment_status,
      ]
    );

    if (wanted === 'confirmed') {
      await client.query(
        `INSERT INTO hall_dates (hall_id, date, slot, state) VALUES ($1,$2,$3,'booked')
         ON CONFLICT (hall_id, date, slot) DO UPDATE SET state = 'booked'`,
        [booking.hall_id, booking.date, booking.slot || 'full']
      );

      // طلب متعدد الصالات: أول تأكيد يفوز ويلغي طلبات المجموعة الباقية.
      if (booking.request_group_id) {
        const siblings = await client.query(
          `UPDATE bookings
              SET status = 'cancelled',
                  notice = 'تم حجز هذا التاريخ في صالة أخرى من نفس طلبك، فانلغى الطلب هنا.',
                  updated_at = now()
            WHERE request_group_id = $1 AND id <> $2 AND status = 'requested'
            RETURNING id, hall_id, slot, to_char(date, 'YYYY-MM-DD') AS date`,
          [booking.request_group_id, booking.id]
        );
        for (const s of siblings.rows) {
          await client.query(
            `DELETE FROM hall_dates WHERE hall_id = $1 AND date = $2::date AND slot = $3 AND state = 'hold'`,
            [s.hall_id, s.date, s.slot || 'full']
          );
        }
      }
    } else if (wanted === 'rejected' || wanted === 'cancelled') {
      await client.query(
        `DELETE FROM hall_dates WHERE hall_id = $1 AND date = $2 AND slot = $3 AND state = 'hold'`,
        [booking.hall_id, booking.date, booking.slot || 'full']
      );
    }

    const full = await client.query(`${BOOKING_SELECT} WHERE b.id = $1`, [row.rows[0].id]);
    return full.rows[0];
  });

  res.json({ booking: bookingJson(updated) });
}));

/* ─────────────────────────── العربون اليدوي ─────────────────────────── */

/**
 * POST /api/bookings/:id/deposit
 * body: { action: 'sent'|'paid'|'refunded', ref?: string }
 * العميل يرسل «sent» (بعد تحويل يدوي على جيب أو ONE Cash) — المالك أو المدير
 * يسجّل «paid» أو «refunded». لا بوابة دفع: كل شيء تسجيل يدوي.
 */
app.post('/api/bookings/:id/deposit', auth.requireAuth, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  const body = req.body || {};
  const action = String(body.action || '').trim();
  const ref = String(body.ref || body.deposit_ref || '').trim().slice(0, 60) || null;

  if (!id) return fail(res, 400, 'رقم الحجز غير صحيح');
  if (!['sent', 'paid', 'refunded'].includes(action)) {
    return fail(res, 400, 'اختر العملية: sent أو paid أو refunded');
  }

  const booking = await db.get(
    `SELECT b.*, h.owner_id, h.name AS hall_name FROM bookings b JOIN halls h ON h.id = b.hall_id WHERE b.id = $1`,
    [id]
  );
  if (!booking) return fail(res, 404, 'الحجز غير موجود');

  const isCustomer = booking.customer_id === req.user.id;
  const isOwner = booking.owner_id === req.user.id;
  const isAdmin = req.user.role === 'admin';
  const state = booking.deposit_state || 'none';

  if (action === 'sent' && !isCustomer && !isAdmin) {
    return fail(res, 403, 'إشعار التحويل يرسله صاحب الحجز');
  }
  if (action !== 'sent' && !isOwner && !isAdmin) {
    return fail(res, 403, 'تسجيل استلام العربون أو رجيه من حق صاحب الصالة فقط');
  }
  if (Number(booking.deposit_amount || 0) <= 0) {
    return fail(res, 409, 'هذه الصالة ما تطلب عربون، وما فيه مبلغ لتسجيله');
  }
  if (!['requested', 'confirmed'].includes(booking.status)) {
    return fail(res, 409, 'هذا الحجز مغلق، ما يمكن تسجيل عربون عليه');
  }

  const allowed = {
    sent: ['due'],
    paid: ['due', 'sent'],
    refunded: ['sent', 'paid'],
  };
  if (!allowed[action].includes(state)) {
    const message = state === 'paid'
      ? 'العربون مستلم من قبل'
      : state === 'refunded'
        ? 'العربون رجع للعميل من قبل'
        : 'ما يمكن تنفيذ هذه العملية في حالة العربون الحالية';
    return fail(res, 409, message);
  }

  const rows = await db.tx(async (client) => {
    const current = await client.query(
      `UPDATE bookings SET deposit_state = $2, deposit_ref = COALESCE($3, deposit_ref),
              deposit_at = now(), payment_status = $4, notice = $5, updated_at = now()
        WHERE id = $1 RETURNING status`,
      [id, action, action === 'sent' ? ref : booking.deposit_ref, DEPOSIT[action].payment, DEPOSIT[action].notice]
    );

    if (action === 'refunded') {
      await client.query(
        `UPDATE bookings SET status = 'cancelled', updated_at = now() WHERE id = $1`,
        [id]
      );
      await client.query(
        `DELETE FROM hall_dates WHERE hall_id = $1 AND date = $2 AND slot = $3 AND state <> 'available'`,
        [booking.hall_id, booking.date, booking.slot || 'full']
      );
    }

    const full = await client.query(`${BOOKING_SELECT} WHERE b.id = $1`, [id]);
    return full.rows[0];
  });

  res.json({ booking: bookingJson(rows), deposit_state: action });
}));

/* ─────────────────────────── الباقات ─────────────────────────── */

function packageJson(row, items) {
  const list = (items || []).map((i) => ({
    id: i.id,
    kind: i.kind,
    title: i.title,
    price: Number(i.price || 0),
    included: i.included,
  }));
  return {
    id: row.id,
    hall_id: row.hall_id,
    hall_name: row.hall_name || null,
    city: row.city || null,
    area: row.area || null,
    name: row.name,
    description: row.description || '',
    total_price: Number(row.total_price || 0),
    deposit_amount: row.deposit_amount === null || row.deposit_amount === undefined ? null : Number(row.deposit_amount),
    active: row.active,
    items: list,
    items_total: list.reduce((sum, i) => sum + (i.included ? i.price : 0), 0),
    created_at: row.created_at,
  };
}

const PACKAGE_KINDS = ['كوشة', 'ضيافة', 'تصوير', 'فرقة', 'أخرى'];

async function packagesWithItems(rows) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const items = await db.all(
    'SELECT * FROM package_items WHERE package_id = ANY($1::int[]) ORDER BY id ASC',
    [ids]
  );
  const byPackage = new Map();
  for (const item of items) {
    if (!byPackage.has(item.package_id)) byPackage.set(item.package_id, []);
    byPackage.get(item.package_id).push(item);
  }
  return rows.map((row) => packageJson(row, byPackage.get(row.id) || []));
}

function parsePackageBody(body) {
  const out = {};
  if (body.name !== undefined) {
    const name = String(body.name || '').trim();
    if (name.length < 2) return { error: 'اسم الباقة مطلوب' };
    out.name = name.slice(0, 60);
  }
  if (body.description !== undefined) out.description = String(body.description || '').trim().slice(0, 600) || null;
  if (body.total_price !== undefined) {
    const total = toInt(body.total_price, 0);
    if (total < 0) return { error: 'سعر الباقة غير منطقي' };
    out.total_price = total;
  }
  if (body.deposit_amount !== undefined) {
    if (body.deposit_amount === null || body.deposit_amount === '') out.deposit_amount = null;
    else {
      const dep = toInt(body.deposit_amount, 0);
      if (dep < 0) return { error: 'عربون الباقة غير منطقي' };
      out.deposit_amount = dep;
    }
  }
  if (body.active !== undefined) out.active = Boolean(body.active);
  if (body.items !== undefined) {
    const raw = Array.isArray(body.items) ? body.items : [];
    if (raw.length > 20) return { error: 'أقصى شيء 20 بند في الباقة' };
    const items = [];
    for (const item of raw) {
      const title = String((item && item.title) || '').trim();
      if (!title) continue;
      const kind = PACKAGE_KINDS.includes(String(item.kind)) ? String(item.kind) : 'أخرى';
      items.push({
        kind,
        title: title.slice(0, 80),
        price: Math.max(0, toInt(item.price, 0)),
        included: item.included === undefined ? true : Boolean(item.included),
      });
    }
    out.__items = items;
  }
  return { value: out };
}

app.get('/api/packages', asyncRoute(async (req, res) => {
  const q = req.query || {};
  const where = [];
  const params = [];
  const add = (sql, value) => { params.push(value); where.push(sql.replace('?', `$${params.length}`)); };

  if (String(q.mine) === '1') {
    if (!req.user) return fail(res, 401, 'سجّل دخولك أول عشان تشوف باقاتك');
    add('h.owner_id = ?', req.user.id);
  } else {
    where.push('p.active = true');
  }
  if (q.city) add('h.city = ?', String(q.city));
  if (q.area) add('h.area = ?', String(q.area));
  if (q.hall_id) add('p.hall_id = ?', toInt(q.hall_id));

  const rows = await db.all(
    `SELECT p.*, h.name AS hall_name, h.city, h.area
       FROM packages p JOIN halls h ON h.id = p.hall_id
      WHERE ${where.length ? where.join(' AND ') : 'true'}
      ORDER BY p.id DESC`,
    params
  );
  const packages = await packagesWithItems(rows);
  res.json({ packages, count: packages.length });
}));

app.post('/api/packages', auth.requireAuth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const hallId = toInt(body.hall_id !== undefined ? body.hall_id : body.hallId);
  if (!hallId) return fail(res, 400, 'حدد الصالة');

  const hall = await db.get('SELECT id, owner_id FROM halls WHERE id = $1', [hallId]);
  if (!hall) return fail(res, 404, 'الصالة غير موجودة');
  if (hall.owner_id !== req.user.id && req.user.role !== 'admin') {
    return fail(res, 403, 'ما عندك صلاحية تضيف باقة لهذه الصالة');
  }

  const parsed = parsePackageBody(body);
  if (parsed.error) return fail(res, 400, parsed.error);
  const v = parsed.value;
  if (!v.name) return fail(res, 400, 'اسم الباقة مطلوب');

  const items = v.__items || [];
  const total = v.total_price !== undefined ? v.total_price : items.reduce((s, i) => s + (i.included ? i.price : 0), 0);

  const row = await db.tx(async (client) => {
    const inserted = await client.query(
      `INSERT INTO packages (hall_id, name, description, total_price, deposit_amount, active)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [hallId, v.name, v.description || null, total, v.deposit_amount === undefined ? null : v.deposit_amount,
        v.active === undefined ? true : v.active]
    );
    for (const item of items) {
      await client.query(
        'INSERT INTO package_items (package_id, kind, title, price, included) VALUES ($1,$2,$3,$4,$5)',
        [inserted.rows[0].id, item.kind, item.title, item.price, item.included]
      );
    }
    return inserted.rows[0];
  });

  res.status(201).json({ package: packageJson(row, await db.all('SELECT * FROM package_items WHERE package_id = $1', [row.id])) });
}));

app.patch('/api/packages/:id', auth.requireAuth, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  const pkg = await db.get(
    'SELECT p.*, h.owner_id FROM packages p JOIN halls h ON h.id = p.hall_id WHERE p.id = $1',
    [id]
  );
  if (!pkg) return fail(res, 404, 'الباقة غير موجودة');
  if (pkg.owner_id !== req.user.id && req.user.role !== 'admin') {
    return fail(res, 403, 'ما عندك صلاحية تعديل هذه الباقة');
  }

  const parsed = parsePackageBody(req.body || {});
  if (parsed.error) return fail(res, 400, parsed.error);
  const v = parsed.value;
  const items = v.__items;
  delete v.__items;

  const keys = Object.keys(v);
  if (!keys.length && items === undefined) return fail(res, 400, 'ما فيه أي حقل للتحديث');

  const row = await db.tx(async (client) => {
    let updated = pkg;
    if (keys.length) {
      const sets = keys.map((k, i) => `${k} = ${i + 2}`).join(', ');
      const res2 = await client.query(
        `UPDATE packages SET ${sets} WHERE id = $1 RETURNING *`,
        [id, ...keys.map((k) => v[k])]
      );
      updated = res2.rows[0];
    }
    if (items !== undefined) {
      await client.query('DELETE FROM package_items WHERE package_id = $1', [id]);
      for (const item of items) {
        await client.query(
          'INSERT INTO package_items (package_id, kind, title, price, included) VALUES ($1,$2,$3,$4,$5)',
          [id, item.kind, item.title, item.price, item.included]
        );
      }
    }
    return updated;
  });

  res.json({ package: packageJson(row, await db.all('SELECT * FROM package_items WHERE package_id = $1', [id])) });
}));

app.delete('/api/packages/:id', auth.requireAuth, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  const pkg = await db.get(
    'SELECT p.*, h.owner_id FROM packages p JOIN halls h ON h.id = p.hall_id WHERE p.id = $1',
    [id]
  );
  if (!pkg) return fail(res, 404, 'الباقة غير موجودة');
  if (pkg.owner_id !== req.user.id && req.user.role !== 'admin') {
    return fail(res, 403, 'ما عندك صلاحية حذف هذه الباقة');
  }
  await db.query('UPDATE packages SET active = false WHERE id = $1', [id]);
  res.json({ ok: true, id, active: false });
}));

/* ─────────────────────────── التذكيرات ─────────────────────────── */

function waLinkFor(phone, message) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return null;
  const intl = digits.startsWith('967') ? digits : (digits.charAt(0) === '0' ? '967' + digits.slice(1) : '967' + digits);
  return `https://wa.me/${intl}?text=${encodeURIComponent(message)}`;
}

function shiftDate(iso, days) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * POST /api/jobs/reminders
 * محمي بـ X-Job-Token = JOB_TOKEN أو بجلسة أدمن.
 * يولّد تذكيرات قبل 7 أيام ويوم للحجوزات المؤكدة، وصف واحد لكل (نوع، حجز، دور)
 * فتكرار التشغيل في نفس اليوم ما يرسل مرتين.
 */
app.post('/api/jobs/reminders', asyncRoute(async (req, res) => {
  const expected = process.env.JOB_TOKEN || '';
  const given = String(req.get('x-job-token') || (req.query && req.query.token) || '');
  const isAdmin = req.user && req.user.role === 'admin';
  if (!isAdmin && !(expected && given && given === expected)) {
    return fail(res, 401, 'هذا المسار محمي بمفتاح المهام أو جلسة أدمن');
  }

  const today = isoDate((req.query && req.query.today) || req.body && req.body.today) || new Date().toISOString().slice(0, 10);
  const windows = [
    { kind: 'reminder_7d', days: 7 },
    { kind: 'reminder_1d', days: 1 },
  ];

  let created = 0;
  let skipped = 0;
  const items = [];

  for (const win of windows) {
    const date = shiftDate(today, win.days);
    const rows = await db.all(
      `SELECT b.id,
              to_char(b.date, 'YYYY-MM-DD') AS date,
              b.guests,
              h.name AS hall_name,
              h.area AS hall_area,
              u.name AS customer_name,
              u.phone AS customer_phone,
              o.id AS owner_id,
              o.name AS owner_name,
              o.phone AS owner_phone
         FROM bookings b
         JOIN halls h ON h.id = b.hall_id
         JOIN users u ON u.id = b.customer_id
         JOIN users o ON o.id = h.owner_id
        WHERE b.status = 'confirmed' AND b.date = $1::date`,
      [date]
    );

    for (const row of rows) {
      const when = win.days === 1 ? 'بكرة' : `بعد ${win.days} أيام`;
      const messages = [
        {
          role: 'customer',
          userId: null,
          phone: row.customer_phone,
          message: `تذكير ${row.customer_name || ''}: موعدك في ${row.hall_name} ${when} (${row.date}). خلّص تجهيزاتك وبالتوفيق.`,
        },
        {
          role: 'owner',
          userId: row.owner_id,
          phone: row.owner_phone,
          message: `تذكير: عندك حجز مؤكد في ${row.hall_name} ${when} (${row.date}) للعميل ${row.customer_name} (${row.guests || '—'} شخص).`,
        },
      ];

      for (const m of messages) {
        const link = waLinkFor(m.phone, m.message);
        const inserted = await db.get(
          `INSERT INTO notifications (booking_id, user_id, kind, role, phone, message, wa_link)
           VALUES ($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT ON CONSTRAINT notifications_unique DO NOTHING
           RETURNING id`,
          [row.id, m.userId, win.kind, m.role, m.phone, m.message, link]
        );
        if (inserted) {
          created += 1;
          items.push({ booking_id: row.id, kind: win.kind, role: m.role, phone: m.phone, message: m.message, wa_link: link });
        } else {
          skipped += 1;
        }
      }
    }
  }

  res.json({ ok: true, today, created, skipped, items });
}));

/* ─────────────────────────── التقييمات ─────────────────────────── */

app.post('/api/halls/:id/ratings', auth.requireAuth, asyncRoute(async (req, res) => {
  const hallId = toInt(req.params.id);
  const body = req.body || {};
  const stars = toInt(body.stars, null);
  const comment = String(body.comment || '').trim().slice(0, 600);

  if (!hallId) return fail(res, 400, 'رقم الصالة غير صحيح');
  if (stars === null || stars < 1 || stars > 5) return fail(res, 400, 'التقييم من نجمة إلى خمس نجوم');

  const hall = await db.get('SELECT id FROM halls WHERE id = $1', [hallId]);
  if (!hall) return fail(res, 404, 'الصالة غير موجودة');

  const saved = await db.get(
    `INSERT INTO ratings (hall_id, user_id, stars, comment) VALUES ($1,$2,$3,$4)
     ON CONFLICT (hall_id, user_id) DO UPDATE
       SET stars = EXCLUDED.stars, comment = EXCLUDED.comment, created_at = now()
     RETURNING id, stars, comment, created_at`,
    [hallId, req.user.id, stars, comment || null]
  );

  const avg = await db.get(
    `UPDATE halls
        SET rating = COALESCE((SELECT ROUND(AVG(stars)::numeric, 1) FROM ratings WHERE hall_id = $1), rating),
            updated_at = now()
      WHERE id = $1
      RETURNING rating`,
    [hallId]
  );

  const ratings = await db.all(
    `SELECT r.id, r.stars, r.comment, r.created_at, u.name AS user_name
       FROM ratings r JOIN users u ON u.id = r.user_id WHERE r.hall_id = $1 ORDER BY r.created_at DESC`,
    [hallId]
  );

  res.status(201).json({ rating: Number(avg.rating), my_rating: saved, ratings, reviews_count: ratings.length });
}));

/* ─────────────────────────── الخدمات والعروض ─────────────────────────── */

const SERVICE_FIELDS = `id, owner_id, category, title, price, deposit_amount, phone, city, description, image_url, unit, status, created_at`;

function serviceJson(row) {
  return {
    id: row.id,
    owner_id: row.owner_id || null,
    category: row.category,
    title: row.title,
    price: Number(row.price || 0),
    deposit_amount: Number(row.deposit_amount || 0),
    phone: row.phone || '',
    city: row.city,
    area: row.area || row.city,
    description: row.description || '',
    image_url: row.image_url || '',
    unit: row.unit || '',
    status: row.status,
  };
}

app.get('/api/services', asyncRoute(async (req, res) => {
  const q = req.query || {};
  const where = [];
  const params = [];

  if (String(q.mine) === '1') {
    if (!req.user) return fail(res, 401, 'سجّل دخولك أول عشان تكمل');
    params.push(req.user.id);
    where.push(`owner_id = $${params.length}`);
  } else {
    where.push("status = 'published'");
  }
  if (q.category) { params.push(String(q.category)); where.push(`category = $${params.length}`); }
  if (q.city) { params.push(String(q.city)); where.push(`city = $${params.length}`); }
  if (q.q) {
    params.push(`%${String(q.q).trim()}%`);
    where.push(`(title ILIKE $${params.length} OR category ILIKE $${params.length})`);
  }

  const rows = await db.all(
    `SELECT ${SERVICE_FIELDS} FROM services WHERE ${where.join(' AND ')} ORDER BY id ASC`,
    params
  );
  res.json({ services: rows.map(serviceJson), count: rows.length });
}));

app.get('/api/services/:id', asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return fail(res, 400, 'رقم الخدمة غير صحيح');
  const row = await db.get(`SELECT ${SERVICE_FIELDS} FROM services WHERE id = $1`, [id]);
  if (!row) return fail(res, 404, 'الخدمة غير موجودة');
  const isMine = req.user && (row.owner_id === req.user.id || req.user.role === 'admin');
  if (row.status !== 'published' && !isMine) return fail(res, 404, 'الخدمة غير موجودة');
  if (!isMine) await recordView('service_views', 'service_id', id, req);
  res.json({ service: serviceJson(row) });
}));

/** تعديل بيانات مقدم الخدمة: السعر، رسوم الحجز، الوصف، رقم التواصل. */
app.patch('/api/services/:id', auth.requireAuth, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  const row = await db.get('SELECT * FROM services WHERE id = $1', [id]);
  if (!row) return fail(res, 404, 'الخدمة غير موجودة');
  if (row.owner_id !== req.user.id && req.user.role !== 'admin') {
    return fail(res, 403, 'ما عندك صلاحية تعديل هذه الخدمة');
  }

  const body = req.body || {};
  const sets = [];
  const params = [id];
  const push = (col, value) => { params.push(value); sets.push(`${col} = $${params.length}`); };

  if (body.title !== undefined) {
    const title = String(body.title || '').trim();
    if (title.length < 2) return fail(res, 400, 'اسم الخدمة مطلوب');
    push('title', title.slice(0, 80));
  }
  if (body.price !== undefined) {
    const price = toInt(body.price, 0);
    if (price < 0) return fail(res, 400, 'السعر غير منطقي');
    push('price', price);
  }
  if (body.deposit_amount !== undefined) {
    const dep = toInt(body.deposit_amount, 0);
    if (dep < 0 || dep > 50000000) return fail(res, 400, 'رسوم الحجز غير منطقية');
    push('deposit_amount', dep);
  }
  if (body.unit !== undefined) push('unit', String(body.unit || '').trim().slice(0, 30) || null);
  if (body.description !== undefined) push('description', String(body.description || '').trim().slice(0, 600) || null);
  if (body.phone !== undefined) push('phone', String(body.phone || '').replace(/[^\d+]/g, '') || null);
  if (body.image_url !== undefined) push('image_url', String(body.image_url || '').trim() || null);
  if (body.status !== undefined) {
    const status = String(body.status);
    if (!['published', 'hidden'].includes(status)) return fail(res, 400, 'حالة الخدمة غير صحيحة');
    push('status', status);
  }
  if (!sets.length) return fail(res, 400, 'ما فيه أي حقل للتحديث');

  const updated = await db.get(
    `UPDATE services SET ${sets.join(', ')} WHERE id = $1 RETURNING ${SERVICE_FIELDS}`,
    params
  );
  res.json({ service: serviceJson(updated) });
}));

/* ──────────────── طلبات الخدمات: نفس نموذج الحجز والعربون ──────────────── */

const SERVICE_SELECT = `
  SELECT r.id, r.service_id, s.title AS service_title, s.phone AS service_phone,
         s.deposit_amount AS service_deposit, s.owner_id AS provider_id,
         r.customer_id, u.name AS customer_name, u.phone AS customer_phone,
         to_char(r.date, 'YYYY-MM-DD') AS date, r.slot, r.guests, r.note, r.status, r.price,
         r.deposit_state, r.deposit_amount, r.deposit_ref, r.deposit_at, r.created_at
    FROM service_requests r
    JOIN services s ON s.id = r.service_id
    JOIN users u ON u.id = r.customer_id`;

function serviceRequestJson(row) {
  if (!row) return null;
  return {
    id: row.id,
    service_id: row.service_id,
    service_title: row.service_title,
    service_phone: row.service_phone || null,
    provider_id: row.provider_id || null,
    customer_id: row.customer_id,
    customer_name: row.customer_name,
    customer_phone: row.customer_phone,
    date: row.date,
    slot: row.slot || 'full',
    slot_label: SLOT_LABEL[row.slot || 'full'],
    guests: row.guests,
    note: row.note || '',
    status: row.status,
    price: Number(row.price || 0),
    deposit_state: row.deposit_state || 'none',
    deposit_amount: Number(row.deposit_amount || 0),
    deposit_ref: row.deposit_ref || null,
    deposit_at: row.deposit_at || null,
    created_at: row.created_at,
  };
}

/** POST /api/service-requests — حجز خدمة بفترة، برسوم حجز اختيارية. */
app.post('/api/service-requests', auth.requireAuth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const serviceId = toInt(body.service_id !== undefined ? body.service_id : body.serviceId);
  const date = isoDate(body.date);
  const slot = slotOf(body.slot, 'full');
  const guests = toInt(body.guests, null);
  const note = String(body.note || '').trim().slice(0, 400) || null;

  if (!serviceId) return fail(res, 400, 'حدد الخدمة المطلوبة');
  if (!date) return fail(res, 400, 'اختر تاريخ المناسبة بصيغة سنة-شهر-يوم');

  const service = await db.get('SELECT * FROM services WHERE id = $1', [serviceId]);
  if (!service) return fail(res, 404, 'الخدمة غير موجودة');
  if (service.status !== 'published') return fail(res, 409, 'هذه الخدمة غير متاحة للحجز حالياً');

  const slotLabel = SLOT_LABEL[slot];
  const outcome = await db.tx(async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext($1)::bigint)`, [`service:${serviceId}:${date}`]);
    const active = await client.query(
      `SELECT slot FROM service_requests WHERE service_id = $1 AND date = $2 AND status IN ('requested','confirmed')`,
      [serviceId, date]
    );
    const busy = new Set();
    for (const row of active.rows) for (const s of slotsOf(row.slot || 'full')) busy.add(s);
    const taken = slot === 'full'
      ? (busy.has('morning') || busy.has('evening'))
      : busy.has(slot);
    if (taken) {
      return {
        conflict: slot === 'full'
          ? BUSY_FULL
          : `الفترة ${slotLabel} من هذا اليوم محجوزة أو عليها طلب. جرّب الفترة الثانية أو يوم ثاني`,
      };
    }

    const deposit = Number(service.deposit_amount || 0);
    const inserted = await client.query(
      `INSERT INTO service_requests (service_id, customer_id, date, slot, guests, note, status, price,
                                     deposit_state, deposit_amount)
       VALUES ($1,$2,$3,$4,$5,$6,'requested',$7,$8,$9) RETURNING id`,
      [serviceId, req.user.id, date, slot, guests, note, Number(service.price || 0),
        deposit > 0 ? 'due' : 'none', deposit]
    );
    const row = await client.query(`${SERVICE_SELECT} WHERE r.id = $1`, [inserted.rows[0].id]);
    return { row: row.rows[0] };
  });

  if (outcome.conflict) return fail(res, 409, outcome.conflict);
  res.status(201).json({ request: serviceRequestJson(outcome.row) });
}));

app.get('/api/service-requests/mine', auth.requireAuth, asyncRoute(async (req, res) => {
  const as = String((req.query && req.query.as) || 'customer');
  if (as === 'provider') {
    const rows = await db.all(`${SERVICE_SELECT} WHERE s.owner_id = $1 ORDER BY r.created_at DESC, r.id DESC`, [req.user.id]);
    return res.json({ requests: rows.map(serviceRequestJson), scope: 'provider', count: rows.length });
  }
  const rows = await db.all(`${SERVICE_SELECT} WHERE r.customer_id = $1 ORDER BY r.created_at DESC, r.id DESC`, [req.user.id]);
  res.json({ requests: rows.map(serviceRequestJson), scope: 'customer', count: rows.length });
}));

/** تأكيد/رفض/إلغاء طلب خدمة — التأكيد بعد استلام رسوم الحجز فقط. */
app.patch('/api/service-requests/:id', auth.requireAuth, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  const wanted = String((req.body || {}).status || '').trim();
  if (!['confirmed', 'rejected', 'cancelled', 'requested'].includes(wanted)) {
    return fail(res, 400, 'حالة الطلب غير معروفة');
  }

  const row = await db.get(`${SERVICE_SELECT} WHERE r.id = $1`, [id]);
  if (!row) return fail(res, 404, 'الطلب غير موجود');

  const isCustomer = row.customer_id === req.user.id;
  const isProvider = row.provider_id === req.user.id;
  const isAdmin = req.user.role === 'admin';

  if (wanted === 'cancelled') {
    if (!isCustomer && !isAdmin) return fail(res, 403, 'الإلغاء من حق صاحب الطلب فقط');
    if (!['requested', 'confirmed'].includes(row.status)) return fail(res, 409, 'هذا الطلب مغلق');
  } else {
    if (!isProvider && !isAdmin) return fail(res, 403, 'قبول الطلب أو رفضه من حق مقدم الخدمة فقط');
    if (!['requested', 'confirmed'].includes(row.status)) return fail(res, 409, 'هذا الطلب مغلق');
    if (row.status === 'confirmed' && wanted === 'confirmed') return fail(res, 409, 'هذا الطلب مؤكد من قبل');
    if (wanted === 'confirmed' && Number(row.deposit_amount) > 0 && row.deposit_state !== 'paid') {
      return fail(res, 409, 'ما نقدر نأكد الطلب قبل استلام رسوم الحجز. سجّل «استلمت رسوم الحجز» أول ثم أكّد.');
    }
  }

  const updated = await db.get(
    `UPDATE service_requests SET status = $2, updated_at = now() WHERE id = $1 RETURNING id`,
    [id, wanted]
  );
  const full = await db.get(`${SERVICE_SELECT} WHERE r.id = $1`, [updated.id]);
  res.json({ request: serviceRequestJson(full) });
}));

/** نفس آلة حالات عربون الصالة: due → sent → paid، و sent|paid → refunded. */
app.post('/api/service-requests/:id/deposit', auth.requireAuth, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  const body = req.body || {};
  const action = String(body.action || '').trim();
  const ref = String(body.ref || body.deposit_ref || '').trim().slice(0, 60) || null;

  if (!['sent', 'paid', 'refunded'].includes(action)) {
    return fail(res, 400, 'اختر العملية: sent أو paid أو refunded');
  }
  const row = await db.get(`${SERVICE_SELECT} WHERE r.id = $1`, [id]);
  if (!row) return fail(res, 404, 'الطلب غير موجود');

  const isCustomer = row.customer_id === req.user.id;
  const isProvider = row.provider_id === req.user.id;
  const isAdmin = req.user.role === 'admin';
  const state = row.deposit_state || 'none';

  if (action === 'sent' && !isCustomer && !isAdmin) return fail(res, 403, 'إشعار التحويل يرسله صاحب الطلب');
  if (action !== 'sent' && !isProvider && !isAdmin) return fail(res, 403, 'تسجيل الاستلام أو الرجيع من حق مقدم الخدمة فقط');
  if (Number(row.deposit_amount) <= 0) return fail(res, 409, 'هذه الخدمة ما تطلب رسوم حجز');
  if (!['requested', 'confirmed'].includes(row.status)) return fail(res, 409, 'هذا الطلب مغلق');

  const allowed = { sent: ['due'], paid: ['due', 'sent'], refunded: ['sent', 'paid'] };
  if (!allowed[action].includes(state)) {
    const message = state === 'paid'
      ? 'رسوم الحجز مستلمة من قبل'
      : state === 'refunded'
        ? 'رسوم الحجز رجعت للعميل من قبل'
        : 'ما يمكن تنفيذ هذه العملية في الحالة الحالية';
    return fail(res, 409, message);
  }

  const updated = await db.get(
    `UPDATE service_requests SET deposit_state = $2, deposit_ref = COALESCE($3, deposit_ref),
            deposit_at = now(), updated_at = now(),
            status = CASE WHEN $2 = 'refunded' THEN 'cancelled' ELSE status END
      WHERE id = $1 RETURNING id`,
    [id, action, action === 'sent' ? ref : row.deposit_ref]
  );
  const full = await db.get(`${SERVICE_SELECT} WHERE r.id = $1`, [updated.id]);
  res.json({ request: serviceRequestJson(full), deposit_state: action });
}));

app.get('/api/offers', asyncRoute(async (_req, res) => {
  const rows = await db.all(
    `SELECT ${HALL_COLUMNS} FROM halls h LEFT JOIN users u ON u.id = h.owner_id
      WHERE h.status = 'published' AND h.visible = true
      ORDER BY h.rating DESC, h.price_from ASC LIMIT 8`
  );
  const offers = rows.map((row, i) => ({
    id: row.id,
    hall_id: row.id,
    badge: i === 0 ? 'عرض مميز' : 'باقات متاحة',
    title: row.name,
    subtitle: `السعر يبدأ من ${row.price_from} ريال`,
    price: row.price_from,
    hall: hallJson(row),
  }));
  res.json({ offers, count: offers.length });
}));

/* ─────────────────────────── الإدارة ─────────────────────────── */

const requireAdmin = [auth.requireAuth, auth.requireRole('admin')];

app.get('/api/admin/summary', requireAdmin, asyncRoute(async (_req, res) => {
  const counts = await db.get(`
    SELECT
      (SELECT COUNT(*) FROM halls) AS halls_total,
      (SELECT COUNT(*) FROM halls WHERE status = 'published') AS halls_published,
      (SELECT COUNT(*) FROM halls WHERE status = 'draft') AS halls_draft,
      (SELECT COUNT(*) FROM users) AS users_total,
      (SELECT COUNT(*) FROM users WHERE role = 'owner') AS owners,
      (SELECT COUNT(*) FROM users WHERE role = 'customer') AS customers,
      (SELECT COUNT(*) FROM bookings) AS bookings_total,
      (SELECT COUNT(*) FROM bookings WHERE status = 'requested') AS bookings_requested,
      (SELECT COUNT(*) FROM bookings WHERE status = 'confirmed') AS bookings_confirmed,
      (SELECT COUNT(*) FROM bookings WHERE status = 'cancelled') AS bookings_cancelled,
      (SELECT COUNT(*) FROM bookings WHERE status = 'rejected') AS bookings_rejected,
      (SELECT COUNT(*) FROM ratings) AS ratings_total,
      (SELECT COUNT(*) FROM services WHERE status = 'published') AS services_total,
      (SELECT COALESCE(SUM(price), 0) FROM bookings WHERE status = 'confirmed') AS confirmed_value
  `);
  const summary = {};
  for (const [k, v] of Object.entries(counts)) summary[k] = Number(v);
  summary.generated_at = new Date().toISOString();
  res.json({ summary });
}));

app.patch('/api/admin/halls/:id', requireAdmin, asyncRoute(async (req, res) => {  const id = toInt(req.params.id);
  const body = req.body || {};
  const sets = [];
  const params = [id];
  if (body.status !== undefined) {
    if (!['draft', 'published'].includes(String(body.status))) return fail(res, 400, 'حالة الصالة غير صحيحة');
    params.push(String(body.status));
    sets.push(`status = $${params.length}`);
  }
  if (body.visible !== undefined) {
    params.push(Boolean(body.visible));
    sets.push(`visible = $${params.length}`);
  }
  if (!sets.length) return fail(res, 400, 'ما فيه أي حقل للتحديث');

  const row = await db.get(
    `UPDATE halls SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 RETURNING *`,
    params
  );
  if (!row) return fail(res, 404, 'الصالة غير موجودة');
  res.json({ hall: hallJson(row) });
}));

/** حذف نهائي لصالة تجريبية أو مكررة — للإدارة فقط؛ الحجوزات والصور المرتبطة تنحذف معها. */
app.delete('/api/admin/halls/:id', requireAdmin, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return fail(res, 400, 'رقم الصالة غير صحيح');
  const row = await db.get('DELETE FROM halls WHERE id = $1 RETURNING id, name', [id]);
  if (!row) return fail(res, 404, 'الصالة غير موجودة');
  res.json({ ok: true, deleted: row.id, name: row.name });
}));

app.patch('/api/admin/users/:id', requireAdmin, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  const role = String((req.body || {}).role || '').trim();
  if (!['customer', 'owner', 'admin'].includes(role)) {
    return fail(res, 400, 'الدور لازم يكون customer أو owner أو admin');
  }

  const row = await db.get(
    `UPDATE users SET role = $2 WHERE id = $1 RETURNING id, phone, name, role, created_at`,
    [id, role]
  );
  if (!row) return fail(res, 404, 'المستخدم غير موجود');
  res.json({ user: auth.publicUser(row) });
}));

app.get('/api/admin/users', requireAdmin, asyncRoute(async (req, res) => {
  const q = req.query || {};
  const params = [];
  let where = '';
  if (q.q) {
    params.push(`%${String(q.q).trim()}%`);
    where = 'WHERE phone ILIKE $1 OR name ILIKE $1';
  }
  const rows = await db.all(
    `SELECT id, phone, name, role, created_at FROM users ${where} ORDER BY id ASC LIMIT 200`,
    params
  );
  res.json({ users: rows.map(auth.publicUser), count: rows.length });
}));

/* ─────────────────────────── 404 والأخطاء ─────────────────────────── */

app.use('/api', (_req, res) => fail(res, 404, 'المسار غير موجود'));

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  const status = err && err.status ? err.status : 500;
  if (status >= 500) console.error('[خطأ]', err && (err.stack || err.message));
  res.status(status).json({ error: status >= 500 ? 'صار خطأ في الخادم، جرّب بعد شوي' : err.message });
});

module.exports = { app };
