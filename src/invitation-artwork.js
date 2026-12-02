'use strict';
/**
 * «مناسباتك» — دعوة العميل الجاهزة (تصميمه المطبوع أو تصميم مصمّمه) فوق رابط الدعوة.
 *
 * الفكرة: أكثر العملاء عندهم دعوة مطبوعة أو تصميم جاهز. يرفعها صاحب المناسبة مرة واحدة،
 * فتصير هي واجهة صفحته بدل الكرت المولَّد:
 *   · /r/<token>  صفحة الضيف — الصورة فوق، وأزرار حاضر/معتذر وعدد الأشخاص تحتها كما هي.
 *   · /c/<slug>   بطاقة المناسبة العامة.
 *   · /e/<slug>   صفحة الإعلان — فقط إن اختار العميل إظهارها هناك (opt-in صريح، افتراضياً مطفأ).
 * وإذا ما فيه رفع، تبقى الصفحات كما هي بالكرت المولَّد — لا تغيير ولا انحدار.
 *
 * قواعد ملزمة (نفس قواعد بقية الرفعات):
 *  · صاحب المناسبة فقط يضبطها/يحذفها: جلسة مطلوبة، صف الدفتر يُفحص، وغير المالك 403.
 *  · التخزين في جدول photos (kind = 'invitation') وتُخدم من نفس مسار الصور GET /api/photos/:id
 *    الذي يخدم صور الصالات والمزوّدين — بلا مسار صور جديد ولا قراءة من القرص.
 *  · sharp يعيد الترميز فتسقط كل وسوم EXIF إلزامياً (وللاحتياط: إزالة وسوم يدوية لو غاب sharp).
 *  · لا قصّ ولا تمديد أبداً: resize(fit:'inside') + النسبة الأصلية، وCSS يترك height تلقائي.
 *  · حدّان صريحان: ٤ ميجابايت للملف المرفوع، و٩٠٠ كيلوبايت للمخزون، برسائل عربية مفهومة.
 *  · ما نضيف شعارنا فوق تصميم العميل — سطر «via مناسباتك» فقط تحت الصورة.
 *
 * تركيب الصورة في الصفحات: هذا الراوتر يُركَّب قبل extras2 (انظر app.js)، ويلفّ res.send
 * لصفحات /r و/c و/e فقط، فيضيف كتلة الصورة قبل أول <h1>. لا يمسّ أي صفحة أخرى، ولو تغيّر
 * قالب الصفحة يتجاهل نفسه بهدوء بدل ما يكسرها.
 */

const express = require('express');
const multer = require('multer');
const rateLimit = require('express-rate-limit');

const db = require('./db');
const auth = require('./auth');

const router = express.Router();

const ART_KIND = 'invitation';
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024; // حدّ الملف المرفوع (نفس ما في الشاشة)
const MAX_STORED_BYTES = 900 * 1024; // حدّ ما يُخزَّن في قاعدة البيانات
const MAX_EDGE = 1800; // أطول ضلع بعد المعالجة — تكفي لشاشة الجوال بمرتين
const IMAGE_MIME = /^image\/(jpeg|jpg|png|webp)$/i;

let sharp = null;
try {
  // eslint-disable-next-line global-require
  sharp = require('sharp');
} catch (_) {
  sharp = null;
}

/* ─────────────────────────── أدوات مشتركة ─────────────────────────── */

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const fail = (res, status, error) => res.status(status).json({ error });
const toInt = (value, fallback = null) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
};
const kb = (bytes) => Math.round(Number(bytes || 0) / 1024);

/** ترميز HTML — الصورة تُركَّب داخل صفحات HTML، والاسم من المستخدم. */
function H(value) {
  return String(value === undefined || value === null ? '' : value).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );
}

const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.ARTWORK_RATE_LIMIT || 30),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'محاولات رفع كثيرة — جرّب بعد ربع ساعة' },
});

function sniffMime(buf) {
  if (!buf || buf.length < 12) return 'application/octet-stream';
  if (buf.slice(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (buf.slice(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  if (buf.slice(0, 5).toString('latin1') === '%PDF-') return 'application/pdf';
  return 'application/octet-stream';
}

/** إزالة وسوم EXIF/التعليقات يدوياً — احتياط لو تعذّر تحميل sharp على الخادم. */
function stripMetadata(buffer) {
  const type = sniffMime(buffer);
  if (type === 'image/jpeg') return stripJpegAppSegments(buffer);
  if (type === 'image/png') return stripPngTextChunks(buffer);
  return buffer;
}

function stripJpegAppSegments(buf) {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return buf;
  const out = [buf.slice(0, 2)];
  let i = 2;
  while (i + 3 < buf.length) {
    if (buf[i] !== 0xff) {
      out.push(buf.slice(i));
      break;
    }
    const marker = buf[i + 1];
    if (marker === 0xda) {
      out.push(buf.slice(i));
      break;
    }
    const len = buf.readUInt16BE(i + 2);
    const end = i + 2 + len;
    // APP0 (JFIF) يبقى، وما بين APP1..APP15 (EXIF/XMP/ICC/IPTC) زيارة التعليقات يُحذف.
    const keep = marker === 0xe0;
    if (keep) out.push(buf.slice(i, end));
    i = end;
  }
  return Buffer.concat(out);
}

function stripPngTextChunks(buf) {
  if (buf.slice(0, 8).toString('hex') !== '89504e470d0a1a0a') return buf;
  const drop = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);
  const parts = [buf.slice(0, 8)];
  let i = 8;
  while (i + 8 <= buf.length) {
    const len = buf.readUInt32BE(i);
    const type = buf.slice(i + 4, i + 8).toString('ascii');
    const end = i + 12 + len;
    if (end > buf.length) {
      parts.push(buf.slice(i));
      break;
    }
    if (!drop.has(type)) parts.push(buf.slice(i, end));
    i = end;
    if (type === 'IEND') break;
  }
  return Buffer.concat(parts);
}

/**
 * يهيّئ صورة الدعوة: نسبة محفوظة، بلا قصّ، EXIF مقطوع، وحجم مخزون تحت الحد.
 * يرجّع { mime, bytes } أو يرمي خطأً عربياً بحالة HTTP واضحة.
 */
async function prepareArtwork(buffer, mime) {
  if (!buffer || !buffer.length) {
    const err = new Error('ما وصلت صورة — اختر صورة دعوتك أول');
    err.status = 400;
    throw err;
  }

  const detected = sniffMime(buffer);
  const declared = String(mime || '').toLowerCase();

  // PDF: تحويل الصفحة لصورة يحتاج أدوات نظام غير متاحة على الخادم — نقولها بصراحة بدل ما نفشل بصمت.
  if (detected === 'application/pdf' || declared === 'application/pdf') {
    const err = new Error('ملف PDF ما ينقبل هنا — صدّر صفحة الدعوة صورة (JPG أو PNG) وارفعها');
    err.status = 415;
    throw err;
  }

  if (buffer.length > MAX_UPLOAD_BYTES) {
    const err = new Error(`الملف ${(buffer.length / (1024 * 1024)).toFixed(1)} ميجابايت — الحد ٤ ميجابايت. صغّر الصورة وجرّب`);
    err.status = 413;
    throw err;
  }

  const type = IMAGE_MIME.test(declared) && declared !== 'image/heic' ? declared : detected;
  if (!IMAGE_MIME.test(type)) {
    const err = new Error('دعوتك لازم تكون صورة JPG أو PNG (أو WEBP)');
    err.status = 415;
    throw err;
  }

  if (!sharp) {
    const cleaned = stripMetadata(buffer);
    if (cleaned.length > MAX_STORED_BYTES) {
      const err = new Error(`الصورة ${kb(cleaned.length)} كيلوبايت — الحد ${kb(MAX_STORED_BYTES)} كيلوبايت. جرّب صورة أصغر`);
      err.status = 413;
      throw err;
    }
    return { mime: sniffMime(cleaned) === 'application/octet-stream' ? type : sniffMime(cleaned), bytes: cleaned };
  }

  try {
    await sharp(buffer, { failOn: 'none' }).metadata();
  } catch (_) {
    const err = new Error('ما قدرنا نقرأ الصورة — تأكد إنها JPG أو PNG سليمة، أو صدّرها من جديد');
    err.status = 415;
    throw err;
  }

  const pipeline = (edge) =>
    sharp(buffer, { failOn: 'none' })
      .rotate() // يطبّق اتجاه الكاميرا ثم يُسقط الوسوم
      .resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true });

  // أولاً PNG بلا فقدان: خطوط الدعوة تبقى حادّة. لو كبر، نروح JPEG بجودات متدرجة ثم تصغير ألطف.
  const png = await pipeline(MAX_EDGE).png({ compressionLevel: 9 }).toBuffer();
  if (png.length <= MAX_STORED_BYTES) return { mime: 'image/png', bytes: png };

  let last = null;
  for (const edge of [MAX_EDGE, 1400, 1100, 900]) {
    for (const quality of [88, 78, 68]) {
      last = await pipeline(edge).jpeg({ quality, mozjpeg: true, progressive: true }).toBuffer();
      if (last.length <= MAX_STORED_BYTES) return { mime: 'image/jpeg', bytes: last };
    }
  }
  const err = new Error(`الصورة ${kb(last && last.length)} كيلوبايت بعد الضغط — الحد ${kb(MAX_STORED_BYTES)} كيلوبايت. جرّب تصميم أبسط أو أصغر`);
  err.status = 413;
  throw err;
}

function decodeBase64Image(raw) {
  const text = String(raw || '').trim();
  if (!text) return null;
  const m = text.match(/^data:([a-zA-Z0-9.+/-]+);base64,(.+)$/s);
  const b64 = m ? m[2] : text;
  const mime = m ? m[1].toLowerCase() : null;
  let buffer;
  try {
    buffer = Buffer.from(b64.replace(/[\r\n\s]/g, ''), 'base64');
  } catch (_) {
    return null;
  }
  if (!buffer || !buffer.length) return null;
  return { buffer, mime };
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 },
}).single('photo');

/** يقبل multipart (حقل photo) أو JSON فيه data_url — ويرجّع الصورة المعالَجة. */
async function readArtwork(req) {
  if (req.file && req.file.buffer) return prepareArtwork(req.file.buffer, req.file.mimetype);
  const body = req.body || {};
  const decoded = decodeBase64Image(body.data_url || body.dataUrl || body.base64 || body.photo || body.image || '');
  if (!decoded) {
    const err = new Error('ما وصلت صورة صالحة — أرسل multipart بحقل photo أو JSON فيه data_url');
    err.status = 400;
    throw err;
  }
  return prepareArtwork(decoded.buffer, decoded.mime);
}

const maybeMultipart = (req, res, next) => {
  if (!/^multipart\/form-data/i.test(String(req.headers['content-type'] || ''))) return next();
  return upload(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') return fail(res, 413, 'حجم الصورة أكبر من ٤ ميجابايت — صغّرها وجرّب من جديد');
    return fail(res, 400, 'تعذّر قراءة الملف المرفوع — جرّب صورة JPG أو PNG');
  });
};

/* ─────────────────────────── ملكية المناسبة ─────────────────────────── */

/**
 * يجيب الدفتر المطلوب ويتحقق أنه للعميل نفسه. غير المالك ⇒ 403 فوراً
 * (حتى لو كان الحساب صاحب صالة أو مزوّد خدمة — كل مناسبة لصاحبها وحده).
 */
async function ownedNotebook(req, res) {
  const asked = toInt(req.params.notebookId || (req.body && req.body.notebook_id) || req.query.notebook_id, null);
  if (asked) {
    const nb = await db.get('SELECT id, customer_id, title FROM notebooks WHERE id = $1', [asked]);
    if (!nb) {
      fail(res, 404, 'المناسبة غير موجودة');
      return null;
    }
    if (nb.customer_id !== req.user.id && req.user.role !== 'admin') {
      fail(res, 403, 'هذه المناسبة مو لك — ما تقدر تغيّر دعوتها');
      return null;
    }
    return nb;
  }
  const mine = await db.get(
    'SELECT id, customer_id, title FROM notebooks WHERE customer_id = $1 AND is_active ORDER BY id DESC LIMIT 1',
    [req.user.id]
  );
  if (!mine) {
    fail(res, 404, 'ما عندك مناسبة فعّالة بعد — أضف ضيوفك أول ويصير لك دفتر مناسبة');
    return null;
  }
  return mine;
}

function artworkJson(row) {
  if (!row) return null;
  return {
    id: row.id,
    url: `/api/photos/${row.id}`,
    mime: row.mime,
    bytes: Number(row.size || 0),
    updated_at: row.created_at || null,
  };
}

async function artworkFor(notebookId) {
  if (!notebookId) return null;
  const row = await db.get(
    `SELECT id, mime, created_at, octet_length(bytes) AS size
       FROM photos WHERE kind = $1 AND ref_id = $2 ORDER BY id DESC LIMIT 1`,
    [ART_KIND, notebookId]
  );
  return artworkJson(row);
}

async function settingsFor(notebookId) {
  const row = await db.get('SELECT art_show_in_announcement FROM notebooks WHERE id = $1', [notebookId]);
  return { show_in_announcement: Boolean(row && row.art_show_in_announcement) };
}

/* ─────────────────────────── الـAPI ─────────────────────────── */

/** GET /api/invitation/artwork — حالة الدعوة المرفوعة لصاحب المناسبة (للشاشة). */
router.get('/api/invitation/artwork', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = await ownedNotebook(req, res);
  if (!nb) return undefined;
  const [artwork, settings] = await Promise.all([artworkFor(nb.id), settingsFor(nb.id)]);
  return res.json({ notebook_id: nb.id, artwork, ...settings, max_bytes: MAX_UPLOAD_BYTES, max_stored_bytes: MAX_STORED_BYTES });
}));

/** POST /api/invitation/artwork — رفع/استبدال صورة الدعوة. */
router.post(
  '/api/invitation/artwork',
  auth.requireAuth,
  uploadLimiter,
  maybeMultipart,
  asyncRoute(async (req, res) => {
    const nb = await ownedNotebook(req, res);
    if (!nb) return undefined;
    const img = await readArtwork(req);

    // الاستبدال = صف جديد (معرّف جديد ⇒ رابط جديد)، فلا تبقى نسخة قديمة في كاش المتصفح.
    await db.tx(async (client) => {
      await client.query('DELETE FROM photos WHERE kind = $1 AND ref_id = $2', [ART_KIND, nb.id]);
      await client.query(
        `INSERT INTO photos (kind, ref_id, mime, bytes, position, is_cover)
         VALUES ($1, $2, $3, $4, 0, true)`,
        [ART_KIND, nb.id, img.mime, img.bytes]
      );
    });

    const artwork = await artworkFor(nb.id);
    return res.status(201).json({
      artwork,
      message: `رفعنا دعوتك (${kb(img.bytes && img.bytes.length)} كيلوبايت) — صارت تظهر فوق رابط كل ضيف`,
    });
  })
);

/** PATCH /api/invitation/artwork — إظهارها في صفحة الإعلان أو إخفاؤها. */
router.patch('/api/invitation/artwork', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = await ownedNotebook(req, res);
  if (!nb) return undefined;
  const body = req.body || {};
  if (body.show_in_announcement === undefined) return fail(res, 400, 'ما فيه شي نحدّثه');
  await db.query('UPDATE notebooks SET art_show_in_announcement = $2, updated_at = now() WHERE id = $1', [
    nb.id,
    Boolean(body.show_in_announcement),
  ]);
  const [artwork, settings] = await Promise.all([artworkFor(nb.id), settingsFor(nb.id)]);
  return res.json({ artwork, ...settings, message: 'تم التحديث' });
}));

/** DELETE /api/invitation/artwork — رجوع للكرت المولَّد. */
router.delete('/api/invitation/artwork', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = await ownedNotebook(req, res);
  if (!nb) return undefined;
  const del = await db.query('DELETE FROM photos WHERE kind = $1 AND ref_id = $2', [ART_KIND, nb.id]);
  await db.query('UPDATE notebooks SET art_show_in_announcement = false, updated_at = now() WHERE id = $1', [nb.id]);
  return res.json({
    artwork: null,
    show_in_announcement: false,
    removed: del.rowCount || 0,
    message: 'حذفنا دعوتك — الصفحات رجعت للكرت المولَّد',
  });
}));

/* ─────────────────── إظهار الصورة في الصفحات العامة ─────────────────── */

const ART_CSS = `
.artwrap{margin:0 0 12px}
.artlink{display:block;text-decoration:none}
.artimg{display:block;width:100%;height:auto;max-width:100%;border:0;margin:0}
.artvia{font-size:10.5px;color:#8a7a74;text-align:center;margin:6px 0 10px;letter-spacing:.2px}
`;

/**
 * كتلة الصورة: عرض كامل، نسبة محفوظة (height:auto)، بلا قصّ ولا شعار فوقها.
 * الستايلات داخلية حتى لا يعتمد الشكل على CSS الصفحة (كل قالب يغيّر قواعده).
 * اللمس يفتح الصورة في عارض المتصفح نفسه — وهناك التكبير باللمس متاح طبيعياً.
 */
function artBlock(art, alt, dark) {
  if (!art) return '';
  const src = H(art.url);
  const viaColor = dark ? '#e7d2c2' : '#8a7a74';
  return (
    `<div class="artwrap" style="margin:0 0 12px">` +
    `<a class="artlink" href="${src}" target="_blank" rel="noopener" aria-label="افتح الدعوة بحجم كامل" style="display:block;text-decoration:none">` +
    `<img class="artimg" src="${src}" alt="${H(alt)}" loading="eager" decoding="async"` +
    ` style="display:block;width:100%;height:auto;max-width:100%;border:0;margin:0">` +
    `</a>` +
    `<div class="artvia" style="font-size:10.5px;color:${viaColor};text-align:center;margin:6px 0 10px;letter-spacing:.2px">via مناسباتك</div>` +
    `</div>`
  );
}

/** يجيب رقم الدفتر لصفحة عامة، أو null لو الصفحة ما تخصّ دعوة (أو ما فيه رفع). */
async function pageArtwork(kind, key) {
  if (kind === 'r') {
    const row = await db.get(
      `SELECT n.id, g.name FROM guests g JOIN notebooks n ON n.id = g.notebook_id WHERE g.token = $1`,
      [key]
    );
    if (!row) return null;
    return { notebook_id: row.id, name: row.name, optIn: true };
  }
  if (kind === 'c') {
    const row = await db.get('SELECT id FROM notebooks WHERE card_slug = $1', [key]);
    return row ? { notebook_id: row.id, name: null, optIn: true } : null;
  }
  const row = await db.get(
    `SELECT a.notebook_id, n.art_show_in_announcement
       FROM announcements a LEFT JOIN notebooks n ON n.id = a.notebook_id
      WHERE a.slug = $1`,
    [key]
  );
  if (!row || !row.notebook_id) return null;
  return { notebook_id: row.notebook_id, name: null, optIn: Boolean(row.art_show_in_announcement) };
}

/**
 * يضيف الصورة في أعلى الصفحة — قبل أول عنوان إن وُجد، وإلا مباشرة بعد <body>.
 * كذا يشتغل مع أي قالب (القديم بكرت وعنوان، والجديد بورقة دعوة بلا عنوان)
 * ولا يعتمد على أسماء كلاسات تتغيّر.
 */
function decorate(html, art, opt) {
  if (!html || typeof html !== 'string' || !art) return html;
  const alt = opt && opt.name ? `دعوة ${opt.name}` : 'دعوة المناسبة';
  const dark = html.indexOf('class="inv ') !== -1 || html.indexOf('class="inv"') !== -1;
  const viaColor = dark ? '#e7d2c2' : '#8a7a74';
  const viaDiv =
    `<div class="artvia" style="font-size:10.5px;color:${viaColor};text-align:center;margin:6px 0 10px;letter-spacing:.2px">via مناسباتك</div>`;
  let out = html;

  // قالب الصفحة قد يعرض الصورة بنفسه (قالب الدعوة الجديد يعرضها كغلاف) — ما نكرّرها.
  const shownByTemplate = out.indexOf(art.url) !== -1;
  if (shownByTemplate) {
    if (out.indexOf('artvia') === -1) {
      const at = out.indexOf(art.url);
      const close = out.indexOf('</a>', at);
      if (close !== -1) out = out.slice(0, close + 4) + viaDiv + out.slice(close + 4);
    }
  } else if (out.indexOf('artimg') === -1) {
    const block = artBlock(art, alt, dark);
    const h1 = out.search(/<h1[\s>]/i);
    if (h1 !== -1) {
      out = out.slice(0, h1) + block + out.slice(h1);
    } else {
      const body = out.search(/<body[^>]*>/i);
      if (body === -1) return html;
      const tag = out.slice(body).match(/^<body[^>]*>/i)[0];
      const at = body + tag.length;
      out = out.slice(0, at) + block + out.slice(at);
    }
    out = out.replace('</head>', `<style>${ART_CSS}</style></head>`);
  }
  // معاينة المشاركة (واتساب) تكون تصميم العميل نفسه — بلا شعارات مضافة عليه.
  // الرابط لازم مطلق: قارئات المعاينة ما تعرف الصفحة النسبية.
  const absUrl = /^https?:/i.test(art.url) ? art.url : `${opt && opt.base ? opt.base : ''}${art.url}`;
  const ogTag = `<meta property="og:image" content="${H(absUrl)}">`;
  if (/<meta property="og:image"[^>]*>/.test(out)) out = out.replace(/<meta property="og:image"[^>]*>/, ogTag);
  else out = out.replace('</head>', `${ogTag}</head>`);
  return out;
}

/** يعترض صفحات /r و/c و/e فقط، ويحسب الصورة قبل ما يشتغل راوتر extras2. */
router.use(
  asyncRoute(async (req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    const path = String(req.path || '');
    const m = path.match(/^\/([rce])\/([^/]+)\/?$/);
    if (!m) return next();
    let key;
    try {
      key = decodeURIComponent(m[2]);
    } catch (_) {
      return next();
    }
    if (!key || key.length > 60) return next();

    const ctx = await pageArtwork(m[1], key);
    if (!ctx || !ctx.optIn) return next();
    ctx.base = `${req.protocol}://${req.get('host')}`;
    const art = await artworkFor(ctx.notebook_id);
    if (!art) return next();

    const send = res.send.bind(res);
    res.send = (body) => send(typeof body === 'string' ? decorate(body, art, ctx) : body);
    return next();
  })
);

module.exports = { router, artworkFor, ART_KIND, MAX_UPLOAD_BYTES, MAX_STORED_BYTES };
