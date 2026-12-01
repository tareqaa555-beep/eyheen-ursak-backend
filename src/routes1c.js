'use strict';
/**
 * الدفعة 1c — ثلاثة أدوار وثلاث لوحات:
 *   admin (المنصة) | owner (صاحب صالة) | provider (مزوّد خدمة)
 *
 * يُركَّب هذا الراوتر قبل مسار 404 في app.js:
 *   app.use(require('./routes1c').router)
 *
 * المبدأ: كل مسار يحدد ملكية المورد من الجلسة لا من جسم الطلب.
 *   - admin: كل البيانات + إنشاء الحسابات وقبول الطلبات.
 *   - owner: صالاته وحجوزاتها فقط، ولا يرى مقدمي الخدمات ولا ينشئ حسابات.
 *   - provider: خدمته وطلباتها فقط.
 */
const express = require('express');
const multer = require('multer');
const crypto = require('node:crypto');
const rateLimit = require('express-rate-limit');

const db = require('./db');
const auth = require('./auth');
const avail = require('./availability');

let sharp = null;
try { sharp = require('sharp'); } catch (_) { sharp = null; }

const router = express.Router();

/* حدّ على استعلامات الانضمام العامة: تمنع تخمين الأرقام لمعرفة من قدّم طلباً. */
const applicationLimiters = {
  create: rateLimit({
    windowMs: 60 * 60 * 1000,
    limit: Number(process.env.APPLY_RATE_LIMIT || 10),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'طلبات انضمام كثيرة من هذا الجهاز. جرّب بعد ساعة' },
  }),
  status: rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: Number(process.env.APPLY_STATUS_RATE_LIMIT || 20),
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'استعلامات كثيرة. جرّب بعد ربع ساعة' },
  }),
};

const PUBLIC_BASE = String(process.env.PUBLIC_BASE_URL || 'https://eyheen-ursak-backend.onrender.com').replace(/\/+$/, '');

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const fail = (res, status, error) => res.status(status).json({ error });
const toInt = (value, fallback = null) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
};
const isoDate = (value) => {
  const s = String(value || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + 'T00:00:00Z');
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
};
function shiftDate(iso, days) {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const MAX_PHOTO_BYTES = 400 * 1024;
const MAX_PHOTOS = 12;
const MAX_UPLOAD_BYTES = 12 * 1024 * 1024;

const photoUrl = (id) => `${PUBLIC_BASE}/api/photos/${id}`;

function waLink(phone, message) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return null;
  const intl = digits.startsWith('967') ? digits : '967' + digits.replace(/^0/, '');
  return `https://wa.me/${intl}?text=${encodeURIComponent(message)}`;
}

/* ─────────────────────────── الصور: sharp + bytea ─────────────────────────── */

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
}).single('photo');

const bigJson = express.json({ limit: '12mb' });

const IMAGE_MIME = /^image\/(jpeg|jpg|png|webp)$/i;

function decodeBase64Image(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const m = text.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s);
  const b64 = m ? m[2] : text;
  const mime = m ? m[1].toLowerCase() : null;
  let buf;
  try {
    buf = Buffer.from(b64.replace(/[\r\n\s]/g, ''), 'base64');
  } catch (_) {
    return null;
  }
  if (!buf || !buf.length) return null;
  return { buffer: buf, mime: mime || sniffMime(buf) };
}

function sniffMime(buf) {
  if (buf.slice(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (buf.slice(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return 'application/octet-stream';
}

/**
 * يصغّر الصورة إلى ≤400KB. مع sharp: تصغير إلى 1600px ثم JPEG بجودة متناقصة.
 * بلا sharp: يقبل الصورة كما هي إن كانت داخل الحد، وإلا يرفضها برسالة عربية واضحة.
 */
async function prepareImage(buffer, mime) {
  const detected = sniffMime(buffer);
  const type = IMAGE_MIME.test(String(mime || '')) ? String(mime).toLowerCase() : detected;
  if (!IMAGE_MIME.test(type)) {
    const err = new Error('الصورة لازم تكون JPG أو PNG أو WEBP');
    err.status = 415;
    throw err;
  }
  if (buffer.length > MAX_UPLOAD_BYTES) {
    const err = new Error('ملف الصورة كبير جداً (الحد 12 ميجابايت قبل الضغط)');
    err.status = 413;
    throw err;
  }

  if (!sharp) {
    if (buffer.length > MAX_PHOTO_BYTES) {
      const err = new Error(`الصورة كبيرة (${Math.round(buffer.length / 1024)} كيلوبايت). الحد 400 كيلوبايت — جرّب صورة أصغر`);
      err.status = 413;
      throw err;
    }
    return { mime: type, bytes: buffer };
  }

  try {
    await sharp(buffer, { failOn: 'none' }).metadata();
  } catch (_) {
    const err = new Error('ما قدرنا نقرأ الصورة — تأكد إنها صورة JPG أو PNG سليمة');
    err.status = 415;
    throw err;
  }

  // كاميرات الجوال تعطي 3000-4000px. أول محاولة (1600/78) تكفي عادةً،
  // وكل محاولة إضافية تعني ثانية انتظار على معالج Render الضعيف — فالأزواج قليلة ومتدرجة.
  const steps = [[1600, 78], [1280, 70], [1024, 64], [860, 58], [720, 50]];
  let last = null;
  for (const [width, quality] of steps) {
    const out = await sharp(buffer, { failOn: 'none' })
      .rotate()
      .resize({ width, height: width, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality, mozjpeg: true, progressive: true })
      .toBuffer();
    last = out;
    if (out.length <= MAX_PHOTO_BYTES) return { mime: 'image/jpeg', bytes: out };
  }
  const err = new Error(`الصورة كبيرة (${Math.round((last ? last.length : buffer.length) / 1024)} كيلوبايت) بعد الضغط. الحد 400 كيلوبايت`);
  err.status = 413;
  throw err;
}

async function readUpload(req) {
  if (req.file && req.file.buffer) {
    return prepareImage(req.file.buffer, req.file.mimetype);
  }
  const body = req.body || {};
  const raw = body.data_url || body.dataUrl || body.base64 || body.photo || body.image || '';
  const decoded = decodeBase64Image(raw);
  if (!decoded) {
    const err = new Error('ما وصلت صورة صالحة — أرسل multipart بحقل photo أو JSON فيه data_url');
    err.status = 400;
    throw err;
  }
  return prepareImage(decoded.buffer, decoded.mime);
}

/** يحدد المورد (صالة أو مزوّد) ويتحقق من ملكيته. */
async function resolveTarget(kind, id, user) {
  if (kind === 'hall') {
    const hall = await db.get('SELECT id, owner_id, name FROM halls WHERE id = $1', [id]);
    if (!hall) return { error: [404, 'الصالة غير موجودة'] };
    if (!(user.role === 'admin' || hall.owner_id === user.id)) return { error: [403, 'ما عندك صلاحية على هذه الصالة'] };
    return { row: hall };
  }
  const svc = await db.get('SELECT id, owner_id, title FROM services WHERE id = $1', [id]);
  if (!svc) return { error: [404, 'مقدم الخدمة غير موجود'] };
  if (!(user.role === 'admin' || svc.owner_id === user.id)) return { error: [403, 'ما عندك صلاحية على هذا المزوّد'] };
  return { row: svc };
}

function photoJson(row) {
  return {
    id: row.id,
    url: photoUrl(row.id),
    position: row.position,
    is_cover: Boolean(row.is_cover),
    mime: row.mime,
    bytes: row.size === undefined ? undefined : Number(row.size),
    created_at: row.created_at,
  };
}

async function listPhotos(kind, refId) {
  const rows = await db.all(
    `SELECT id, mime, position, is_cover, created_at, octet_length(bytes) AS size
       FROM photos WHERE kind = $1 AND ref_id = $2 ORDER BY position ASC, id ASC`,
    [kind, refId]
  );
  return rows.map(photoJson);
}

async function setCover(kind, refId, photoId) {
  await db.query('UPDATE photos SET is_cover = (id = $3) WHERE kind = $1 AND ref_id = $2', [kind, refId, photoId]);
  if (kind === 'hall') {
    const cover = await db.get('SELECT id FROM photos WHERE kind = $1 AND ref_id = $2 AND is_cover LIMIT 1', [kind, refId]);
    await db.query('UPDATE halls SET cover_url = $2 WHERE id = $1', [refId, cover ? photoUrl(cover.id) : null]);
  }
}

async function addPhoto(kind, refId, req) {
  const count = await db.get('SELECT COUNT(*)::int AS n FROM photos WHERE kind = $1 AND ref_id = $2', [kind, refId]);
  if (count.n >= MAX_PHOTOS) {
    const err = new Error(`أقصى شيء ${MAX_PHOTOS} صورة، احذف صورة قديمة أول`);
    err.status = 409;
    throw err;
  }
  const img = await readUpload(req);
  const isFirst = count.n === 0;
  const row = await db.get(
    `INSERT INTO photos (kind, ref_id, mime, bytes, position, is_cover)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, mime, position, is_cover, created_at, octet_length(bytes) AS size`,
    [kind, refId, img.mime, img.bytes, count.n, isFirst]
  );
  if (isFirst) await setCover(kind, refId, row.id);
  return row;
}

/* GET /api/photos/:id — صور من قاعدة البيانات بترويسات تخزين مؤقت طويلة. */
router.get('/api/photos/:id', asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return fail(res, 400, 'رقم الصورة غير صحيح');
  const row = await db.get('SELECT id, mime, bytes FROM photos WHERE id = $1', [id]);
  if (!row || !row.bytes) return fail(res, 404, 'الصورة غير موجودة');
  const buf = Buffer.isBuffer(row.bytes) ? row.bytes : Buffer.from(row.bytes);
  const etag = `"p${row.id}-${buf.length}"`;
  res.setHeader('Content-Type', row.mime || 'image/jpeg');
  res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  res.setHeader('ETag', etag);
  res.setHeader('Vary', 'Accept-Encoding');
  if (req.get('if-none-match') === etag) return res.status(304).end();
  return res.end(buf);
}));

/* فحص الملكية قبل قراءة جسم الطلب: لا نعالج أي صورة قبل التأكد أن الطالب يملك المورد. */
const requireTargetOwner = (kind) => asyncRoute(async (req, res, next) => {
  const id = toInt(req.params.id);
  if (!id) return fail(res, 400, 'الرقم غير صحيح');
  const target = await resolveTarget(kind, id, req.user);
  if (target.error) return fail(res, target.error[0], target.error[1]);
  req.photoTarget = target.row;
  return next();
});

/* رفع صور الصالات والمزوّدين: multipart (حقل photo) أو JSON فيه data_url/base64. */
async function photoRoutes(kind, base) {
  router.get(`${base}/:id/photos`, asyncRoute(async (req, res) => {
    const id = toInt(req.params.id);
    if (!id) return fail(res, 400, 'الرقم غير صحيح');
    const photos = await listPhotos(kind, id);
    res.json({ [kind === 'hall' ? 'hall_id' : 'provider_id']: id, photos, count: photos.length, max: MAX_PHOTOS });
  }));

  router.post(
    `${base}/:id/photos`,
    auth.requireAuth,
    requireTargetOwner(kind),
    bigJson,
    (req, res, next) => upload(req, res, (err) => {
      if (!err) return next();
      const message = err.code === 'LIMIT_FILE_SIZE'
        ? 'ملف الصورة كبير جداً (الحد 12 ميجابايت)'
        : 'تعذّر قراءة الملف المرفوع';
      return fail(res, err.code === 'LIMIT_FILE_SIZE' ? 413 : 400, message);
    }),
    asyncRoute(async (req, res) => {
      const id = toInt(req.params.id);
      const target = await resolveTarget(kind, id, req.user);
      if (target.error) return fail(res, target.error[0], target.error[1]);
      try {
        const created = await addPhoto(kind, id, req);
        const photos = await listPhotos(kind, id);
        res.status(201).json({ photo: photoJson(created), photos, count: photos.length, max: MAX_PHOTOS });
      } catch (err) {
        if (err.status) return fail(res, err.status, err.message);
        throw err;
      }
    })
  );

  router.patch(`${base}/:id/photos/reorder`, auth.requireAuth, asyncRoute(async (req, res) => {
    const id = toInt(req.params.id);
    const target = await resolveTarget(kind, id, req.user);
    if (target.error) return fail(res, target.error[0], target.error[1]);
    const order = Array.isArray((req.body || {}).order) ? req.body.order.map(toInt).filter(Boolean) : [];
    if (!order.length) return fail(res, 400, 'أرسل ترتيب الصور');
    await db.tx(async (client) => {
      for (let i = 0; i < order.length; i += 1) {
        await client.query('UPDATE photos SET position = $3 WHERE id = $1 AND kind = $4 AND ref_id = $2', [
          order[i], id, i, kind,
        ]);
      }
    });
    const photos = await listPhotos(kind, id);
    res.json({ ok: true, photos, count: photos.length, max: MAX_PHOTOS });
  }));

  router.patch(`${base}/:id/photos/:pid/cover`, auth.requireAuth, asyncRoute(async (req, res) => {
    const id = toInt(req.params.id);
    const pid = toInt(req.params.pid);
    const target = await resolveTarget(kind, id, req.user);
    if (target.error) return fail(res, target.error[0], target.error[1]);
    const photo = await db.get('SELECT id FROM photos WHERE id = $1 AND kind = $2 AND ref_id = $3', [pid, kind, id]);
    if (!photo) return fail(res, 404, 'الصورة غير موجودة');
    await setCover(kind, id, pid);
    const photos = await listPhotos(kind, id);
    res.json({ ok: true, cover_id: pid, photos, count: photos.length, max: MAX_PHOTOS });
  }));

  router.delete(`${base}/:id/photos/:pid`, auth.requireAuth, asyncRoute(async (req, res) => {
    const id = toInt(req.params.id);
    const pid = toInt(req.params.pid);
    const target = await resolveTarget(kind, id, req.user);
    if (target.error) return fail(res, target.error[0], target.error[1]);
    const removed = await db.get(
      'DELETE FROM photos WHERE id = $1 AND kind = $2 AND ref_id = $3 RETURNING id, is_cover',
      [pid, kind, id]
    );
    if (!removed) return fail(res, 404, 'الصورة غير موجودة');
    if (removed.is_cover) {
      const next = await db.get(
        'SELECT id FROM photos WHERE kind = $1 AND ref_id = $2 ORDER BY position ASC, id ASC LIMIT 1',
        [kind, id]
      );
      if (next) await setCover(kind, id, next.id);
      else if (kind === 'hall') await db.query('UPDATE halls SET cover_url = NULL WHERE id = $1', [id]);
    }
    const photos = await listPhotos(kind, id);
    res.json({ ok: true, photos, count: photos.length, max: MAX_PHOTOS });
  }));
}

photoRoutes('hall', '/api/halls');
photoRoutes('provider', '/api/providers');

/* ─────────────────────────── مقدم خدمات: JSON ─────────────────────────── */

function priceJson(row) {
  return { id: row.id, title: row.title, price: Number(row.price), unit: row.unit, position: row.position };
}

async function providerJson(row, { withPrices = true } = {}) {
  if (!row) return null;
  const photos = await listPhotos('provider', row.id);
  const prices = withPrices
    ? (await db.all('SELECT id, title, price, unit, position FROM provider_prices WHERE service_id = $1 ORDER BY position ASC, id ASC', [row.id])).map(priceJson)
    : [];
  return {
    id: row.id,
    owner_id: row.owner_id,
    owner_name: row.owner_name || null,
    title: row.title,
    category: row.category,
    city: row.city,
    area: row.area,
    description: row.description,
    phone: row.phone,
    unit: row.unit,
    price: Number(row.price || 0),
    deposit_amount: Number(row.deposit_amount || 0),
    status: row.status,
    rating: Number(row.rating || 0),
    image_url: photos.length ? photos.find((p) => p.is_cover).url || photos[0].url : row.image_url,
    photos,
    photo_count: photos.length,
    prices,
    views: row.views === undefined ? undefined : Number(row.views),
    created_at: row.created_at,
  };
}

const SERVICE_SELECT = `s.*, u.name AS owner_name`;

/** خدمة المزوّد الحالي: من الجلسة فقط، مع إمكانية تحديد service_id بشرط الملكية. */
async function mineOrAdmin(user, wantedId) {
  if (wantedId) {
    const row = await db.get(`SELECT ${SERVICE_SELECT} FROM services s LEFT JOIN users u ON u.id = s.owner_id WHERE s.id = $1`, [wantedId]);
    if (!row) return { error: [404, 'مقدم الخدمة غير موجود'] };
    if (row.owner_id !== user.id && user.role !== 'admin') return { error: [403, 'ما عندك صلاحية على هذا المزوّد'] };
    return { row };
  }
  const row = await db.get(`SELECT ${SERVICE_SELECT} FROM services s LEFT JOIN users u ON u.id = s.owner_id WHERE s.owner_id = $1 ORDER BY s.id ASC LIMIT 1`, [user.id]);
  if (!row) return { error: [404, 'ما فيه خدمة مرتبطة بحسابك — تواصل مع الإدارة'] };
  return { row };
}

const providerOnly = [auth.requireAuth, auth.requireRole('provider', 'admin')];

/* ─────────────────────────── مقدمو الخدمة: عام ─────────────────────────── */

router.get('/api/providers', asyncRoute(async (req, res) => {
  const q = req.query || {};
  const where = [`s.status = 'published'`];
  const params = [];
  if (q.category) { params.push(String(q.category)); where.push(`s.category = $${params.length}`); }
  if (q.city) { params.push(String(q.city)); where.push(`s.city = $${params.length}`); }
  if (q.area) { params.push(String(q.area)); where.push(`s.area = $${params.length}`); }
  if (q.q) {
    params.push(`%${String(q.q).trim()}%`);
    where.push(`(s.title ILIKE $${params.length} OR s.category ILIKE $${params.length})`);
  }
  const rows = await db.all(
    `SELECT ${SERVICE_SELECT} FROM services s LEFT JOIN users u ON u.id = s.owner_id
      WHERE ${where.join(' AND ')} ORDER BY s.rating DESC, s.id ASC LIMIT 200`,
    params
  );
  const providers = [];
  for (const row of rows) providers.push(await providerJson(row, { withPrices: false }));
  res.json({ providers, count: providers.length });
}));

router.get('/api/providers/:id', auth.authOptional, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return fail(res, 400, 'رقم المزوّد غير صحيح');
  const row = await db.get(`SELECT ${SERVICE_SELECT} FROM services s LEFT JOIN users u ON u.id = s.owner_id WHERE s.id = $1`, [id]);
  if (!row) return fail(res, 404, 'مقدم الخدمة غير موجود');
  const isMine = req.user && (req.user.role === 'admin' || row.owner_id === req.user.id);
  if (row.status !== 'published' && !isMine) return fail(res, 404, 'مقدم الخدمة غير متاح حالياً');
  // عدّاد مشاهدات: صف واحد لكل زائر في اليوم (لا يزيد بالتحميل المتكرر).
  const visitor = String((req.user && req.user.id) || req.get('x-forwarded-for') || req.ip || 'anon').slice(0, 60);
  await db.query(
    `INSERT INTO service_views (service_id, day, visitor) VALUES ($1, CURRENT_DATE, $2) ON CONFLICT DO NOTHING`,
    [id, visitor]
  ).catch(() => {});
  const ratings = await db.all(
    `SELECT r.id, r.stars, r.comment, r.reply, r.created_at, u.name AS user_name
       FROM service_ratings r JOIN users u ON u.id = r.user_id
      WHERE r.service_id = $1 ORDER BY r.created_at DESC LIMIT 50`,
    [id]
  );
  res.json({ provider: await providerJson(row), ratings });
}));

/* ─────────────────────────── لوحة المزوّد ─────────────────────────── */

router.get('/api/provider/me', providerOnly, asyncRoute(async (req, res) => {
  const found = await mineOrAdmin(req.user, toInt(req.query.service_id));
  if (found.error) return fail(res, found.error[0], found.error[1]);
  res.json({ provider: await providerJson(found.row) });
}));

router.patch('/api/provider/me', providerOnly, asyncRoute(async (req, res) => {
  const found = await mineOrAdmin(req.user, toInt((req.body || {}).service_id || req.query.service_id));
  if (found.error) return fail(res, found.error[0], found.error[1]);
  const body = req.body || {};
  const sets = [];
  const params = [found.row.id];
  const str = (v, max) => String(v).trim().slice(0, max);
  if (body.title !== undefined) { params.push(str(body.title, 120)); sets.push(`title = $${params.length}`); }
  if (body.category !== undefined) { params.push(str(body.category, 60)); sets.push(`category = $${params.length}`); }
  if (body.city !== undefined) { params.push(str(body.city, 60)); sets.push(`city = $${params.length}`); }
  if (body.area !== undefined) { params.push(str(body.area, 80)); sets.push(`area = $${params.length}`); }
  if (body.description !== undefined) { params.push(str(body.description, 1200)); sets.push(`description = $${params.length}`); }
  if (body.phone !== undefined) { params.push(auth.normalizePhone(body.phone)); sets.push(`phone = $${params.length}`); }
  if (body.price !== undefined) { params.push(Math.max(0, toInt(body.price, 0))); sets.push(`price = $${params.length}`); }
  if (body.unit !== undefined) { params.push(str(body.unit, 40)); sets.push(`unit = $${params.length}`); }
  if (body.deposit_amount !== undefined) {
    params.push(Math.max(0, toInt(body.deposit_amount, 0)));
    sets.push(`deposit_amount = $${params.length}`);
  }
  // المزوّد لا يغيّر حالته بنفسه — القبول والظهور بيد المدير فقط.
  if (req.user.role === 'admin' && body.status !== undefined) {
    if (!['pending', 'published', 'hidden', 'rejected'].includes(String(body.status))) {
      return fail(res, 400, 'حالة غير صحيحة');
    }
    params.push(String(body.status));
    sets.push(`status = $${params.length}`);
  }
  if (!sets.length) return fail(res, 400, 'ما فيه أي حقل للتحديث');
  sets.push('updated_at = now()');
  const row = await db.get(
    `UPDATE services SET ${sets.join(', ')} WHERE id = $1 RETURNING *`,
    params
  );
  res.json({ provider: await providerJson(row) });
}));

/* قائمة الأسعار */
router.get('/api/provider/prices', providerOnly, asyncRoute(async (req, res) => {
  const found = await mineOrAdmin(req.user, toInt(req.query.service_id));
  if (found.error) return fail(res, found.error[0], found.error[1]);
  const rows = await db.all('SELECT id, title, price, unit, position FROM provider_prices WHERE service_id = $1 ORDER BY position ASC, id ASC', [found.row.id]);
  res.json({ prices: rows.map(priceJson), count: rows.length });
}));

router.post('/api/provider/prices', providerOnly, asyncRoute(async (req, res) => {
  const found = await mineOrAdmin(req.user, toInt((req.body || {}).service_id));
  if (found.error) return fail(res, found.error[0], found.error[1]);
  const body = req.body || {};
  const title = String(body.title || '').trim().slice(0, 120);
  if (!title) return fail(res, 400, 'اكتب اسم البند');
  const price = Math.max(0, toInt(body.price, 0));
  const unit = String(body.unit || '').trim().slice(0, 40) || null;
  const max = await db.get('SELECT COALESCE(MAX(position), -1) AS p FROM provider_prices WHERE service_id = $1', [found.row.id]);
  const row = await db.get(
    'INSERT INTO provider_prices (service_id, title, price, unit, position) VALUES ($1,$2,$3,$4,$5) RETURNING id, title, price, unit, position',
    [found.row.id, title, price, unit, Number(max.p) + 1]
  );
  res.status(201).json({ price: priceJson(row) });
}));

router.patch('/api/provider/prices/:id', providerOnly, asyncRoute(async (req, res) => {
  const pid = toInt(req.params.id);
  const row = await db.get(
    `SELECT pp.* FROM provider_prices pp JOIN services s ON s.id = pp.service_id WHERE pp.id = $1`,
    [pid]
  );
  if (!row) return fail(res, 404, 'البند غير موجود');
  const svc = await db.get('SELECT owner_id FROM services WHERE id = $1', [row.service_id]);
  if (req.user.role !== 'admin' && svc.owner_id !== req.user.id) return fail(res, 403, 'ما عندك صلاحية على هذا البند');
  const body = req.body || {};
  const out = await db.get(
    `UPDATE provider_prices SET title = COALESCE($2, title), price = COALESCE($3, price), unit = COALESCE($4, unit)
      WHERE id = $1 RETURNING id, title, price, unit, position`,
    [
      pid,
      body.title === undefined ? null : String(body.title).trim().slice(0, 120),
      body.price === undefined ? null : Math.max(0, toInt(body.price, 0)),
      body.unit === undefined ? null : String(body.unit).trim().slice(0, 40),
    ]
  );
  res.json({ price: priceJson(out) });
}));

router.delete('/api/provider/prices/:id', providerOnly, asyncRoute(async (req, res) => {
  const pid = toInt(req.params.id);
  const row = await db.get('SELECT pp.id, s.owner_id FROM provider_prices pp JOIN services s ON s.id = pp.service_id WHERE pp.id = $1', [pid]);
  if (!row) return fail(res, 404, 'البند غير موجود');
  if (req.user.role !== 'admin' && row.owner_id !== req.user.id) return fail(res, 403, 'ما عندك صلاحية على هذا البند');
  await db.query('DELETE FROM provider_prices WHERE id = $1', [pid]);
  res.json({ ok: true });
}));

/* تقويم التوفر */
async function providerDates(serviceId, from, to) {
  const blocked = await db.all(
    `SELECT to_char(date,'YYYY-MM-DD') AS date, slot, state FROM provider_dates
      WHERE service_id = $1 AND date BETWEEN $2::date AND $3::date`,
    [serviceId, from, to]
  );
  const busy = await db.all(
    `SELECT to_char(date,'YYYY-MM-DD') AS date, slot, status FROM service_requests
      WHERE service_id = $1 AND date BETWEEN $2::date AND $3::date AND status IN ('requested','confirmed')`,
    [serviceId, from, to]
  );
  return avail.expandDates(avail.buildSlotMap(blocked, busy), from, to);
}

router.get('/api/provider/dates', providerOnly, asyncRoute(async (req, res) => {
  const found = await mineOrAdmin(req.user, toInt(req.query.service_id));
  if (found.error) return fail(res, found.error[0], found.error[1]);
  const today = new Date().toISOString().slice(0, 10);
  const from = isoDate(req.query.from) || today;
  const to = isoDate(req.query.to) || shiftDate(from, 90);
  const cal = await providerDates(found.row.id, from, to);
  res.json({ service_id: found.row.id, from, to, dates: cal.dates, days: cal.days, free: cal.free, free_count: cal.free_count });
}));

router.post('/api/provider/dates', providerOnly, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const found = await mineOrAdmin(req.user, toInt(body.service_id));
  if (found.error) return fail(res, found.error[0], found.error[1]);
  const state = String(body.state || 'available');
  const slot = String(body.slot || 'full');
  if (!['available', 'hold', 'booked'].includes(state)) return fail(res, 400, 'حالة اليوم غير صحيحة');
  if (!['morning', 'evening', 'full'].includes(slot)) return fail(res, 400, 'الفترة غير صحيحة');
  const list = Array.isArray(body.dates) ? body.dates : [body.date];
  const clean = list.map(isoDate).filter(Boolean);
  if (!clean.length) return fail(res, 400, 'أرسل تاريخاً صحيحاً');
  let skipped = 0;
  for (const date of clean) {
    if (state === 'available') {
      const confirmed = await db.all(
        `SELECT slot FROM service_requests WHERE service_id = $1 AND date = $2::date AND status = 'confirmed'`,
        [found.row.id, date]
      );
      if (confirmed.some((r) => avail.covers(r.slot || 'full', slot))) { skipped += 1; continue; }
      await db.query(
        `DELETE FROM provider_dates WHERE service_id = $1 AND date = $2 AND (slot = $3 OR $3 = 'full' OR slot = 'full')`,
        [found.row.id, date, slot]
      );
    } else {
      await db.query(
        `INSERT INTO provider_dates (service_id, date, slot, state) VALUES ($1,$2,$3,$4)
         ON CONFLICT (service_id, date, slot) DO UPDATE SET state = EXCLUDED.state`,
        [found.row.id, date, slot, state]
      );
    }
  }
  const updated = await providerDates(found.row.id, clean.slice().sort()[0], clean.slice().sort().slice(-1)[0]);
  res.json({ ok: true, updated: clean.length, skipped, dates: updated.dates, days: updated.days });
}));

/* طلبات الخدمة الواردة */
const REQUEST_SELECT = `
  SELECT r.*, to_char(r.date,'YYYY-MM-DD') AS date_text, s.title AS service_title, u.name AS customer_name, u.phone AS customer_phone
    FROM service_requests r
    JOIN services s ON s.id = r.service_id
    JOIN users u ON u.id = r.customer_id`;

function requestJson(row) {
  return {
    id: row.id,
    service_id: row.service_id,
    service_title: row.service_title,
    customer_id: row.customer_id,
    customer_name: row.customer_name,
    customer_phone: row.customer_phone,
    date: row.date_text,
    slot: row.slot,
    guests: row.guests,
    note: row.note,
    status: row.status,
    price: row.price,
    deposit_state: row.deposit_state,
    deposit_amount: Number(row.deposit_amount || 0),
    deposit_ref: row.deposit_ref,
    created_at: row.created_at,
    wa_link: waLink(row.customer_phone, `مرحباً ${row.customer_name || ''}، بخصوص طلبك في ${row.service_title || ''} يوم ${row.date_text}`),
  };
}

router.get('/api/provider/requests', providerOnly, asyncRoute(async (req, res) => {
  const found = await mineOrAdmin(req.user, toInt(req.query.service_id));
  if (found.error) return fail(res, found.error[0], found.error[1]);
  const status = String(req.query.status || '').trim();
  const params = [found.row.id];
  let extra = '';
  if (['requested', 'confirmed', 'rejected', 'cancelled'].includes(status)) {
    params.push(status);
    extra = ` AND r.status = $${params.length}`;
  }
  const rows = await db.all(`${REQUEST_SELECT} WHERE r.service_id = $1${extra} ORDER BY r.created_at DESC LIMIT 200`, params);
  res.json({ requests: rows.map(requestJson), count: rows.length });
}));

const DEPOSIT = {
  none: [],
  // العربون يُقبض نقداً أحياناً، فيسجّل المزوّد/المدير «paid» مباشرة من due.
  due: ['sent', 'paid'],
  sent: ['paid', 'refunded'],
  paid: ['refunded'],
  refunded: [],
};

/** آلة حالة العربون لمقدم الخدمة — نفس منطق الصالات. */
router.patch('/api/provider/requests/:id', providerOnly, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  const body = req.body || {};
  const row = await db.get(
    `SELECT r.*, s.owner_id, s.title AS service_title, u.name AS customer_name, u.phone AS customer_phone
       FROM service_requests r JOIN services s ON s.id = r.service_id JOIN users u ON u.id = r.customer_id
      WHERE r.id = $1`,
    [id]
  );
  if (!row) return fail(res, 404, 'الطلب غير موجود');
  if (req.user.role !== 'admin' && row.owner_id !== req.user.id) return fail(res, 403, 'ما عندك صلاحية على هذا الطلب');

  const action = String(body.action || body.status || '').trim();

  if (action === 'confirm' || action === 'confirmed') {
    if (row.deposit_amount > 0 && row.deposit_state !== 'paid') {
      return fail(res, 409, 'ما نقدر نأكد الطلب قبل استلام العربون — سجّل استلامه أول');
    }
    const clash = await db.get(
      `SELECT id FROM service_requests WHERE service_id = $1 AND date = $2 AND status IN ('requested','confirmed') AND id <> $3
         AND (slot = 'full' OR $4 = 'full' OR slot = $4)`,
      [row.service_id, row.date, id, row.slot]
    );
    if (clash) return fail(res, 409, row.slot === 'full' ? avail.MSG.FULL : avail.MSG.SLOT);
    const out = await db.get(
      `UPDATE service_requests SET status = 'confirmed', updated_at = now() WHERE id = $1 RETURNING *`,
      [id]
    );
    await avail.lockSlot(db, { datesTable: 'provider_dates', idColumn: 'service_id', id: row.service_id, date: row.date, slot: row.slot });
    const mapped = await db.get(`${REQUEST_SELECT} WHERE r.id = $1`, [out.id]);
    return res.json({ request: requestJson(mapped) });
  }

  if (action === 'reject' || action === 'rejected') {
    const reason = String(body.reason || '').trim().slice(0, 300);
    await db.query(
      `UPDATE service_requests SET status = 'rejected', note = COALESCE(NULLIF($2,''), note), updated_at = now() WHERE id = $1`,
      [id, reason]
    );
    const mapped = await db.get(`${REQUEST_SELECT} WHERE r.id = $1`, [id]);
    return res.json({ request: requestJson(mapped) });
  }

  if (action === 'deposit') {
    const target = String(body.deposit_state || '').trim();
    const current = row.deposit_state || 'none';
    if (!Object.prototype.hasOwnProperty.call(DEPOSIT, target)) return fail(res, 400, 'حالة عربون غير صحيحة');
    if (!DEPOSIT[current].includes(target)) {
      return fail(res, 409, `ما يصير ننقل العربون من ${current} إلى ${target}`);
    }
    if (target === 'paid' || target === 'refunded') {
      // العميل يعلن التحويل، والمزوّد/المدير يؤكد الاستلام أو الإرجاع.
      if (req.user.role === 'customer') return fail(res, 403, 'تأكيد العربون من صلاحية المزوّد');
    }
    await db.query(
      `UPDATE service_requests SET deposit_state = $2, deposit_ref = COALESCE($3, deposit_ref), deposit_at = now(), updated_at = now()
        WHERE id = $1`,
      [id, target, body.ref ? String(body.ref).slice(0, 60) : null]
    );
    if (target === 'refunded') {
      await db.query(`UPDATE service_requests SET status = 'cancelled', updated_at = now() WHERE id = $1`, [id]);
    }
    const mapped = await db.get(`${REQUEST_SELECT} WHERE r.id = $1`, [id]);
    return res.json({ request: requestJson(mapped) });
  }

  return fail(res, 400, 'حدّد الإجراء: confirm | reject | deposit');
}));

/* تقييمات المزوّد + الردّ */
router.get('/api/provider/ratings', providerOnly, asyncRoute(async (req, res) => {
  const found = await mineOrAdmin(req.user, toInt(req.query.service_id));
  if (found.error) return fail(res, found.error[0], found.error[1]);
  const rows = await db.all(
    `SELECT r.id, r.stars, r.comment, r.reply, r.replied_at, r.created_at, u.name AS user_name
       FROM service_ratings r JOIN users u ON u.id = r.user_id
      WHERE r.service_id = $1 ORDER BY r.created_at DESC LIMIT 100`,
    [found.row.id]
  );
  res.json({ ratings: rows, count: rows.length });
}));

router.post('/api/provider/ratings/:id/reply', providerOnly, asyncRoute(async (req, res) => {
  const rid = toInt(req.params.id);
  const reply = String((req.body || {}).reply || '').trim().slice(0, 600);
  if (!reply) return fail(res, 400, 'اكتب الردّ');
  const row = await db.get(
    `SELECT r.id, s.owner_id FROM service_ratings r JOIN services s ON s.id = r.service_id WHERE r.id = $1`,
    [rid]
  );
  if (!row) return fail(res, 404, 'التقييم غير موجود');
  if (req.user.role !== 'admin' && row.owner_id !== req.user.id) return fail(res, 403, 'ما عندك صلاحية على هذا التقييم');
  const out = await db.get(
    `UPDATE service_ratings SET reply = $2, replied_at = now() WHERE id = $1 RETURNING id, stars, comment, reply, replied_at`,
    [rid, reply]
  );
  res.json({ rating: out });
}));

/* مقاييس المزوّد */
router.get('/api/provider/metrics', providerOnly, asyncRoute(async (req, res) => {
  const found = await mineOrAdmin(req.user, toInt(req.query.service_id));
  if (found.error) return fail(res, found.error[0], found.error[1]);
  const sid = found.row.id;
  const views = await db.get('SELECT COUNT(*)::int AS total FROM service_views WHERE service_id = $1', [sid]);
  const last30 = await db.get(
    `SELECT COUNT(*)::int AS total FROM service_views WHERE service_id = $1 AND day >= CURRENT_DATE - 30`,
    [sid]
  );
  const counts = await db.get(
    `SELECT
       COUNT(*)::int AS requests,
       COUNT(*) FILTER (WHERE status = 'confirmed')::int AS confirmed,
       COUNT(*) FILTER (WHERE status = 'rejected')::int AS rejected,
       COALESCE(SUM(price) FILTER (WHERE status = 'confirmed'), 0)::int AS value
     FROM service_requests WHERE service_id = $1`,
    [sid]
  );
  const rating = await db.get(
    'SELECT COALESCE(AVG(stars), 0)::numeric(2,1) AS avg, COUNT(*)::int AS n FROM service_ratings WHERE service_id = $1',
    [sid]
  );
  res.json({
    service_id: sid,
    views: views.total,
    views_30d: last30.total,
    requests: counts.requests,
    confirmed: counts.confirmed,
    rejected: counts.rejected,
    confirmed_value: counts.value,
    rating: Number(rating.avg),
    ratings_count: rating.n,
    ratio: counts.requests ? Math.round((counts.confirmed / counts.requests) * 100) : 0,
  });
}));

/* ─────────────────────────── طلبات العملاء على الخدمات ─────────────────────────── */

/* طلب خدمة جديد: من حساب عميل (أو المدير) فقط — حساب مقدم الخدمة ما يطلب من نفسه. */
router.post('/api/providers/:id/requests', auth.requireAuth, auth.requireRole('customer', 'owner', 'admin'), asyncRoute(async (req, res) => {
  const sid = toInt(req.params.id);
  const body = req.body || {};
  const svc = await db.get('SELECT id, owner_id, title, deposit_amount, status, price FROM services WHERE id = $1', [sid]);
  if (!svc) return fail(res, 404, 'مقدم الخدمة غير موجود');
  if (svc.status !== 'published') return fail(res, 409, 'مقدم الخدمة غير متاح للحجز حالياً');
  const date = isoDate(body.date);
  if (!date) return fail(res, 400, 'اختر تاريخاً صحيحاً');
  const slot = ['morning', 'evening', 'full'].includes(String(body.slot)) ? String(body.slot) : 'full';
  const guests = toInt(body.guests, null);
  const note = String(body.note || '').trim().slice(0, 500) || null;

  const busy = await avail.checkAvailability(db, {
    datesTable: 'provider_dates', idColumn: 'service_id', id: sid,
    bookingsTable: 'service_requests', bookingIdColumn: 'service_id', date, slot,
  });
  if (busy) return fail(res, 409, busy.conflict);

  const deposit = Number(svc.deposit_amount || 0);
  const row = await db.get(
    `INSERT INTO service_requests (service_id, customer_id, date, slot, guests, note, status, price, deposit_state, deposit_amount)
     VALUES ($1,$2,$3,$4,$5,$6,'requested',$7,$8,$9) RETURNING id`,
    [sid, req.user.id, date, slot, guests, note, Number(svc.price || 0), deposit > 0 ? 'due' : 'none', deposit]
  );
  const mapped = await db.get(`${REQUEST_SELECT} WHERE r.id = $1`, [row.id]);
  res.status(201).json({ request: requestJson(mapped) });
}));

router.get('/api/requests/mine', auth.requireAuth, asyncRoute(async (req, res) => {
  const rows = await db.all(`${REQUEST_SELECT} WHERE r.customer_id = $1 ORDER BY r.created_at DESC LIMIT 100`, [req.user.id]);
  res.json({ requests: rows.map(requestJson), count: rows.length });
}));

router.post('/api/requests/:id/deposit', auth.requireAuth, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  const row = await db.get(
    `SELECT r.*, s.owner_id FROM service_requests r JOIN services s ON s.id = r.service_id WHERE r.id = $1`,
    [id]
  );
  if (!row) return fail(res, 404, 'الطلب غير موجود');
  const isCustomer = row.customer_id === req.user.id;
  const isProvider = row.owner_id === req.user.id;
  if (!isCustomer && !isProvider && req.user.role !== 'admin') return fail(res, 403, 'ما عندك صلاحية على هذا الطلب');
  const target = String((req.body || {}).deposit_state || (req.body || {}).action || '').trim();
  if (!Object.prototype.hasOwnProperty.call(DEPOSIT, target)) return fail(res, 400, 'حالة عربون غير صحيحة');
  if (!DEPOSIT[row.deposit_state || 'none'].includes(target)) {
    return fail(res, 409, `ما يصير ننقل العربون من ${row.deposit_state} إلى ${target}`);
  }
  if (target === 'sent' && !isCustomer && req.user.role !== 'admin') return fail(res, 403, 'إعلان التحويل من العميل');
  if ((target === 'paid' || target === 'refunded') && isCustomer && req.user.role !== 'admin') {
    return fail(res, 403, 'تأكيد العربون من صلاحية مقدم الخدمة');
  }
  await db.query(
    `UPDATE service_requests SET deposit_state = $2, deposit_ref = COALESCE($3, deposit_ref), deposit_at = now(), updated_at = now() WHERE id = $1`,
    [id, target, (req.body || {}).ref ? String(req.body.ref).slice(0, 60) : null]
  );
  if (target === 'refunded') await db.query(`UPDATE service_requests SET status = 'cancelled', updated_at = now() WHERE id = $1`, [id]);
  const mapped = await db.get(`${REQUEST_SELECT} WHERE r.id = $1`, [id]);
  res.json({ request: requestJson(mapped) });
}));

router.post('/api/providers/:id/ratings', auth.requireAuth, asyncRoute(async (req, res) => {
  const sid = toInt(req.params.id);
  const body = req.body || {};
  const stars = toInt(body.stars, null);
  if (!stars || stars < 1 || stars > 5) return fail(res, 400, 'عدد النجوم من 1 إلى 5');
  const svc = await db.get('SELECT id FROM services WHERE id = $1', [sid]);
  if (!svc) return fail(res, 404, 'مقدم الخدمة غير موجود');
  const comment = String(body.comment || '').trim().slice(0, 600) || null;
  const row = await db.get(
    `INSERT INTO service_ratings (service_id, user_id, stars, comment) VALUES ($1,$2,$3,$4)
     ON CONFLICT (service_id, user_id) DO UPDATE SET stars = EXCLUDED.stars, comment = EXCLUDED.comment
     RETURNING id, stars, comment`,
    [sid, req.user.id, stars, comment]
  );
  await db.query(
    'UPDATE services SET rating = COALESCE((SELECT ROUND(AVG(stars),1) FROM service_ratings WHERE service_id = $1), 0) WHERE id = $1',
    [sid]
  );
  res.status(201).json({ rating: row });
}));

/* ─────────────────────────── طلبات الانضمام ─────────────────────────── */

function genRef(kind) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  const bytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i += 1) out += alphabet[bytes[i] % alphabet.length];
  return `${kind === 'hall' ? 'SH' : 'MZ'}-${out}`;
}

const HALL_TYPES = ['أعراس', 'مناسبات', 'قاعات صغيرة', 'مزارع/حدائق'];
const PROVIDER_CATEGORIES = ['تصوير', 'ضيافة', 'كوشة', 'فرقة', 'تنسيق زهور', 'تجميل', 'تأجير سيارات', 'أخرى'];

router.post('/api/applications', applicationLimiters.create, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const kind = String(body.kind || '').trim();
  if (!['hall', 'provider'].includes(kind)) return fail(res, 400, 'نوع الطلب لازم يكون hall أو provider');
  const name = String(body.name || '').trim().slice(0, 120);
  const phone = auth.normalizePhone(body.phone);
  if (!name) return fail(res, 400, 'اكتب اسم الصالة أو النشاط');
  if (!auth.isValidPhone(phone)) return fail(res, 400, 'رقم الهاتف غير صحيح');
  const city = String(body.city || 'صنعاء').trim().slice(0, 60) || 'صنعاء';
  const area = String(body.area || '').trim().slice(0, 80) || null;
  const category = String(body.category || '').trim().slice(0, 60) || null;
  const description = String(body.description || '').trim().slice(0, 1200) || null;

  let photoUrlValue = null;
  const rawPhoto = body.photo || body.photo_data_url || body.data_url;
  if (rawPhoto) {
    const decoded = decodeBase64Image(rawPhoto);
    if (!decoded) return fail(res, 400, 'الصورة المرسلة غير صالحة');
    try {
      const img = await prepareImage(decoded.buffer, decoded.mime || 'image/jpeg');
      const photo = await db.get(
        `INSERT INTO photos (kind, ref_id, mime, bytes, position, is_cover) VALUES ('application', NULL, $1, $2, 0, true) RETURNING id`,
        [img.mime, img.bytes]
      );
      photoUrlValue = photoUrl(photo.id);
    } catch (err) {
      if (err.status) return fail(res, err.status, err.message);
      throw err;
    }
  }

  const open = await db.get(
    `SELECT id, ref, status FROM applications WHERE phone = $1 AND kind = $2 AND status IN ('pending','info') ORDER BY id DESC LIMIT 1`,
    [phone, kind]
  );
  if (open) {
    return res.status(200).json({
      application: { id: open.id, ref: open.ref, status: open.status, kind },
      existing: true,
      message: `عندك طلب مفتوح بنفس الرقم، رقمه ${open.ref}. تقدر تتابعه من «متابعة طلب الانضمام».`,
    });
  }

  let ref = genRef(kind);
  for (let i = 0; i < 5; i += 1) {
    const clash = await db.get('SELECT 1 AS x FROM applications WHERE ref = $1', [ref]);
    if (!clash) break;
    ref = genRef(kind);
  }
  const row = await db.get(
    `INSERT INTO applications (kind, ref, name, phone, city, area, category, description, photo_url)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     RETURNING id, kind, ref, name, phone, city, area, category, description, photo_url, status, created_at`,
    [kind, ref, name, phone, city, area, category, description, photoUrlValue]
  );
  res.status(201).json({
    application: row,
    message: `تم استلام طلبك، رقم المتابعة ${row.ref}. بنراجعه ونتواصل معك على ${phone}.`,
  });
}));

router.get('/api/applications/status', applicationLimiters.status, asyncRoute(async (req, res) => {
  const phone = auth.normalizePhone(req.query.phone);
  if (!auth.isValidPhone(phone)) return fail(res, 400, 'أدخل رقم الهاتف الذي قدّمت به الطلب');
  const params = [phone];
  let extra = '';
  if (req.query.ref) {
    params.push(String(req.query.ref).trim().toUpperCase());
    extra = ' AND ref = $2';
  }
  const rows = await db.all(
    `SELECT ref, kind, name, city, area, category, status, admin_note, created_at, updated_at
       FROM applications WHERE phone = $1${extra} ORDER BY created_at DESC LIMIT 20`,
    params
  );
  const STATUS_AR = { pending: 'قيد المراجعة', info: 'مطلوب معلومات إضافية', approved: 'مقبول', rejected: 'مرفوض' };
  res.json({
    phone,
    applications: rows.map((r) => ({ ...r, status_text: STATUS_AR[r.status] || r.status })),
    count: rows.length,
  });
}));

/* ─────────────────────────── لوحة الإدارة ─────────────────────────── */

const requireAdmin = [auth.requireAuth, auth.requireRole('admin')];

/** توليد كلمة مرور سهلة القراءة على الجوال (بلا حروف متشابهة). */
function genPassword(len = 8) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  const bytes = crypto.randomBytes(len);
  for (let i = 0; i < len; i += 1) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

async function createAccount({ name, phone, role, pin, city, area, category }) {
  const normalized = auth.normalizePhone(phone);
  if (!auth.isValidPhone(normalized)) throw Object.assign(new Error('رقم الهاتف غير صحيح'), { status: 400 });
  if (!['customer', 'owner', 'provider', 'admin'].includes(role)) {
    throw Object.assign(new Error('الدور لازم يكون customer أو owner أو provider أو admin'), { status: 400 });
  }
  const exists = await db.get('SELECT id FROM users WHERE phone = $1', [normalized]);
  if (exists) throw Object.assign(new Error('هذا الرقم مسجّل من قبل'), { status: 409 });
  const password = String(pin || genPassword(8));
  const hash = await auth.hashPin(password);
  const user = await db.get(
    `INSERT INTO users (phone, name, pin_hash, role) VALUES ($1,$2,$3,$4) RETURNING id, phone, name, role, created_at`,
    [normalized, String(name).trim().slice(0, 120) || 'بدون اسم', hash, role]
  );
  let serviceId = null;
  if (role === 'provider') {
    const svc = await db.get(
      `INSERT INTO services (category, title, price, phone, city, area, description, owner_id, status)
       VALUES ($1,$2,0,$3,$4,$5,NULL,$6,'pending') RETURNING id`,
      [category || 'أخرى', String(name).trim().slice(0, 120) || 'مقدم خدمة', normalized, city || 'صنعاء', area || null, user.id]
    );
    serviceId = svc.id;
  }
  return { user, password, service_id: serviceId };
}

router.get('/api/admin/overview', requireAdmin, asyncRoute(async (_req, res) => {
  const counts = await db.get(`
    SELECT
      (SELECT COUNT(*) FROM halls)::int AS halls_total,
      (SELECT COUNT(*) FROM halls WHERE status = 'published')::int AS halls_published,
      (SELECT COUNT(*) FROM halls WHERE status = 'draft')::int AS halls_draft,
      (SELECT COUNT(*) FROM services)::int AS providers_total,
      (SELECT COUNT(*) FROM services WHERE status = 'published')::int AS providers_published,
      (SELECT COUNT(*) FROM services WHERE status = 'pending')::int AS providers_pending,
      (SELECT COUNT(*) FROM users WHERE role = 'customer')::int AS customers,
      (SELECT COUNT(*) FROM users WHERE role = 'owner')::int AS owners,
      (SELECT COUNT(*) FROM users WHERE role = 'provider')::int AS provider_users,
      (SELECT COUNT(*) FROM users WHERE role = 'admin')::int AS admins,
      (SELECT COUNT(*) FROM applications WHERE status IN ('pending','info'))::int AS applications_open,
      (SELECT COUNT(*) FROM applications)::int AS applications_total,
      (SELECT COUNT(*) FROM bookings)::int AS bookings_total,
      (SELECT COUNT(*) FROM bookings WHERE status = 'requested')::int AS bookings_requested,
      (SELECT COUNT(*) FROM bookings WHERE status = 'confirmed')::int AS bookings_confirmed,
      (SELECT COUNT(*) FROM service_requests)::int AS service_requests_total,
      (SELECT COUNT(*) FROM service_requests WHERE status = 'requested')::int AS service_requests_open,
      (SELECT COUNT(*) FROM packages WHERE active)::int AS packages_active,
      (SELECT COUNT(*) FROM support_messages WHERE status = 'new')::int AS support_new,
      (SELECT COUNT(*) FROM support_messages)::int AS support_total,
      (SELECT COALESCE(SUM(price),0) FROM bookings WHERE status = 'confirmed')::int AS bookings_value,
      (SELECT COALESCE(SUM(price),0) FROM service_requests WHERE status = 'confirmed')::int AS services_value
  `);
  const byDay = await db.all(`
    SELECT to_char(day, 'YYYY-MM-DD') AS day, COUNT(*)::int AS n
      FROM (
        SELECT created_at::date AS day FROM bookings WHERE created_at >= CURRENT_DATE - 13
        UNION ALL
        SELECT created_at::date FROM service_requests WHERE created_at >= CURRENT_DATE - 13
        UNION ALL
        SELECT created_at::date FROM applications WHERE created_at >= CURRENT_DATE - 13
      ) t GROUP BY 1 ORDER BY 1
  `);
  res.json({ metrics: counts, activity: byDay, generated_at: new Date().toISOString() });
}));

router.get('/api/admin/accounts', requireAdmin, asyncRoute(async (req, res) => {
  const q = req.query || {};
  const params = [];
  const where = [];
  if (q.role) { params.push(String(q.role)); where.push(`role = $${params.length}`); }
  if (q.q) { params.push(`%${String(q.q).trim()}%`); where.push(`(phone ILIKE $${params.length} OR name ILIKE $${params.length})`); }
  const rows = await db.all(
    `SELECT id, phone, name, role, created_at FROM users ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id ASC LIMIT 300`,
    params
  );
  res.json({ accounts: rows.map(auth.publicUser), count: rows.length });
}));

router.post('/api/admin/accounts', requireAdmin, asyncRoute(async (req, res) => {
  const body = req.body || {};
  try {
    const out = await createAccount({
      name: body.name,
      phone: body.phone,
      role: body.role || 'customer',
      pin: body.pin,
      city: body.city,
      area: body.area,
      category: body.category,
    });

    // ربط اختياري: صاحب صالة بصالة قائمة، أو مزوّد بخدمة قائمة.
    var linkedHall = null;
    var linkedService = null;
    if (body.role === 'owner' && body.hall_id) {
      const hall = await db.get('SELECT id, owner_id FROM halls WHERE id = $1', [toInt(body.hall_id)]);
      if (!hall) return fail(res, 404, 'الصالة غير موجودة');
      await db.query('UPDATE halls SET owner_id = $2 WHERE id = $1', [hall.id, out.user.id]);
      linkedHall = hall.id;
    }
    if (body.role === 'provider' && body.service_id) {
      const svc = await db.get('SELECT id FROM services WHERE id = $1', [toInt(body.service_id)]);
      if (!svc) return fail(res, 404, 'الخدمة غير موجودة');
      await db.query('UPDATE services SET owner_id = $2 WHERE id = $1', [svc.id, out.user.id]);
      linkedService = svc.id;
    }

    res.status(201).json({
      account: auth.publicUser(out.user),
      // كلمة المرور تُعرض مرة واحدة فقط هنا، ولا تُخزَّن خاماً في القاعدة.
      password: out.password,
      username: out.user.phone,
      service_id: linkedService || out.service_id,
      hall_id: linkedHall,
      wa_link: waLink(out.user.phone, `أهلاً ${out.user.name}، حسابك في ايحين عرسك؟ جاهز.\nاسم المستخدم: ${out.user.phone}\nكلمة المرور: ${out.password}\nلا تشاركها مع أحد.`),
      message: 'أنشأنا الحساب — انسخ البيانات الآن، ما تنعرض مرة ثانية.',
    });
  } catch (err) {
    if (err.status) return fail(res, err.status, err.message);
    throw err;
  }
}));

router.patch('/api/admin/accounts/:id', requireAdmin, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  const body = req.body || {};
  const sets = [];
  const params = [id];
  if (body.role !== undefined) {
    const role = String(body.role);
    if (!['customer', 'owner', 'provider', 'admin'].includes(role)) return fail(res, 400, 'دور غير صحيح');
    params.push(role);
    sets.push(`role = $${params.length}`);
  }
  if (body.name !== undefined) { params.push(String(body.name).trim().slice(0, 120)); sets.push(`name = $${params.length}`); }
  if (body.pin !== undefined) {
    if (!auth.isValidPin(body.pin)) return fail(res, 400, 'الرمز السري من 4 إلى 6 أرقام');
    params.push(await auth.hashPin(body.pin));
    sets.push(`pin_hash = $${params.length}`);
  }
  if (!sets.length) return fail(res, 400, 'ما فيه أي حقل للتحديث');
  const row = await db.get(`UPDATE users SET ${sets.join(', ')} WHERE id = $1 RETURNING id, phone, name, role, created_at`, params);
  if (!row) return fail(res, 404, 'المستخدم غير موجود');
  res.json({ account: auth.publicUser(row) });
}));

router.delete('/api/admin/accounts/:id', requireAdmin, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  if (id === req.user.id) return fail(res, 400, 'ما تحذف حسابك أنت');
  const row = await db.get('DELETE FROM users WHERE id = $1 RETURNING id', [id]);
  if (!row) return fail(res, 404, 'المستخدم غير موجود');
  res.json({ ok: true });
}));

router.get('/api/admin/halls', requireAdmin, asyncRoute(async (req, res) => {
  const status = String(req.query.status || '').trim();
  const params = [];
  let extra = '';
  if (['draft', 'published'].includes(status)) {
    params.push(status);
    extra = ` WHERE h.status = $1`;
  }
  const rows = await db.all(
    `SELECT h.id, h.name, h.city, h.area, h.capacity, h.price_from, h.deposit_amount, h.status, h.visible,
            h.rating, h.views, h.phone, h.phone_is_reserved, h.owner_id,
            u.name AS owner_name, u.phone AS owner_phone,
            (SELECT COUNT(*) FROM bookings b WHERE b.hall_id = h.id)::int AS bookings,
            (SELECT COUNT(*) FROM photos p WHERE p.kind = 'hall' AND p.ref_id = h.id)::int AS photo_count,
            (SELECT COUNT(*) FROM packages pk WHERE pk.hall_id = h.id AND pk.active)::int AS packages
       FROM halls h LEFT JOIN users u ON u.id = h.owner_id ${extra}
      ORDER BY h.id ASC LIMIT 300`,
    params
  );
  res.json({ halls: rows, count: rows.length });
}));

router.delete('/api/admin/halls/:id', requireAdmin, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  const row = await db.get('DELETE FROM halls WHERE id = $1 RETURNING id, name', [id]);
  if (!row) return fail(res, 404, 'الصالة غير موجودة');
  await db.query(`DELETE FROM photos WHERE kind = 'hall' AND ref_id = $1`, [id]).catch(() => {});
  res.json({ ok: true, deleted: row.id, name: row.name });
}));

router.get('/api/admin/providers', requireAdmin, asyncRoute(async (req, res) => {
  const status = String(req.query.status || '').trim();
  const params = [];
  let where = '';
  if (['pending', 'published', 'hidden', 'rejected'].includes(status)) {
    params.push(status);
    where = 'WHERE s.status = $1';
  }
  const rows = await db.all(
    `SELECT ${SERVICE_SELECT} FROM services s LEFT JOIN users u ON u.id = s.owner_id ${where} ORDER BY s.id ASC LIMIT 300`,
    params
  );
  const providers = [];
  for (const row of rows) providers.push(await providerJson(row));
  const byStatus = await db.all('SELECT status, COUNT(*)::int AS n FROM services GROUP BY status');
  res.json({ providers, count: providers.length, by_status: byStatus });
}));

router.patch('/api/admin/providers/:id', requireAdmin, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  const body = req.body || {};
  const sets = [];
  const params = [id];
  if (body.status !== undefined) {
    const status = String(body.status);
    if (!['pending', 'published', 'hidden', 'rejected'].includes(status)) return fail(res, 400, 'حالة غير صحيحة');
    params.push(status);
    sets.push(`status = $${params.length}`);
  }
  if (body.deposit_amount !== undefined) { params.push(Math.max(0, toInt(body.deposit_amount, 0))); sets.push(`deposit_amount = $${params.length}`); }
  if (body.title !== undefined) { params.push(String(body.title).trim().slice(0, 120)); sets.push(`title = $${params.length}`); }
  if (!sets.length) return fail(res, 400, 'ما فيه أي حقل للتحديث');
  sets.push('updated_at = now()');
  const row = await db.get(`UPDATE services SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params);
  if (!row) return fail(res, 404, 'مقدم الخدمة غير موجود');
  res.json({ provider: await providerJson(row) });
}));

router.delete('/api/admin/providers/:id', requireAdmin, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  const row = await db.get('DELETE FROM services WHERE id = $1 RETURNING id', [id]);
  if (!row) return fail(res, 404, 'مقدم الخدمة غير موجود');
  res.json({ ok: true });
}));

router.get('/api/admin/bookings', requireAdmin, asyncRoute(async (req, res) => {
  const status = String(req.query.status || '').trim();
  const params = [];
  let extra = '';
  if (['requested', 'confirmed', 'rejected', 'cancelled'].includes(status)) {
    params.push(status);
    extra = ` WHERE b.status = $1`;
  }
  const rows = await db.all(
    `SELECT b.id, b.hall_id, h.name AS hall_name, h.area AS hall_area,
            u.name AS customer_name, u.phone AS customer_phone,
            to_char(b.date,'YYYY-MM-DD') AS date, b.slot, b.guests, b.status,
            b.price, b.deposit_state, b.deposit_amount, b.created_at
       FROM bookings b JOIN halls h ON h.id = b.hall_id JOIN users u ON u.id = b.customer_id
       ${extra} ORDER BY b.date DESC, b.id DESC LIMIT 300`,
    params
  );
  res.json({ bookings: rows, count: rows.length });
}));

router.get('/api/admin/packages', requireAdmin, asyncRoute(async (_req, res) => {
  const rows = await db.all(
    `SELECT p.*, h.name AS hall_name FROM packages p JOIN halls h ON h.id = p.hall_id ORDER BY p.id DESC LIMIT 200`
  );
  res.json({ packages: rows.map((p) => ({ ...p, total_price: Number(p.total_price), deposit_amount: Number(p.deposit_amount || 0) })), count: rows.length });
}));

router.get('/api/admin/support', requireAdmin, asyncRoute(async (req, res) => {
  const status = String(req.query.status || '').trim();
  const params = [];
  let where = '';
  if (['new', 'read', 'replied'].includes(status)) { params.push(status); where = 'WHERE status = $1'; }
  const rows = await db.all(`SELECT * FROM support_messages ${where} ORDER BY created_at DESC LIMIT 200`, params);
  res.json({ messages: rows, count: rows.length });
}));

router.patch('/api/admin/support/:id', requireAdmin, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  const body = req.body || {};
  const status = ['new', 'read', 'replied'].includes(String(body.status)) ? String(body.status) : null;
  const reply = body.reply === undefined ? null : String(body.reply).trim().slice(0, 1000);
  const row = await db.get(
    `UPDATE support_messages
        SET status = COALESCE($2, status),
            reply = COALESCE($3, reply),
            replied_at = CASE WHEN $3 IS NULL THEN replied_at ELSE now() END
      WHERE id = $1 RETURNING *`,
    [id, status, reply]
  );
  if (!row) return fail(res, 404, 'الرسالة غير موجودة');
  res.json({ message: row });
}));

router.post('/api/support', auth.authOptional, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const message = String(body.message || '').trim().slice(0, 1500);
  if (!message) return fail(res, 400, 'اكتب رسالتك');
  const phone = auth.normalizePhone(body.phone || (req.user && req.user.phone) || '') || null;
  const name = String(body.name || (req.user && req.user.name) || '').trim().slice(0, 120) || null;
  const row = await db.get(
    `INSERT INTO support_messages (user_id, name, phone, message) VALUES ($1,$2,$3,$4) RETURNING id, status, created_at`,
    [req.user ? req.user.id : null, name, phone, message]
  );
  res.status(201).json({ message: row });
}));

/* ─────────────────────────── طلبات الانضمام: قرار المدير ─────────────────────────── */

router.get('/api/admin/applications', requireAdmin, asyncRoute(async (req, res) => {
  const status = String(req.query.status || '').trim();
  const params = [];
  let where = '';
  if (['pending', 'info', 'approved', 'rejected'].includes(status)) { params.push(status); where = 'WHERE status = $1'; }
  const rows = await db.all(
    `SELECT a.*, u.name AS created_user_name FROM applications a LEFT JOIN users u ON u.id = a.user_id
     ${where} ORDER BY (a.status IN ('pending','info')) DESC, a.created_at DESC LIMIT 200`,
    params
  );
  res.json({ applications: rows, count: rows.length });
}));

router.patch('/api/admin/applications/:id', requireAdmin, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  const body = req.body || {};
  const action = String(body.action || '').trim();
  const app0 = await db.get('SELECT * FROM applications WHERE id = $1', [id]);
  if (!app0) return fail(res, 404, 'الطلب غير موجود');

  if (action === 'info') {
    const note = String(body.note || '').trim().slice(0, 600);
    if (!note) return fail(res, 400, 'اكتب المعلومات المطلوبة من المتقدم');
    const row = await db.get(
      `UPDATE applications SET status = 'info', admin_note = $2, updated_at = now() WHERE id = $1 RETURNING *`,
      [id, note]
    );
    return res.json({ application: row });
  }

  if (action === 'reject') {
    const note = String(body.note || body.reason || '').trim().slice(0, 600);
    if (!note) return fail(res, 400, 'اكتب سبب الرفض — يظهر للمتقدم');
    const row = await db.get(
      `UPDATE applications SET status = 'rejected', admin_note = $2, updated_at = now() WHERE id = $1 RETURNING *`,
      [id, note]
    );
    return res.json({ application: row });
  }

  if (action === 'approve') {
    if (app0.status === 'approved') return fail(res, 409, 'هذا الطلب مقبول من قبل');
    let created;
    try {
      created = await createAccount({
        name: app0.name,
        phone: app0.phone,
        role: app0.kind === 'hall' ? 'owner' : 'provider',
        city: app0.city,
        area: app0.area,
        category: app0.category,
      });
    } catch (err) {
      // الرقم مسجّل: نربطه بالموجود بدل ما نفشل القبول كله.
      if (err.status === 409) {
        const existing = await db.get('SELECT id, phone, name, role FROM users WHERE phone = $1', [auth.normalizePhone(app0.phone)]);
        if (!existing) return fail(res, 409, err.message);
        created = { user: existing, password: null, service_id: null, existing: true };
      } else {
        throw err;
      }
    }

    let hallId = null;
    let serviceId = created.service_id || null;
    if (app0.kind === 'hall') {
      const hall = await db.get(
        `INSERT INTO halls (owner_id, name, city, area, description, status, phone, type, cover_url)
         VALUES ($1,$2,$3,$4,$5,'published',$6,$7,$8) RETURNING id`,
        [created.user.id, app0.name, app0.city || 'صنعاء', app0.area || 'غير محدد', app0.description || null,
          created.user.phone, app0.category || 'أعراس', app0.photo_url || null]
      );
      hallId = hall.id;
    } else {
      if (serviceId) {
        await db.query(
          `UPDATE services SET status = 'published', category = COALESCE($2, category), city = COALESCE($3, city),
             area = COALESCE($4, area), description = COALESCE($5, description), phone = $6, image_url = COALESCE($7, image_url),
             updated_at = now() WHERE id = $1`,
          [serviceId, app0.category, app0.city, app0.area, app0.description, created.user.phone, app0.photo_url]
        );
      } else {
        const svc = await db.get(
          `INSERT INTO services (category, title, price, phone, city, area, description, owner_id, status, image_url)
           VALUES ($1,$2,0,$3,$4,$5,$6,$7,'published',$8) RETURNING id`,
          [app0.category || 'أخرى', app0.name, created.user.phone, app0.city || 'صنعاء', app0.area,
            app0.description, created.user.id, app0.photo_url]
        );
        serviceId = svc.id;
      }
    }

    const row = await db.get(
      `UPDATE applications SET status = 'approved', user_id = $2, hall_id = $3, service_id = $4,
         admin_note = COALESCE($5, admin_note), updated_at = now() WHERE id = $1 RETURNING *`,
      [id, created.user.id, hallId, serviceId, body.note ? String(body.note).slice(0, 600) : null]
    );

    const password = created.password;
    const message = password
      ? `أهلاً ${created.user.name}، تم قبول طلبك في ايحين عرسك؟.\nاسم المستخدم: ${created.user.phone}\nكلمة المرور: ${password}`
      : `أهلاً ${created.user.name}، تم قبول طلبك ونربطه بحسابك الموجود (${created.user.phone}).`;
    return res.json({
      application: row,
      account: auth.publicUser(created.user),
      username: created.user.phone,
      password,
      service_id: serviceId,
      hall_id: hallId,
      wa_link: waLink(created.user.phone, message),
      message: password
        ? 'تم القبول وإنشاء الحساب — انسخ البيانات الآن، ما تنعرض مرة ثانية.'
        : 'تم القبول وربط الطلب بالحساب الموجود.',
    });
  }

  return fail(res, 400, 'الإجراء لازم يكون approve أو reject أو info');
}));

module.exports = {
  router,
  // للاختبارات والاستخدام من app.js
  helpers: { prepareImage, MAX_PHOTO_BYTES, MAX_PHOTOS, photoUrl, genRef },
};
