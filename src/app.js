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

const db = require('./db');
const avail = require('./availability');
const auth = require('./auth');

const app = express();
app.set('trust proxy', 1);

/* أنواع المناسبات المعتمدة في «مناسباتك» — ستة أنواع فقط. */
const OCCASIONS = ['عرس', 'خطوبة', 'تخرج', 'عيد ميلاد', 'مؤتمر', 'معرض'];
const OCCASION_ALIASES = {
  'عرس': 'عرس', 'زفاف': 'عرس', 'حفل زفاف': 'عرس', 'زواج': 'عرس', 'wedding': 'عرس',
  'خطوبة': 'خطوبة', 'engagement': 'خطوبة',
  'تخرج': 'تخرج', 'graduation': 'تخرج',
  'عيد ميلاد': 'عيد ميلاد', 'birthday': 'عيد ميلاد',
  'مؤتمر': 'مؤتمر', 'conference': 'مؤتمر',
  'معرض': 'معرض', 'exhibition': 'معرض',
};
/** يحوّل أي قيمة قديمة (event_type حر النص) إلى نوع معتمد، والافتراضي «عرس». */
function normalizeOccasion(value, fallback = 'عرس') {
  const raw = String(value === undefined || value === null ? '' : value).trim();
  if (!raw) return fallback;
  if (OCCASIONS.includes(raw)) return raw;
  const key = raw.toLowerCase();
  if (OCCASION_ALIASES[key]) return OCCASION_ALIASES[key];
  if (OCCASION_ALIASES[raw]) return OCCASION_ALIASES[raw];
  return fallback;
}
app.disable('x-powered-by');

/**
 * ترويسات أمان لكل استجابة (بما فيها الأخطاء).
 * الواجهة تُقدَّم من مستودع آخر، لكن هذه الترويسات تحمي مسارات الـAPI
 * وصفحات الأخطاء إن ظهرت، وتمنع تضمين أي رد في إطار (clickjacking).
 */
app.use((_req, res, next) => {
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'none'; img-src 'self' data: https://eyheen-ursak-backend.onrender.com; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
  );
  next();
});

app.use(cors({ origin: '*', methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] }));
app.use(express.json({ limit: '12mb' }));  // رفع الصور base64 من الجوال يحتاج مساحة أكبر من 256KB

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

/** تاريخ بصيغة YYYY-MM-DD فقط، بلا منطقة زمنية. */
function isoDate(value) {
  const s = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + 'T00:00:00Z');
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10) === s ? s : null;
}

function hallJson(row, photos) {
  if (!row) return null;
  const services = parseJson(row.services_json, []);
  const photoList = Array.isArray(photos) ? photos : [];
  const photoSrc = (p) => (p && (p.url || p.data_url)) || null;
  const gallery = photoList.length
    ? photoList.map(photoSrc).filter(Boolean)
    : parseJson(row.gallery_json, []);
  const cover = photoList.map((p) => p).find((p) => p && p.is_cover) || photoList[0] || null;
  return {
    id: row.id,
    owner_id: row.owner_id,
    owner_name: row.owner_name || null,
    name: row.name,
    city: row.city,
    area: row.area,
    capacity: row.capacity,
    price_from: row.price_from,
    cover_url: cover ? photoSrc(cover) : row.cover_url,
    gallery,
    photos: photoList.map((p) => ({
      id: p.id,
      position: p.position,
      is_cover: Boolean(p.is_cover),
      url: photoSrc(p),
      data_url: photoSrc(p),
    })),
    views: row.views === undefined || row.views === null ? undefined : Number(row.views),
    description: row.description,
    services,
    features: services,
    status: row.status,
    tag: row.tag,
    type: row.type,
    occasion: row.occasion || 'عرس',
    rating: Number(row.rating),
    phone_is_reserved: Boolean(row.phone_is_reserved),
    /* الرقم المحجوز للدخول فقط — ما يطلع لأي واجهة عميل */
    phone: row.phone_is_reserved ? '' : row.phone,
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
         b.guests,
         b.note,
         b.status,
         b.pack,
         b.event_type,
         b.occasion,
         b.requirements_json,
         b.price,
         b.payment_status,
         b.notice,
         b.deposit_state,
         b.deposit_amount,
         b.deposit_ref,
         b.deposit_at,
         b.request_group_id,
         b.package_id,
         b.slot,
         pk.name AS package_name,
         b.created_at
    FROM bookings b
    JOIN halls h ON h.id = b.hall_id
    JOIN users u ON u.id = b.customer_id
    LEFT JOIN packages pk ON pk.id = b.package_id`;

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
    guests: row.guests,
    note: row.note,
    status: row.status,
    pack: row.pack,
    event_type: row.event_type,
    occasion: row.occasion || 'عرس',
    requirements: parseRequirements(row.requirements_json),
    price: row.price,
    payment_status: row.payment_status,
    notice: row.notice,
    deposit_state: row.deposit_state || 'none',
    deposit_amount: Number(row.deposit_amount || 0),
    deposit_ref: row.deposit_ref || null,
    deposit_at: row.deposit_at || null,
    request_group_id: row.request_group_id || null,
    slot: row.slot || 'full',
    package_id: row.package_id || null,
    package_name: row.package_name || null,
    created_at: row.created_at,
  };
}

/** متطلبات المناسبة كما تُحفظ: مصفوفة نصية قصيرة (بحد أقصى 12 عنصراً). */
function parseRequirements(value) {
  if (Array.isArray(value)) return value.map((x) => String(x).trim()).filter(Boolean).slice(0, 12);
  if (typeof value !== 'string' || !value) return [];
  try {
    const arr = JSON.parse(value);
    return Array.isArray(arr) ? arr.map((x) => String(x).trim()).filter(Boolean).slice(0, 12) : [];
  } catch (_) { return []; }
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
  limit: Number(process.env.LOGIN_RATE_LIMIT || 12),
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

/* حدّان مستقلان للدخول: واحد لكل رقم هاتف (يمنع التخمين من عدة أجهزة)،
   وواحد لكل IP (يمنع تخمين أرقام كثيرة من جهاز واحد). الرسائل عامة. */
const loginPhoneLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.LOGIN_PHONE_RATE_LIMIT || 20),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => `phone:${auth.normalizePhone((req.body && req.body.phone) || '') || 'unknown'}`,
  message: { error: 'محاولات كثيرة على هذا الحساب. انتظر ربع ساعة وجرّب من جديد' },
});

const loginIpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.LOGIN_IP_RATE_LIMIT || 60),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => `ip:${req.ip || 'unknown'}`,
  message: { error: 'محاولات دخول كثيرة من هذا الجهاز. انتظر ربع ساعة وجرّب من جديد' },
});

const jobsLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: Number(process.env.JOBS_RATE_LIMIT || 60),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'طلبات المهام كثيرة. جرّب بعد شوي' },
});

/* قفل قصير بعد محاولات رمز فاشلة متكررة على نفس الرقم (في الذاكرة، لكل نسخة خادم). */
const FAILED_PINS = new Map();
const LOCK_AFTER_FAILS = Number(process.env.LOGIN_LOCK_AFTER || 6);
const LOCK_MS = Number(process.env.LOGIN_LOCK_MS || 15 * 60 * 1000);
const LOCK_MAX_KEYS = 10000;

function lockRemaining(phone) {
  const entry = FAILED_PINS.get(phone);
  if (!entry || !entry.until) return 0;
  const left = entry.until - Date.now();
  if (left <= 0) { FAILED_PINS.delete(phone); return 0; }
  return left;
}

function notePinFailure(phone) {
  const entry = FAILED_PINS.get(phone) || { count: 0, until: 0 };
  entry.count += 1;
  if (entry.count >= LOCK_AFTER_FAILS) { entry.until = Date.now() + LOCK_MS; entry.count = 0; }
  if (FAILED_PINS.size > LOCK_MAX_KEYS) FAILED_PINS.clear();
  FAILED_PINS.set(phone, entry);
}

const clearPinFailures = (phone) => FAILED_PINS.delete(phone);

app.use('/api', globalLimiter, auth.authOptional);

/**
 * سياج أدوار على مستوى المجموعة — دفاع ثانٍ فوق فحص كل مسار بنفسه.
 * يغطي أي مسار جديد يُضاف لاحقاً تحت نفس البادئة، ولا يتأثر بترتيب الراوترات.
 */
function roleFence(prefix, roles) {
  app.use((req, res, next) => {
    if (req.path === prefix || req.path.startsWith(`${prefix}/`)) {
      return auth.requireRole(...roles)(req, res, next);
    }
    return next();
  });
}
roleFence('/api/admin', ['admin']);
roleFence('/api/owner', ['owner', 'admin']);
roleFence('/api/provider', ['provider', 'admin']);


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

app.post('/api/auth/login', loginIpLimiter, loginPhoneLimiter, loginLimiter, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const phone = auth.normalizePhone(body.phone);
  const pin = String(body.pin || '').trim();

  // رسالة واحدة لكل حالات الإدخال: لا نكشف إن كان الرقم مسجلاً أو لا.
  // الرمز قد يكون PIN رقمي أو كلمة مرور يولّدها الأدمن (حتى 72 بايت = حد bcrypt).
  if (!auth.isValidPhone(phone) || !pin || pin.length > 72) return fail(res, 400, 'اكتب رقم الهاتف والرمز السري');
  if (lockRemaining(phone) > 0) {
    return fail(res, 429, 'محاولات كثيرة على هذا الحساب. انتظر ربع ساعة وجرّب من جديد');
  }

  const user = await db.get('SELECT * FROM users WHERE phone = $1', [phone]);
  // bcrypt يُشغَّل دائماً (بهاش وهمي لو الرقم غير مسجل) حتى لا يفرّق التوقيت بين الحالتين.
  const ok = await auth.verifyPinConstantTime(pin, user ? user.pin_hash : null);
  if (!ok || !user) {
    notePinFailure(phone);
    return fail(res, 401, 'الرقم أو الرمز السري غير صحيح');
  }

  clearPinFailures(phone);
  res.json({ token: auth.signToken(user), user: auth.publicUser(user) });
}));

/**
 * PATCH /api/me — العميل يعدّل اسمه فقط. الهوية من الجلسة،
 * ولا يوجد أي معرّف أو دور مقبول من الجسم (الدور تعديله بيد الإدارة).
 */
app.patch('/api/me', auth.requireAuth, asyncRoute(async (req, res) => {
  const name = String((req.body || {}).name || '').trim();
  if (name.length < 2) return fail(res, 400, 'اكتب اسمك كامل');
  const row = await db.get(
    'UPDATE users SET name = $2 WHERE id = $1 RETURNING id, phone, name, role, created_at',
    [req.user.id, name.slice(0, 120)]
  );
  if (!row) return fail(res, 404, 'الحساب غير موجود');
  res.json({ user: auth.publicUser(row) });
}));

app.get('/api/auth/me', auth.requireAuth, (req, res) => {
  res.json({ user: auth.publicUser(req.user) });
});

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
  if (q.occasion) {
    const occ = normalizeOccasion(q.occasion, '');
    if (occ) add('h.occasion = ?', occ);
  }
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
    where.push(`NOT EXISTS (
      SELECT 1 FROM hall_dates d WHERE d.hall_id = h.id AND d.date = ${p} AND d.state IN ('booked','hold')
    ) AND NOT EXISTS (
      SELECT 1 FROM bookings b2 WHERE b2.hall_id = h.id AND b2.date = ${p} AND b2.status IN ('requested','confirmed')
    )`);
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

  const ratings = await db.all(
    `SELECT r.id, r.stars, r.comment, r.created_at, u.name AS user_name
       FROM ratings r JOIN users u ON u.id = r.user_id
      WHERE r.hall_id = $1 ORDER BY r.created_at DESC`,
    [id]
  );

  // عدّاد المشاهدات: يزيد فقط للزوار (مو صاحب الصالة ولا الأدمن).
  if (!isOwner && !isAdmin) {
    await db.query('UPDATE halls SET views = views + 1 WHERE id = $1', [id]);
    row.views = Number(row.views || 0) + 1;
  }

  const hallOut = hallJson(row, await hallPhotoRows(id));
  /* صاحب الصالة والأدمن يشوفون رقم الدخول المحجوز (للتعديل)، والعميل ما يشوفه. */
  if ((isOwner || isAdmin) && row.phone_is_reserved) hallOut.phone = row.phone;
  res.json({ hall: hallOut, ratings, reviews_count: ratings.length });
}));

/* ───────────────────────── صور الصالات ─────────────────────────
   الصور صارت في جدول photos (bytea) وتُخدم من GET /api/photos/:id.
   المسارات نفسها (رفع/ترتيب/غلاف/حذف) في src/routes1c.js. */

const PUBLIC_BASE = String(process.env.PUBLIC_BASE_URL || 'https://eyheen-ursak-backend.onrender.com').replace(/\/+$/, '');

function ownerGuard(hall, user) {
  return Boolean(hall) && Boolean(user) && (hall.owner_id === user.id || user.role === 'admin');
}

async function hallPhotoRows(hallId) {
  const rows = await db.all(
    `SELECT id, position, is_cover FROM photos WHERE kind = 'hall' AND ref_id = $1 ORDER BY position ASC, id ASC`,
    [hallId]
  );
  return rows.map((r) => ({
    id: r.id,
    url: `${PUBLIC_BASE}/api/photos/${r.id}`,
    position: r.position,
    is_cover: r.is_cover,
  }));
}

function ratio(part, total) {
  if (!total) return 0;
  return Math.round((part / total) * 1000) / 10;
}

async function hallMetrics(hallId) {
  const row = await db.get(
    `SELECT h.id, h.name, h.views,
            COUNT(b.id) FILTER (WHERE b.id IS NOT NULL)::int AS requests,
            COUNT(b.id) FILTER (WHERE b.status = 'confirmed')::int AS confirmed,
            COUNT(b.id) FILTER (WHERE b.status = 'rejected')::int AS rejected,
            COALESCE(ROUND(AVG(b.price) FILTER (WHERE b.status = 'confirmed'))::int, 0) AS avg_price,
            COUNT(b.id) FILTER (WHERE b.created_at > now() - interval '30 days')::int AS requests_30d,
            COUNT(b.id) FILTER (WHERE b.status = 'confirmed' AND b.created_at > now() - interval '30 days')::int AS confirmed_30d,
            COUNT(b.id) FILTER (WHERE b.status = 'requested')::int AS pending
       FROM halls h LEFT JOIN bookings b ON b.hall_id = h.id
      WHERE h.id = $1
      GROUP BY h.id`,
    [hallId]
  );
  if (!row) return null;
  return {
    hall_id: row.id,
    hall_name: row.name,
    views: Number(row.views || 0),
    requests: row.requests,
    confirmed: row.confirmed,
    rejected: row.rejected,
    pending: row.pending,
    confirm_ratio: ratio(row.confirmed, row.requests),
    avg_price: row.avg_price,
    last30: { requests: row.requests_30d, confirmed: row.confirmed_30d },
  };
}

app.get('/api/halls/:id/metrics', auth.requireAuth, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  const hall = await db.get('SELECT id, owner_id FROM halls WHERE id = $1', [id]);
  if (!hall) return fail(res, 404, 'الصالة غير موجودة');
  if (!ownerGuard(hall, req.user)) return fail(res, 403, 'ما عندك صلاحية تشوف أرقام هذه الصالة');
  const metrics = await hallMetrics(id);
  res.json({ metrics });
}));

app.get('/api/owner/metrics', auth.requireAuth, auth.requireRole('owner', 'admin'), asyncRoute(async (req, res) => {
  const halls = await db.all(
    req.user.role === 'admin'
      ? 'SELECT id FROM halls ORDER BY id'
      : 'SELECT id FROM halls WHERE owner_id = $1 ORDER BY id',
    req.user.role === 'admin' ? [] : [req.user.id]
  );

  const perHall = [];
  let views = 0;
  let requests = 0;
  let confirmed = 0;
  let priceSum = 0;
  let priceCount = 0;

  for (const h of halls) {
    const m = await hallMetrics(h.id);
    if (!m) continue;
    perHall.push(m);
    views += m.views;
    requests += m.requests;
    confirmed += m.confirmed;
    if (m.avg_price && m.confirmed) {
      priceSum += m.avg_price * m.confirmed;
      priceCount += m.confirmed;
    }
  }

  res.json({
    halls: perHall.length,
    totals: {
      views,
      requests,
      confirmed,
      pending: perHall.reduce((s, m) => s + m.pending, 0),
      confirm_ratio: ratio(confirmed, requests),
      avg_price: priceCount ? Math.round(priceSum / priceCount) : 0,
      last30: {
        requests: perHall.reduce((s, m) => s + m.last30.requests, 0),
        confirmed: perHall.reduce((s, m) => s + m.last30.confirmed, 0),
      },
    },
    per_hall: perHall,
  });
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
  if (body.type !== undefined) out.type = String(body.type || 'مناسبات').trim().slice(0, 40);
  if (body.occasion !== undefined) {
    const occ = String(body.occasion || '').trim();
    if (!OCCASIONS.includes(occ)) {
      return { error: 'نوع المناسبة لازم يكون واحد من: ' + OCCASIONS.join('، ') };
    }
    out.occasion = occ;
  }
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
                        description, services_json, status, tag, type, phone, video_url, visible, deposit_amount, occasion)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18)
     RETURNING *`,
    [
      ownerId, v.name, v.city, v.area, v.capacity, v.price_from, v.cover_url || null,
      v.gallery_json || '[]', v.description || null, v.services_json || '[]',
      v.status || 'draft', v.tag || null, v.type || 'مناسبات', v.phone || null,
      v.video_url || null, v.visible === undefined ? true : v.visible,
      v.deposit_amount || 0, v.occasion || 'عرس',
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

  const map = avail.buildSlotMap(explicit, active);
  const expanded = avail.expandDates(map, from, to);
  const { dates, days, free } = expanded;

  res.json({ hall_id: id, from, to, dates, days, free, free_count: expanded.free_count });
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
  const slot = String(body.slot || 'full');
  if (!dates.length) return fail(res, 400, 'اختر التاريخ أول');
  if (!['available', 'booked', 'hold'].includes(state)) return fail(res, 400, 'حالة الموعد غير صحيحة');
  if (!['morning', 'evening', 'full'].includes(slot)) return fail(res, 400, 'الفترة لازم تكون morning أو evening أو full');

  let skipped = 0;
  await db.tx(async (client) => {
    for (const date of dates) {
      // لا نلمس فترة فيها حجز مؤكد، ولا نفتح يوماً عليه حجز «يوم كامل».
      const confirmed = await client.query(
        `SELECT slot FROM bookings WHERE hall_id = $1 AND date = $2::date AND status = 'confirmed'`,
        [id, date]
      );
      if (confirmed.rows.some((r) => slot === 'full' || (r.slot || 'full') === 'full' || r.slot === slot)) {
        skipped += 1;
        continue;
      }

      if (state === 'available') {
        await client.query('DELETE FROM hall_dates WHERE hall_id = $1 AND date = $2 AND (slot = $3 OR $3 = \'full\' OR slot = \'full\')', [id, date, slot]);
      } else {
        await client.query(
          `INSERT INTO hall_dates (hall_id, date, slot, state) VALUES ($1,$2,$3,$4)
           ON CONFLICT (hall_id, date, slot) DO UPDATE SET state = EXCLUDED.state`,
          [id, date, slot, state]
        );
      }
    }
  });

  res.json({ ok: true, hall_id: id, count: dates.length, skipped, state, slot });
}));

/* ─────────────────────────── الحجوزات ─────────────────────────── */

const BUSY = avail.MSG.BUSY;
const BUSY_FULL = avail.MSG.FULL;
const BUSY_SLOT = avail.MSG.SLOT;

/** إنشاء حجز واحد داخل معاملة قائمة. يرجع {row} أو {conflict}. */
async function placeBooking(client, opts) {
  const { userId, hall, date, guests, note, pack, eventType, occasion, requirements, packageId, groupId, pkg } = opts;
  const slot = avail.normalizeSlot(opts.slot);
  const clash = await avail.checkAvailability(client, {
    datesTable: 'hall_dates', idColumn: 'hall_id', id: hall.id,
    bookingsTable: 'bookings', bookingIdColumn: 'hall_id', date, slot,
  });
  if (clash) return clash;

  const deposit = pkg && pkg.deposit_amount !== null && pkg.deposit_amount !== undefined
    ? Number(pkg.deposit_amount)
    : Number(hall.deposit_amount || 0);
  const price = pkg ? Number(pkg.total_price) : toInt(opts.price, hall.price_from);

  let inserted;
  try {
    inserted = await client.query(
      `INSERT INTO bookings (hall_id, customer_id, date, slot, guests, note, status, pack, event_type, occasion, requirements_json, price,
                             payment_status, notice, deposit_state, deposit_amount, package_id, request_group_id)
       VALUES ($1,$2,$3,$17,$4,$5,'requested',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       RETURNING id`,
      [
        hall.id, userId, date, guests, String(note || '').trim() || null,
        String(pack || 'الأساسية').trim().slice(0, 40),
        String(eventType || normalizeOccasion(occasion)).trim().slice(0, 40),
        normalizeOccasion(occasion),
        JSON.stringify(parseRequirements(requirements)),
        price,
        deposit > 0 ? DEPOSIT.due.payment : 'بدون عربون',
        noticeFor('requested', hall.name, deposit),
        deposit > 0 ? 'due' : 'none',
        deposit,
        packageId || null,
        groupId || null,
        slot,
      ]
    );
  } catch (err) {
    if (err && err.code === '23505') return { conflict: BUSY };
    throw err;
  }

  await client.query(
    `INSERT INTO hall_dates (hall_id, date, slot, state) VALUES ($1,$2,$3,'hold')
     ON CONFLICT (hall_id, date, slot) DO UPDATE SET state = 'hold' WHERE hall_dates.state <> 'booked'`,
    [hall.id, date, slot]
  ); // نفس شكل lockSlot لكن بـhold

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
    guests: toInt(body.guests, null),
    note: body.note,
    pack: body.pack,
    eventType: body.event_type || body.type,
    occasion: normalizeOccasion(body.occasion !== undefined ? body.occasion : body.event_type, 'عرس'),
    requirements: parseRequirements(body.requirements !== undefined ? body.requirements : body.requirements_list),
    price: body.price,
    packageId: toInt(body.package_id !== undefined ? body.package_id : body.packageId, 0) || null,
    groupId: String(body.request_group_id || body.group_id || '').trim().slice(0, 40) || null,
    slot: ['morning', 'evening', 'full'].includes(String(body.slot)) ? String(body.slot) : 'full',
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
    userId: req.user.id, hall, date: p.date, guests: p.guests, note: p.note, pack: p.pack,
    eventType: p.eventType, occasion: p.occasion, requirements: p.requirements, price: p.price, packageId: p.packageId, groupId: p.groupId, pkg: resolved.pkg,
    slot: p.slot,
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
      userId: req.user.id, hall, date, guests, note: p.note, pack: p.pack,
      eventType: p.eventType, occasion: p.occasion, requirements: p.requirements, price: p.price, packageId: p.packageId, groupId, pkg, slot: p.slot,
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

  // مقدم خدمة مع الصالة في نفس الطلب: خدمة أو أكثر بنفس التاريخ والفترة.
  const rawServices = Array.isArray(body.service_ids) ? body.service_ids : (Array.isArray(body.services) ? body.services : []);
  const serviceIds = [...new Set(rawServices.map((x) => toInt(x)).filter(Boolean))];
  const createdServices = [];
  if (serviceIds.length > 3) return fail(res, 400, 'أقصى شيء ثلاث خدمات في الطلب الواحد');
  for (const sid of serviceIds) {
    const svc = await db.get('SELECT id, title, status, price, deposit_amount FROM services WHERE id = $1', [sid]);
    if (!svc) { skipped.push({ service_id: sid, reason: 'مقدم الخدمة غير موجود' }); continue; }
    if (svc.status !== 'published') {
      skipped.push({ service_id: sid, service_title: svc.title, reason: 'مقدم الخدمة غير متاح للحجز حالياً' });
      continue;
    }
    const busy = await avail.checkAvailability(db, {
      datesTable: 'provider_dates', idColumn: 'service_id', id: sid,
      bookingsTable: 'service_requests', bookingIdColumn: 'service_id', date, slot: p.slot,
    });
    if (busy) { skipped.push({ service_id: sid, service_title: svc.title, reason: busy.conflict }); continue; }
    const deposit = Number(svc.deposit_amount || 0);
    const reqRow = await db.get(
      `INSERT INTO service_requests (service_id, customer_id, date, slot, guests, note, status, price, deposit_state, deposit_amount, request_group_id)
       VALUES ($1,$2,$3,$4,$5,$6,'requested',$7,$8,$9,$10) RETURNING id`,
      [sid, req.user.id, date, p.slot, guests, p.note ? String(p.note).slice(0, 500) : null,
        Number(svc.price || 0), deposit > 0 ? 'due' : 'none', deposit, groupId]
    );
    createdServices.push({ id: reqRow.id, service_id: sid, service_title: svc.title, slot: p.slot, deposit_amount: deposit });
  }

  res.status(201).json({
    group_id: groupId, date, slot: p.slot, created, skipped, count: created.length,
    services: createdServices, services_count: createdServices.length,
  });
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
      await avail.lockSlot(client, {
        datesTable: 'hall_dates', idColumn: 'hall_id', id: booking.hall_id, date: booking.date, slot: booking.slot,
      });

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
        `DELETE FROM hall_dates WHERE hall_id = $1 AND date = $2 AND state <> 'available'`,
        [booking.hall_id, booking.date]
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
/**
 * POST /api/jobs/reminders
 * محمي بترويسة X-Job-Token = JOB_TOKEN (بمقارنة زمن ثابت). لا يُقبل المفتاح من الرابط
 * حتى لا يتسرّب في السجلات. لو JOB_TOKEN غير مضبوط على الخادم، تُقبل جلسة الأدمن فقط.
 */
app.use('/api/jobs', jobsLimiter, (req, res, next) => {
  const expected = String(process.env.JOB_TOKEN || '');
  const given = String(req.get('x-job-token') || '');
  if (expected && auth.safeEqual(given, expected)) return next();
  if (!expected && req.user && req.user.role === 'admin') return next();
  return fail(res, 401, 'هذا المسار محمي بمفتاح المهام');
});

app.post('/api/jobs/reminders', asyncRoute(async (req, res) => {
  // المصادقة صارت في سياج /api/jobs أعلاه (ترويسة X-Job-Token فقط).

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

  // ── تذكيرات طلبات الخدمات المؤكدة (نفس النوافذ 7 أيام ويوم) ──
  for (const win of windows) {
    const date = shiftDate(today, win.days);
    const rows = await db.all(
      `SELECT r.id,
              to_char(r.date, 'YYYY-MM-DD') AS date,
              r.guests,
              r.slot,
              s.title AS service_title,
              s.owner_id AS provider_id,
              p.name AS provider_name,
              p.phone AS provider_phone,
              u.name AS customer_name,
              u.phone AS customer_phone
         FROM service_requests r
         JOIN services s ON s.id = r.service_id
         JOIN users u ON u.id = r.customer_id
         LEFT JOIN users p ON p.id = s.owner_id
        WHERE r.status = 'confirmed' AND r.date = $1::date`,
      [date]
    );

    for (const row of rows) {
      const when = win.days === 1 ? 'بكرة' : `بعد ${win.days} أيام`;
      const messages = [
        {
          role: 'customer',
          userId: null,
          phone: row.customer_phone,
          message: `تذكير ${row.customer_name || ''}: موعدك مع ${row.service_title} ${when} (${row.date}).`,
        },
        {
          role: 'provider',
          userId: row.provider_id,
          phone: row.provider_phone,
          message: `تذكير: عندك موعد مؤكد لخدمة ${row.service_title} ${when} (${row.date}) للعميل ${row.customer_name}.`,
        },
      ];

      for (const m of messages) {
        if (!m.phone && !m.userId) continue;
        const link = waLinkFor(m.phone, m.message);
        const inserted = await db.get(
          `INSERT INTO notifications (booking_id, service_request_id, user_id, kind, role, phone, message, wa_link)
           VALUES (NULL, $1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (kind, service_request_id, role) WHERE service_request_id IS NOT NULL DO NOTHING
           RETURNING id`,
          [row.id, m.userId, win.kind, m.role, m.phone, m.message, link]
        );
        if (inserted) {
          created += 1;
          items.push({ service_request_id: row.id, kind: win.kind, role: m.role, phone: m.phone, message: m.message, wa_link: link });
        } else {
          skipped += 1;
        }
      }
    }
  }

  res.json({ ok: true, today, created, skipped, items, service_requests: items.filter((i) => i.service_request_id).length });
}));

/* ─────────────────────────── التقييمات ─────────────────────────── */

app.post('/api/halls/:id/ratings', auth.requireAuth, asyncRoute(async (req, res) => {
  const hallId = toInt(req.params.id);
  const body = req.body || {};
  const stars = toInt(body.stars, null);
  const comment = String(body.comment || '').trim().slice(0, 600);

  if (!hallId) return fail(res, 400, 'رقم الصالة غير صحيح');
  if (stars === null || stars < 1 || stars > 5) return fail(res, 400, 'التقييم من نجمة إلى خمس نجوم');

  const hall = await db.get('SELECT id, owner_id FROM halls WHERE id = $1', [hallId]);
  if (!hall) return fail(res, 404, 'الصالة غير موجودة');
  // صاحب الصالة لا يقيّم صالته (تقييم الذات يفسد الترتيب).
  if (hall.owner_id === req.user.id) return fail(res, 403, 'ما تقدر تقيّم صالتك بنفسك');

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

app.get('/api/services', asyncRoute(async (req, res) => {
  const q = req.query || {};
  const where = ["status = 'published'"];
  const params = [];
  if (q.category) { params.push(String(q.category)); where.push(`category = $${params.length}`); }
  if (q.city) { params.push(String(q.city)); where.push(`city = $${params.length}`); }
  if (q.q) {
    params.push(`%${String(q.q).trim()}%`);
    where.push(`(title ILIKE $${params.length} OR category ILIKE $${params.length})`);
  }

  const rows = await db.all(
    `SELECT id, category, title, price, phone, city, description, image_url, unit, status, created_at
       FROM services WHERE ${where.join(' AND ')} ORDER BY id ASC`,
    params
  );
  res.json({ services: rows, count: rows.length });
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

app.patch('/api/admin/halls/:id', requireAdmin, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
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
  if (body.occasion !== undefined) {
    const occ = String(body.occasion || '').trim();
    if (!OCCASIONS.includes(occ)) return fail(res, 400, 'نوع المناسبة لازم يكون واحد من: ' + OCCASIONS.join('، '));
    params.push(occ);
    sets.push(`occasion = $${params.length}`);
  }
  /* رقم جديد: نتحقق إنه يمني، ونمسح علامة «رقم محجوز» تلقائياً لو صار رقم حقيقي. */
  if (body.phone !== undefined) {
    const raw = String(body.phone || '').trim();
    const clean = raw.replace(/\D/g, '');
    /* رقم دخول محجوز (77709xxxxx) يُقبل كما هو؛ أي رقم آخر لازم يمني 9 أرقام. */
    const digits = raw ? (isReservedPhone(clean) ? clean : adminPhone(raw)) : '';
    if (raw && !digits) return fail(res, 400, 'رقم جوال الصالة لازم يكون يمني: 9 أرقام تبدأ بـ7 (مثال 777123456)');
    params.push(digits || null);
    sets.push(`phone = $${params.length}`);
    params.push(isReservedPhone(digits));
    sets.push(`phone_is_reserved = $${params.length}`);
  }
  if (body.name !== undefined) {
    const nm = String(body.name || '').trim();
    if (nm.length < 2) return fail(res, 400, 'اسم الصالة مطلوب');
    params.push(nm);
    sets.push(`name = $${params.length}`);
  }
  if (body.area !== undefined) { params.push(String(body.area || '').trim()); sets.push(`area = $${params.length}`); }
  if (body.capacity !== undefined) { params.push(toInt(body.capacity, 150)); sets.push(`capacity = $${params.length}`); }
  if (body.price_from !== undefined) { params.push(toInt(body.price_from, 100000)); sets.push(`price_from = $${params.length}`); }
  if (body.deposit_amount !== undefined) { params.push(toInt(body.deposit_amount, 0)); sets.push(`deposit_amount = $${params.length}`); }
  if (body.description !== undefined) { params.push(String(body.description || '').trim() || null); sets.push(`description = $${params.length}`); }
  if (!sets.length) return fail(res, 400, 'ما فيه أي حقل للتحديث');

  const row = await db.get(
    `UPDATE halls SET ${sets.join(', ')}, updated_at = now() WHERE id = $1 RETURNING *`,
    params
  );
  if (!row) return fail(res, 404, 'الصالة غير موجودة');
  res.json({ hall: hallJson(row) });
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

/* ───────────────────────── الدفعة 1c: لوحات وطلبات وصور ───────────────────────── */
app.use(require('./routes1c').router);

/* ─────────────────── إضافة الصالات والمزوّدين من لوحة الإدارة ─────────────────── */

/* أرقام الدخول المحفوظة لأصحاب صالات بلا رقم منشور: 77709xxxxx */
const RESERVED_PHONE_RE = /^77709\d{5}$/;
const isReservedPhone = (phone) => RESERVED_PHONE_RE.test(String(phone || '').replace(/\D/g, ''));

/* رقم جوال يمني: 9 أرقام تبدأ بـ7 (نقبل 00967/967/+967 ونطبّعها). */
const YEMEN_PHONE = /^7\d{8}$/;
function adminPhone(value) {
  const digits = auth.normalizePhone(value);
  return YEMEN_PHONE.test(digits) ? digits : null;
}

/* حساب مالك صالة أو مزوّد خدمة: ننشئه هنا أو نربط حساباً موجوداً بنفس الدور. */
async function adminAccount({ phone, pin, name, role }) {
  const digits = adminPhone(phone);
  if (!digits) return { error: 'رقم الجوال لازم يكون يمني: 9 أرقام تبدأ بـ7 (مثال 777123456)' };
  if (!/^\d{6}$/.test(String(pin || ''))) return { error: 'الرمز السري لازم 6 أرقام بالضبط' };
  const exists = await db.get('SELECT id, role, phone FROM users WHERE phone = $1', [digits]);
  if (exists) {
    if (String(exists.role) === role) {
      return { user: { id: exists.id, phone: exists.phone, role: exists.role, existing: true } };
    }
    return { error: 'هذا الرقم مسجّل بدور ثاني — استخدم رقماً غيره' };
  }
  const hash = await auth.hashPin(String(pin));
  const row = await db.get(
    `INSERT INTO users (phone, name, pin_hash, role) VALUES ($1,$2,$3,$4)
     RETURNING id, phone, name, role`,
    [digits, String(name || '').trim().slice(0, 60) || digits, hash, role]
  );
  return { user: { id: row.id, phone: row.phone, name: row.name, role: row.role, created: true } };
}


/* شكل مختصر للمزوّد يرجع للإدارة بعد الإضافة/التعديل. */
function adminProviderJson(row, prices) {
  return {
    id: row.id,
    name: row.title,
    title: row.title,
    category: row.category,
    area: row.area || '',
    city: row.city || 'صنعاء',
    phone: row.phone || '',
    description: row.description || '',
    status: row.status,
    owner_id: row.owner_id || null,
    price: Number(row.price) || 0,
    prices: (prices || []).map((p) => ({ label: p.title, amount: Number(p.price) || 0, unit: p.unit || '' })),
  };
}

/* POST /api/admin/halls — صالة جديدة، مع حساب مالك اختياري. */
app.post('/api/admin/halls', requireAdmin, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const parsed = hallPayload({ ...body, city: body.city || 'صنعاء' });
  if (parsed.error) return fail(res, 400, parsed.error);
  const v = parsed.value;

  let phone = null;
  if (v.phone) {
    const clean = String(v.phone).replace(/\D/g, '');
    phone = isReservedPhone(clean) ? clean : adminPhone(v.phone);
    if (!phone) return fail(res, 400, 'رقم جوال الصالة لازم يكون يمني: 9 أرقام تبدأ بـ7 (مثال 777123456)');
  }

  const dup = await db.get(
    `SELECT id FROM halls WHERE lower(trim(name)) = lower(trim($1)) AND coalesce(phone,'') = coalesce($2,'')`,
    [v.name, phone || '']
  );
  if (dup) return fail(res, 409, 'فيه صالة بنفس الاسم والرقم — عدّل القديمة بدل ما تضيف نسخة ثانية');

  let account = null;
  let ownerId = req.user.id;
  if (body.account && (body.account.phone || body.account.pin)) {
    const made = await adminAccount({
      phone: body.account.phone, pin: body.account.pin, name: v.name, role: 'owner',
    });
    if (made.error) return fail(res, 400, made.error);
    account = made.user;
    ownerId = made.user.id;
  }

  const row = await db.get(
    `INSERT INTO halls (owner_id, name, city, area, capacity, price_from, description, services_json,
                        status, type, phone, visible, deposit_amount, occasion, phone_is_reserved)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
     RETURNING *`,
    [
      ownerId, v.name, v.city, v.area, v.capacity, v.price_from, v.description || null,
      v.services_json || '[]', v.status || 'published', v.type || 'مناسبات', phone,
      v.visible === undefined ? true : v.visible, v.deposit_amount || 0, v.occasion || 'عرس',
      isReservedPhone(phone),
    ]
  );
  res.status(201).json({ hall: hallJson(row), account });
}));

/* POST /api/admin/providers — مزوّد خدمة جديد مع حتى 3 أسعار، وحساب اختياري. */
app.post('/api/admin/providers', requireAdmin, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const title = String(body.name || body.title || '').trim();
  const category = String(body.category || '').trim();
  const area = String(body.area || '').trim();
  const city = String(body.city || 'صنعاء').trim() || 'صنعاء';
  const description = String(body.description || '').trim();
  const unit = String(body.unit || 'الحجز').trim() || 'الحجز';

  if (title.length < 2) return fail(res, 400, 'اسم المزوّد مطلوب');
  if (!category) return fail(res, 400, 'اختر قسم الخدمة');

  let phone = null;
  if (body.phone) {
    phone = adminPhone(body.phone);
    if (!phone) return fail(res, 400, 'رقم جوال المزوّد لازم يكون يمني: 9 أرقام تبدأ بـ7 (مثال 777123456)');
  }

  const prices = (Array.isArray(body.prices) ? body.prices : [])
    .map((p) => ({
      title: String((p && p.label) || (p && p.title) || '').trim().slice(0, 40) || 'السعر',
      price: toInt(p && (p.amount !== undefined ? p.amount : p.price), 0),
      unit: String((p && p.unit) || unit).trim() || unit,
    }))
    .filter((p) => p.price > 0)
    .slice(0, 3);
  if (!prices.length) return fail(res, 400, 'حدد سعر واحد على الأقل');

  const dup = await db.get(
    `SELECT id FROM services WHERE lower(trim(title)) = lower(trim($1)) AND coalesce(phone,'') = coalesce($2,'')`,
    [title, phone || '']
  );
  if (dup) return fail(res, 409, 'فيه مزوّد بنفس الاسم والرقم — عدّل القديم بدل ما تضيف نسخة ثانية');

  let account = null;
  let ownerId = req.user.id;
  if (body.account && (body.account.phone || body.account.pin)) {
    const made = await adminAccount({
      phone: body.account.phone, pin: body.account.pin, name: title, role: 'provider',
    });
    if (made.error) return fail(res, 400, made.error);
    account = made.user;
    ownerId = made.user.id;
  }

  const svc = await db.get(
    `INSERT INTO services (owner_id, category, title, price, phone, city, area, description, unit, status)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'published')
     RETURNING *`,
    [ownerId, category, title, prices[0].price, phone, city, area || null, description || null, prices[0].unit]
  );
  for (let i = 0; i < prices.length; i += 1) {
    await db.query(
      `INSERT INTO provider_prices (service_id, title, price, unit, position) VALUES ($1,$2,$3,$4,$5)`,
      [svc.id, prices[i].title, prices[i].price, prices[i].unit, i]
    );
  }
  res.status(201).json({ provider: adminProviderJson(svc, prices), account });
}));

/* PATCH /api/admin/providers/:id — إظهار/إخفاء المزوّد أو تعديل بياناته. */
app.patch('/api/admin/providers/:id', requireAdmin, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  const body = req.body || {};
  const sets = [];
  const params = [id];
  if (body.status !== undefined) {
    const st = String(body.status);
    if (!['published', 'hidden'].includes(st)) return fail(res, 400, 'حالة المزوّد لازم تكون published أو hidden');
    params.push(st);
    sets.push(`status = $${params.length}`);
  }
  if (body.name !== undefined) {
    const t = String(body.name).trim();
    if (t.length < 2) return fail(res, 400, 'اسم المزوّد مطلوب');
    params.push(t);
    sets.push(`title = $${params.length}`);
  }
  if (body.category !== undefined) { params.push(String(body.category).trim()); sets.push(`category = $${params.length}`); }
  if (body.area !== undefined) { params.push(String(body.area).trim() || null); sets.push(`area = $${params.length}`); }
  if (body.phone !== undefined) {
    const ph = body.phone ? adminPhone(body.phone) : null;
    if (body.phone && !ph) return fail(res, 400, 'رقم الجوال لازم يكون يمني: 9 أرقام تبدأ بـ7');
    params.push(ph);
    sets.push(`phone = $${params.length}`);
  }
  if (body.description !== undefined) { params.push(String(body.description).trim() || null); sets.push(`description = $${params.length}`); }
  if (!sets.length) return fail(res, 400, 'ما فيه أي حقل للتحديث');

  const row = await db.get(
    `UPDATE services SET ${sets.join(', ')} WHERE id = $1 RETURNING *`,
    params
  );
  if (!row) return fail(res, 404, 'المزوّد غير موجود');
  const savedPrices = await db.all(
    'SELECT id, title, price, unit, position FROM provider_prices WHERE service_id = $1 ORDER BY position ASC, id ASC',
    [id]
  );
  res.json({ provider: adminProviderJson(row, savedPrices) });
}));


/* ═══════════════ ملخص الأسبوع لصاحب الصالة ═══════════════
   النص يُبنى على الخادم (مصدر واحد للحقيقة)، ويُخزَّن في owner_weekly_summary،
   فالبوابة تعرضه ككرت جاهز للإرسال، ووظيفة الأسبوع تقدر تبعت نفس النص
   عبر واتساب بزنس API لاحقاً بمجرد ضبط متغيّرات البيئة — بلا أي إعادة كتابة. */

const WEEK_DAYS_AR = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

function weekStartIso(iso) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() - d.getUTCDay()); /* الأحد بداية الأسبوع */
  return d.toISOString().slice(0, 10);
}

function arDayDate(iso) {
  const d = new Date(iso + 'T00:00:00Z');
  const day = WEEK_DAYS_AR[d.getUTCDay()];
  return `${day} ${d.getUTCDate()}/${d.getUTCMonth() + 1}`;
}

function yemenTodayIso() {
  /* اليمن UTC+3 بلا توقيت صيفي */
  return new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10);
}

async function weeklySummaryFor(hallId, weekStart) {
  const weekEnd = shiftDate(weekStart, 6);
  const nextStart = shiftDate(weekStart, 7);
  const nextEnd = shiftDate(weekStart, 13);

  const hall = await db.get('SELECT id, name, area, owner_id FROM halls WHERE id = $1', [hallId]);
  if (!hall) return null;

  const cur = await db.get(
    `SELECT COUNT(*) FILTER (WHERE status <> 'cancelled')::int AS bookings,
            COUNT(*) FILTER (WHERE status = 'confirmed')::int AS confirmed,
            COALESCE(SUM(deposit_amount) FILTER (WHERE deposit_state IN ('paid', 'sent')), 0)::int AS deposits,
            COALESCE(SUM(price) FILTER (WHERE status = 'confirmed'), 0)::int AS revenue
       FROM bookings
      WHERE hall_id = $1 AND date BETWEEN $2::date AND $3::date`,
    [hallId, weekStart, weekEnd]
  );

  const nextRows = await db.all(
    `SELECT DISTINCT to_char(date, 'YYYY-MM-DD') AS date
       FROM bookings
      WHERE hall_id = $1 AND status IN ('confirmed', 'requested')
        AND date BETWEEN $2::date AND $3::date
      ORDER BY date ASC`,
    [hallId, nextStart, nextEnd]
  );

  const owner = hall.owner_id
    ? await db.get('SELECT id, name, phone FROM users WHERE id = $1', [hall.owner_id])
    : null;

  const nextDays = nextRows.map((r) => arDayDate(r.date));
  const lines = [
    `ملخص أسبوع صالة «${hall.name}» (${arDayDate(weekStart)} – ${arDayDate(weekEnd)})`,
    `• الحجوزات: ${cur.bookings} (مؤكدة ${cur.confirmed})`,
    `• العرابين المستلمة: ${Number(cur.deposits).toLocaleString('en-US')} ريال`,
    `• الإيراد المتوقع: ${Number(cur.revenue).toLocaleString('en-US')} ريال`,
    nextDays.length
      ? `• أيام محجوزة الأسبوع القادم: ${nextDays.join('، ')}`
      : '• الأسبوع القادم فاضي — وقت مناسب لعرض خاص',
    '— مناسباتك',
  ];

  return {
    hall_id: hall.id,
    hall_name: hall.name,
    owner_id: hall.owner_id || null,
    owner_phone: owner ? owner.phone : '',
    week_start: weekStart,
    week_end: weekEnd,
    text: lines.join('\n'),
    stats: {
      bookings: cur.bookings,
      confirmed: cur.confirmed,
      deposits: Number(cur.deposits),
      revenue: Number(cur.revenue),
      next_booked_days: nextDays,
    },
  };
}

/* الإرسال: الآن «لوحة» فقط. لما تنضبط متغيّرات واتساب بزنس تنقلب تلقائياً لواتساب. */
function weeklyDeliveryMode() {
  return process.env.WHATSAPP_BUSINESS_TOKEN && process.env.WHATSAPP_PHONE_ID ? 'business' : 'panel';
}

async function deliverWeekly(text, phone) {
  const mode = weeklyDeliveryMode();
  if (mode === 'panel') return { mode, sent: false };
  const digits = String(phone || '').replace(/\D/g, '');
  const to = digits.startsWith('967') ? digits : `967${digits.replace(/^0/, '')}`;
  try {
    const r = await fetch(`https://graph.facebook.com/v20.0/${process.env.WHATSAPP_PHONE_ID}/messages`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${process.env.WHATSAPP_BUSINESS_TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'text', text: { body: text } }),
    });
    return { mode, sent: r.ok, status: r.status };
  } catch (e) {
    return { mode, sent: false, error: String((e && e.message) || e).slice(0, 120) };
  }
}

async function saveWeeklySummary(summary, mode) {
  await db.query(
    `INSERT INTO owner_weekly_summary (hall_id, owner_id, week_start, text, mode, stats)
     VALUES ($1, $2, $3::date, $4, $5, $6)
     ON CONFLICT (hall_id, week_start)
     DO UPDATE SET text = EXCLUDED.text, mode = EXCLUDED.mode, stats = EXCLUDED.stats, updated_at = now()`,
    [summary.hall_id, summary.owner_id, summary.week_start, summary.text, mode || weeklyDeliveryMode(),
      JSON.stringify(summary.stats)]
  );
}

/* GET /api/owner/weekly?hall_id= — كرت «ملخص الأسبوع» في لوحة صاحب الصالة. */
app.get('/api/owner/weekly', auth.requireAuth, asyncRoute(async (req, res) => {
  const hallId = toInt(req.query.hall_id);
  if (!hallId) return fail(res, 400, 'رقم الصالة مطلوب');
  const hall = await db.get('SELECT id, owner_id FROM halls WHERE id = $1', [hallId]);
  if (!hall) return fail(res, 404, 'الصالة غير موجودة');
  if (hall.owner_id !== req.user.id && req.user.role !== 'admin') return fail(res, 403, 'ما عندك صلاحية على هذه الصالة');

  const weekStart = weekStartIso(yemenTodayIso());
  const summary = await weeklySummaryFor(hallId, weekStart);
  if (!summary) return fail(res, 404, 'الصالة غير موجودة');
  await saveWeeklySummary(summary, 'panel');
  res.json({ summary, mode: weeklyDeliveryMode() });
}));

/* POST /api/jobs/weekly-summary — وظيفة الأحد الصباح (X-Job-Token). */
app.post('/api/jobs/weekly-summary', asyncRoute(async (req, res) => {
  const weekStart = weekStartIso(isoDate((req.query && req.query.week_start) || (req.body && req.body.week_start)) || yemenTodayIso());
  const halls = await db.all(
    `SELECT id FROM halls WHERE status = 'published' AND owner_id IS NOT NULL ORDER BY id`
  );
  const results = [];
  for (const h of halls) {
    const summary = await weeklySummaryFor(h.id, weekStart);
    if (!summary) continue;
    const delivery = await deliverWeekly(summary.text, summary.owner_phone);
    await saveWeeklySummary(summary, delivery.mode);
    results.push({
      hall_id: h.id,
      owner_id: summary.owner_id,
      mode: delivery.mode,
      sent: Boolean(delivery.sent),
      text: delivery.sent ? undefined : summary.text,
    });
  }
  res.json({ week_start: weekStart, halls: results.length, mode: weeklyDeliveryMode(), results });
}));

/* ميزات «مناسباتك» الإضافية (عروض السعر، المعاينة، الدفتر، الدعوة...) — تُركَّب قبل مسار 404.
   الراوتر يحمل مساراته كاملة (/api/...) مثل routes1c، فيُركَّب بلا بادئة. */
app.use(require('./invitation-artwork').router); /* دعوة العميل المرفوعة — تركيب الصورة في /r و/c و/e قبل extras2 */
app.use(require('./extras').router);
app.use(require('./invite').router);
app.use(require('./extras2').router);
app.use(require('./tickets').router);

app.use('/api', (_req, res) => fail(res, 404, 'المسار غير موجود'));

/* أي مسار آخر (روابط لوحات قديمة، مجسات، ملفات) يرجع 404 عامة لا تكشف شيئاً. */
app.use((_req, res) => fail(res, 404, 'المسار غير موجود'));

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  const status = err && err.status ? err.status : 500;
  if (status >= 500) console.error('[خطأ]', err && (err.stack || err.message));
  res.status(status).json({ error: status >= 500 ? 'صار خطأ في الخادم، جرّب بعد شوي' : err.message });
});


module.exports = { app };
