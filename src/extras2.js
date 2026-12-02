'use strict';
/**
 * «مناسباتك» — الدفعة الثانية من أدوات المناسبة (البنود ٥–١٠):
 *   ٥) دفتر مناسبتك      — ميزانية/مصروف/متبقي + بنود بكل قسم + ربط الحجوزات والعروض.
 *   ٦) حاسبة مناسبتك     — بلا تسجيل دخول، من «أسعار تبدأ من» المنشورة، وتخزين مجهول.
 *   ٧) دعوة الضيوف       — أرقام تُلصق، رابط RSVP خاص لكل ضيف، لوحة مؤكد/معتذر/لم يرد.
 *   ٨) بطاقة مناسبتي     — صفحة /c/<slug> بتقويم وخريطة وog tags، بلا رقم أو ميزانية.
 *   ٩) إعلان مناسبتك     — إعلان اختياري، كرت حالة 1080×1920، «إعلانات هذا الأسبوع»، /e/<slug>.
 *  ١٠) مناسبات الخير      — طلب بموافقة زيارة، تحقق إداري، نشر مجهول بنسبة تغطية، تبرّع يدوي.
 *
 * قواعد ثابتة في كل المسارات:
 *  · كل مسار محمي يتحقق من الدور ومن ملكية الصف نفسه (401 بلا جلسة، 403 لغير المالك).
 *  · الصفحات العامة (/r /c /e) تُبنى من حقول مختارة فقط — بلا رقم أو ميزانية أو سعر.
 *  · لا إرسال واتساب آلي: روابط wa.me فقط، والمستخدم هو من يضغط.
 */

const express = require('express');
const crypto = require('node:crypto');
const rateLimit = require('express-rate-limit');

const db = require('./db');
const auth = require('./auth');

const router = express.Router();

const PUBLIC_BASE = String(process.env.PUBLIC_API_BASE || 'https://eyheen-ursak-backend.onrender.com').replace(/\/+$/, '');
const FRONTEND_BASE = String(process.env.FRONTEND_BASE || 'https://eyheen-ursak-site.onrender.com').replace(/\/+$/, '');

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

function daysBetween(from, to) {
  const a = new Date(from + 'T00:00:00Z').getTime();
  const b = new Date(to + 'T00:00:00Z').getTime();
  return Math.round((b - a) / 86400000);
}

function newCode(prefix) {
  return prefix + crypto.randomBytes(7).toString('hex');
}

function cleanText(value, max) {
  const s = String(value === undefined || value === null ? '' : value).trim();
  return s ? s.slice(0, max) : null;
}

function stamp(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** أرقام الهاتف: 7xxxxxxxx بلا صفر ولا 967 (نفس قاعدة auth). */
function normalizePhone(input) {
  let digits = String(input || '').replace(/[^\d]/g, '');
  if (digits.startsWith('00967')) digits = digits.slice(5);
  else if (digits.startsWith('967') && digits.length > 9) digits = digits.slice(3);
  if (digits.startsWith('0')) digits = digits.slice(1);
  return digits;
}

function waLink(phone, text) {
  const digits = normalizePhone(phone);
  if (!/^\d{7,15}$/.test(digits)) return null;
  const intl = digits.startsWith('967') ? digits : '967' + digits;
  return `https://wa.me/${intl}?text=${encodeURIComponent(text)}`;
}

const OCCASIONS = ['عرس', 'خطوبة', 'تخرج', 'عيد ميلاد', 'مؤتمر', 'معرض'];
const occasionOk = (v) => OCCASIONS.includes(String(v || '').trim());
const SLOTS = ['morning', 'evening', 'full'];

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

/** تاريخ بصيغة YYYY-MM-DD من نص أو Date (pg يرجع عمود date كائن Date). */
function isoOf(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

function money(n) {
  return Number(n || 0).toLocaleString('en-US');
}

/* حدّان مستقلان: صفحات عامة كثيرة الطلب، وحاسبة بلا تسجيل دخول. */
const pageLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.PAGE_RATE_LIMIT || 400),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'طلبات كثيرة على هذه الصفحة. جرّب بعد شوي' },
});

const calcLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: Number(process.env.CALC_RATE_LIMIT || 40),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'استخدمت الحاسبة كثير من هذا الجهاز — جرّب بعد ساعة' },
});

const rsvpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.RSVP_RATE_LIMIT || 60),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'محاولات كثيرة — جرّب بعد ربع ساعة' },
});

/* ═══════════════════════ صفحات عامة (HTML) ═══════════════════════ */

/** ترميز HTML: كل نص من المستخدم يمر من هنا قبل الرسم. */
function H(value) {
  return String(value === undefined || value === null ? '' : value).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])
  );
}

const FONT_CSS = `
@font-face{font-family:Amiri;src:url(${FRONTEND_BASE}/assets/fonts/amiri-arabic-700.woff2) format('woff2');font-weight:700;font-display:swap}
@font-face{font-family:Tajawal;src:url(${FRONTEND_BASE}/assets/fonts/tajawal-arabic-400.woff2) format('woff2');font-weight:400;font-display:swap}
@font-face{font-family:Tajawal;src:url(${FRONTEND_BASE}/assets/fonts/tajawal-arabic-700.woff2) format('woff2');font-weight:700;font-display:swap}`;

function pageCss() {
  return `<style>${FONT_CSS}
*{box-sizing:border-box}
body{margin:0;padding:22px 18px 34px;background:#fdf6f2;color:#2f2a2a;font-family:Tajawal,system-ui,sans-serif;line-height:1.7}
.card{max-width:430px;margin:0 auto;background:#fff;border:1px solid #f0e2dd;border-radius:22px;padding:22px 18px;box-shadow:0 10px 26px rgba(200,93,112,.08)}
.brand{font-family:Amiri,serif;font-weight:700;font-size:15px;color:#c85d70;letter-spacing:.5px;margin:0 0 14px;display:flex;align-items:center;gap:8px}
.mono{width:30px;height:30px;border-radius:10px;background:#fbe9ec;color:#c85d70;display:flex;align-items:center;justify-content:center;font-size:16px}
h1{font-family:Amiri,serif;font-size:25px;margin:0 0 6px;line-height:1.35}
.chip{display:inline-block;background:#fbe9ec;color:#a8455a;border-radius:999px;padding:3px 12px;font-size:12px;font-weight:700;margin:0 0 12px}
.when{font-size:17px;font-weight:700;margin:10px 0 2px}
.where{font-size:14px;color:#7c6f6b;margin:0 0 14px}
.msg{font-size:14px;color:#4a4140;background:#fff8f4;border:1px dashed #f0dcd4;border-radius:14px;padding:12px;margin:12px 0}
.btn{display:block;text-align:center;text-decoration:none;border-radius:16px;padding:14px 12px;font-weight:700;font-size:15px;margin:10px 0 0;border:1px solid transparent}
.btn.main{background:#c85d70;color:#fff}
.btn.ghost{background:#fff;border-color:#f0dcd4;color:#a8455a}
.btn.green{background:#2f7d5b;color:#fff}
.row{display:flex;gap:10px;flex-wrap:wrap}
.row .btn{flex:1 1 46%}
.note{font-size:11.5px;color:#9b8d88;margin-top:14px;text-align:center;line-height:1.6}
.stat{display:flex;gap:8px;margin:14px 0 4px}
.stat div{flex:1;background:#fff8f4;border:1px solid #f0e2dd;border-radius:14px;padding:9px 6px;text-align:center}
.stat b{display:block;font-size:16px;color:#a8455a}
.stat span{font-size:10.5px;color:#7c6f6b}
form{margin:0}
label{font-size:13px;font-weight:700;display:block;margin:12px 0 6px}
select{width:100%;padding:12px;border-radius:14px;border:1px solid #ead9d2;background:#fff;font-family:inherit;font-size:15px}
.ok{background:#eef7f1;border:1px solid #cfe6d8;color:#225f45;border-radius:14px;padding:12px;font-size:13.5px;margin:10px 0}
.warn{background:#fff5e8;border:1px solid #f2ddbd;color:#8a5a16;border-radius:14px;padding:12px;font-size:13px;margin:10px 0}
.pct{height:10px;background:#f4e7e2;border-radius:999px;overflow:hidden;margin:8px 0 4px}
.pct i{display:block;height:100%;background:linear-gradient(90deg,#2f7d5b,#63b98c)}
.img{width:100%;border-radius:16px;display:block;margin:4px 0 8px}
.foot{margin-top:18px;text-align:center;font-size:11px;color:#a99a95}
</style>`;
}

function renderPage(res, opts) {
  const o = opts || {};
  res.status(o.status || 200);
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  // الصفحة تحتاج خطوطاً وأنماطاً فقط؛ بلا سكربتات إطلاقاً (form عادي للـRSVP).
  res.setHeader(
    'Content-Security-Policy',
    `default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src ${FRONTEND_BASE}; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`
  );
  const og = [
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="مناسباتك">`,
    `<meta property="og:title" content="${H(o.title || 'مناسباتك')}">`,
    `<meta property="og:description" content="${H(o.desc || '')}">`,
    o.ogImage ? `<meta property="og:image" content="${H(o.ogImage)}">` : '',
    o.canonical ? `<meta property="og:url" content="${H(o.canonical)}">` : '',
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="theme-color" content="#c85d70">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1">`,
  ].join('');
  res.send(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${H(o.title || 'مناسباتك')}</title>${og}${pageCss()}</head><body><div class="card"><div class="brand"><span class="mono">م</span> مناسباتك</div>${o.body || ''}<div class="foot">مناسباتك · كل مناسبتك في مكان واحد</div></div></body></html>`);
}

function brandIcon() {
  return `${FRONTEND_BASE}/assets/icon-512.png`;
}

/* ═════════════════════════ ٥) دفتر مناسبتك ═════════════════════════ */

const DEFAULT_CATEGORIES = ['القاعة', 'الكوشة والإضاءة', 'الضيافة', 'التصوير', 'الصوت والفنون', 'الدعوات والهدايا', 'أخرى'];

function notebookRowJson(row) {
  return {
    id: row.id,
    title: row.title,
    occasion: row.occasion,
    event_date: row.event_date || null,
    slot: row.slot,
    hall_id: row.hall_id || null,
    hall_name: row.hall_name || null,
    venue_name: row.venue_name || '',
    budget: Number(row.budget || 0),
  };
}

function itemJson(row) {
  return {
    id: row.id,
    category: row.category,
    label: row.label,
    amount_est: Number(row.amount_est || 0),
    amount_paid: Number(row.amount_paid || 0),
    state: row.state,
    source: row.source,
    booking_id: row.booking_id || null,
    quote_id: row.quote_id || null,
    note: row.note || '',
  };
}

const ITEM_SELECT = `
  SELECT i.id, i.category, i.label, i.amount_est, i.amount_paid, i.state, i.source,
         i.booking_id, i.quote_id, i.note, i.position
    FROM notebook_items i`;

/** يجيب دفتر العميل الفعّال، وينشئه من أول حجز/مناسبة إن ما كان موجود. */
async function ensureNotebook(userId) {
  let nb = await db.get(
    `SELECT n.*, h.name AS hall_name FROM notebooks n LEFT JOIN halls h ON h.id = n.hall_id
      WHERE n.customer_id = $1 AND n.is_active ORDER BY n.id DESC LIMIT 1`,
    [userId]
  );
  if (nb) return nb;

  const booking = await db.get(
    `SELECT b.date::text AS date, b.slot, b.hall_id, b.occasion, b.guests, h.name AS hall_name
       FROM bookings b JOIN halls h ON h.id = b.hall_id
      WHERE b.customer_id = $1 AND b.status IN ('requested', 'confirmed') AND b.date >= $2::date
      ORDER BY b.date ASC LIMIT 1`,
    [userId, adenToday()]
  );

  const title = booking ? `مناسبة ${booking.hall_name}` : 'مناسبتي';
  const occasion = booking && occasionOk(booking.occasion) ? booking.occasion : 'عرس';
  const created = await db.get(
    `INSERT INTO notebooks (customer_id, title, occasion, event_date, slot, hall_id, venue_name, tickets_enabled)
     VALUES ($1,$2,$3,$4::date,$5,$6,$7,$3 IN ('مؤتمر','معرض','تخرج'))
     ON CONFLICT DO NOTHING
     RETURNING id`,
    [userId, title, occasion, booking ? booking.date : null, booking ? booking.slot : 'full', booking ? booking.hall_id : null, booking ? booking.hall_name : null]
  );
  nb = await db.get(
    `SELECT n.*, h.name AS hall_name, h.area AS hall_area FROM notebooks n LEFT JOIN halls h ON h.id = n.hall_id
      WHERE n.customer_id = $1 AND n.is_active ORDER BY n.id DESC LIMIT 1`,
    [userId]
  );
  if (!nb && created) nb = await db.get(`SELECT * FROM notebooks WHERE id = $1`, [created.id]);
  return nb;
}

/** الدفتر يجيب حجوزاته وعروضه المقبولة تلقائياً — بلا ما يكتب العميل شي. */
async function syncNotebook(nb) {
  const bookings = await db.all(
    `SELECT b.id, b.price, b.deposit_amount, b.deposit_state, b.status, b.date::text AS date, b.slot,
            h.name AS hall_name
       FROM bookings b JOIN halls h ON h.id = b.hall_id
      WHERE b.customer_id = $1 AND b.status IN ('requested', 'confirmed')
        AND b.date >= ($2::date - interval '1 day')
      ORDER BY b.date ASC`,
    [nb.customer_id, adenToday()]
  );

  for (const b of bookings) {
    const paid = b.deposit_state === 'paid' ? Number(b.deposit_amount || 0) : 0;
    const label = `حجز ${b.hall_name} · ${dateAr(b.date)}`;
    await db.query(
      `INSERT INTO notebook_items (notebook_id, category, label, amount_est, amount_paid, state, source, booking_id)
       VALUES ($1,'القاعة',$2,$3,$4,$5,'booking',$6)
       ON CONFLICT (notebook_id, booking_id) WHERE booking_id IS NOT NULL
       DO UPDATE SET label = EXCLUDED.label,
                     amount_est = EXCLUDED.amount_est,
                     amount_paid = GREATEST(notebook_items.amount_paid, EXCLUDED.amount_paid),
                     state = CASE WHEN notebook_items.state = 'cancelled' THEN notebook_items.state ELSE EXCLUDED.state END,
                     updated_at = now()`,
      [nb.id, label, Number(b.price || 0), paid, b.status === 'confirmed' ? 'reserved' : 'planned', b.id]
    );
  }

  // عروض السعر المفتوحة: تُسجّل بنداً «بانتظار قرارك» بقيمة العرض.
  const quotes = await db.all(
    `SELECT q.id, q.price, h.name AS hall_name
       FROM quotes q
       JOIN quote_requests qr ON qr.id = q.request_id
       JOIN halls h ON h.id = q.hall_id
      WHERE qr.customer_id = $1 AND q.status = 'offered' AND qr.status = 'open'
      ORDER BY q.price ASC`,
    [nb.customer_id]
  );
  for (const q of quotes) {
    await db.query(
      `INSERT INTO notebook_items (notebook_id, category, label, amount_est, state, source, quote_id, note)
       VALUES ($1,'القاعة',$2,$3,'planned','quote',$4,'عرض سعر — حوّله إلى حجز أو اتركه')
       ON CONFLICT (notebook_id, quote_id) WHERE quote_id IS NOT NULL
       DO UPDATE SET amount_est = EXCLUDED.amount_est, label = EXCLUDED.label, updated_at = now()`,
      [nb.id, `عرض سعر ${q.hall_name} · ${money(q.price)} ريال`, Number(q.price || 0), q.id]
    );
  }

  // عروض انتهت أو تحوّلت: نحذف بند العرض (الحجز صار له بنده).
  await db.query(
    `DELETE FROM notebook_items i
      WHERE i.notebook_id = $1 AND i.source = 'quote' AND i.state <> 'cancelled'
        AND NOT EXISTS (
          SELECT 1 FROM quotes q JOIN quote_requests qr ON qr.id = q.request_id
           WHERE q.id = i.quote_id AND q.status = 'offered' AND qr.status = 'open')`,
    [nb.id]
  );
  return nb;
}

function notebookJson(nb, items) {
  const active = items.filter((i) => i.state !== 'cancelled');
  const estimated = active.reduce((s, i) => s + Number(i.amount_est || 0), 0);
  const paid = active.reduce((s, i) => s + Number(i.amount_paid || 0), 0);
  const budget = Number(nb.budget || 0);
  const done = active.filter((i) => i.state === 'done').length;
  const total = active.length;
  const percent = total ? Math.round((done / total) * 100) : 0;

  const catMap = new Map();
  for (const name of DEFAULT_CATEGORIES) catMap.set(name, { category: name, total: 0, done: 0, estimated: 0, paid: 0 });
  for (const i of active) {
    if (!catMap.has(i.category)) catMap.set(i.category, { category: i.category, total: 0, done: 0, estimated: 0, paid: 0 });
    const c = catMap.get(i.category);
    c.total += 1;
    if (i.state === 'done') c.done += 1;
    c.estimated += Number(i.amount_est || 0);
    c.paid += Number(i.amount_paid || 0);
  }
  const categories = [...catMap.values()].filter((c) => c.total > 0 || DEFAULT_CATEGORIES.includes(c.category));

  let completion = 'ابدأ بإضافة بنود مناسبتك — القاعة، الكوشة، الضيافة…';
  if (total && done === total) completion = `خلصت كل بنود مناسبتك (${total}) — مبروك، جهّزتك كاملة.`;
  else if (total) completion = `خلصت ${done} من ${total} بند — باقي ${total - done}.`;

  return {
    ...notebookRowJson(nb),
    items: items.map(itemJson),
    totals: {
      estimated,
      paid,
      remaining: budget - paid,
      over_budget: paid > budget && budget > 0,
      budget_set: budget > 0,
    },
    categories,
    completion: { done, total, percent, line: completion },
    card: { slug: nb.card_slug || null, enabled: Boolean(nb.card_enabled) },
  };
}

async function loadNotebook(userId) {
  const nb = await ensureNotebook(userId);
  if (!nb) return null;
  await syncNotebook(nb);
  const items = await db.all(`${ITEM_SELECT} WHERE i.notebook_id = $1 ORDER BY i.position, i.id`, [nb.id]);
  return { nb, items };
}

/* GET /api/notebook — دفتر العميل كامل: بنود، ميزانية، مصروف، متبقي، قائمة تحقق. */
router.get('/api/notebook', auth.requireAuth, asyncRoute(async (req, res) => {
  const loaded = await loadNotebook(req.user.id);
  if (!loaded) return fail(res, 404, 'ما قدرنا نفتح دفترك — جرّب من جديد');
  res.json({ notebook: notebookJson(loaded.nb, loaded.items) });
}));

/* PATCH /api/notebook — عنوان/نوع/تاريخ/فترة/مكان/ميزانية. */
router.patch('/api/notebook', auth.requireAuth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const nb = await ensureNotebook(req.user.id);
  if (!nb) return fail(res, 404, 'ما قدرنا نفتح دفترك — جرّب من جديد');

  const sets = [];
  const vals = [nb.id];
  const push = (sql, value) => { vals.push(value); sets.push(`${sql} = $${vals.length}`); };

  if (body.title !== undefined) {
    const title = cleanText(body.title, 80);
    if (!title) return fail(res, 400, 'اكتب اسم المناسبة');
    push('title', title);
  }
  if (body.occasion !== undefined) {
    if (!occasionOk(body.occasion)) return fail(res, 400, 'نوع المناسبة غير معروف');
    push('occasion', String(body.occasion).trim());
  }
  if (body.event_date !== undefined) {
    if (body.event_date === null || body.event_date === '') push('event_date', null);
    else {
      const d = isoDate(body.event_date);
      if (!d) return fail(res, 400, 'تاريخ المناسبة غير صحيح');
      if (d < addDays(adenToday(), -365)) return fail(res, 400, 'التاريخ قديم مرة');
      push('event_date', d);
    }
  }
  if (body.slot !== undefined) {
    if (!SLOTS.includes(String(body.slot))) return fail(res, 400, 'الفترة غير صحيحة');
    push('slot', String(body.slot));
  }
  if (body.venue_name !== undefined) push('venue_name', cleanText(body.venue_name, 120));
  if (body.hall_id !== undefined) {
    const hid = body.hall_id === null || body.hall_id === '' ? null : toInt(body.hall_id);
    if (hid) {
      const hall = await db.get('SELECT id, name FROM halls WHERE id = $1 AND status = $2', [hid, 'published']);
      if (!hall) return fail(res, 400, 'الصالة غير موجودة');
      push('hall_id', hid);
      push('venue_name', hall.name);
    } else {
      push('hall_id', null);
    }
  }
  if (body.budget !== undefined) {
    const b = body.budget === null || body.budget === '' ? 0 : toInt(body.budget, -1);
    if (b === null || b < 0 || b > 500000000) return fail(res, 400, 'الميزانية غير منطقية');
    push('budget', b);
  }
  if (!sets.length) return fail(res, 400, 'ما فيه شي نحدّثه');
  sets.push('updated_at = now()');
  await db.query(`UPDATE notebooks SET ${sets.join(', ')} WHERE id = $1`, vals);

  const loaded = await loadNotebook(req.user.id);
  res.json({ notebook: notebookJson(loaded.nb, loaded.items), message: 'تم حفظ بيانات مناسبتك' });
}));

/* POST /api/notebook/items — بند جديد في الدفتر. */
router.post('/api/notebook/items', auth.requireAuth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const nb = await ensureNotebook(req.user.id);
  if (!nb) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  const label = cleanText(body.label, 120);
  if (!label) return fail(res, 400, 'اكتب اسم البند');
  const category = cleanText(body.category, 40) || 'أخرى';
  const est = body.amount_est === undefined || body.amount_est === '' ? 0 : toInt(body.amount_est, -1);
  const paid = body.amount_paid === undefined || body.amount_paid === '' ? 0 : toInt(body.amount_paid, -1);
  const state = ['planned', 'reserved', 'done', 'cancelled'].includes(String(body.state || '')) ? String(body.state) : 'planned';
  if (est === null || est < 0 || est > 500000000) return fail(res, 400, 'المبلغ المقدّر غير منطقي');
  if (paid === null || paid < 0 || paid > 500000000) return fail(res, 400, 'المبلغ المدفوع غير منطقي');

  const count = await db.get('SELECT count(*)::int AS n FROM notebook_items WHERE notebook_id = $1', [nb.id]);
  if (count.n >= 300) return fail(res, 409, 'الدفتر مليان — 300 بند كافية');

  const row = await db.get(
    `INSERT INTO notebook_items (notebook_id, category, label, amount_est, amount_paid, state, note, position)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [nb.id, category, label, est, paid, state, cleanText(body.note, 300), count.n]
  );
  const loaded = await loadNotebook(req.user.id);
  res.status(201).json({ item: itemJson(await db.get(`${ITEM_SELECT} WHERE i.id = $1`, [row.id])), notebook: notebookJson(loaded.nb, loaded.items) });
}));

/** يجيب بنداً بصلاحية صاحبه فقط؛ يرجع null ويرسل 404/403 عند اللزوم. */
async function ownItem(req, res) {
  const id = toInt(req.params.id);
  if (!id) { fail(res, 400, 'رقم البند غير صحيح'); return null; }
  const row = await db.get(
    `SELECT i.*, n.customer_id FROM notebook_items i JOIN notebooks n ON n.id = i.notebook_id WHERE i.id = $1`,
    [id]
  );
  if (!row) { fail(res, 404, 'البند غير موجود'); return null; }
  if (row.customer_id !== req.user.id) { fail(res, 403, 'هذا البند مو لك'); return null; }
  return row;
}

/* PATCH /api/notebook/items/:id — تعديل بند (المبلغ، الحالة، الاسم، القسم). */
router.patch('/api/notebook/items/:id', auth.requireAuth, asyncRoute(async (req, res) => {
  const row = await ownItem(req, res);
  if (!row) return undefined;
  const body = req.body || {};
  const sets = [];
  const vals = [row.id];
  const push = (sql, value) => { vals.push(value); sets.push(`${sql} = $${vals.length}`); };

  if (body.label !== undefined) {
    const label = cleanText(body.label, 120);
    if (!label) return fail(res, 400, 'اسم البند ما يكون فاضي');
    push('label', label);
  }
  if (body.category !== undefined) push('category', cleanText(body.category, 40) || 'أخرى');
  if (body.amount_est !== undefined) {
    const v = body.amount_est === '' ? 0 : toInt(body.amount_est, -1);
    if (v === null || v < 0) return fail(res, 400, 'المبلغ المقدّر غير صحيح');
    push('amount_est', v);
  }
  if (body.amount_paid !== undefined) {
    const v = body.amount_paid === '' ? 0 : toInt(body.amount_paid, -1);
    if (v === null || v < 0) return fail(res, 400, 'المبلغ المدفوع غير صحيح');
    push('amount_paid', v);
  }
  if (body.state !== undefined) {
    if (!['planned', 'reserved', 'done', 'cancelled'].includes(String(body.state))) return fail(res, 400, 'حالة البند غير معروفة');
    push('state', String(body.state));
  }
  if (body.note !== undefined) push('note', cleanText(body.note, 300));
  if (!sets.length) return fail(res, 400, 'ما فيه شي نحدّثه');
  sets.push('updated_at = now()');
  await db.query(`UPDATE notebook_items SET ${sets.join(', ')} WHERE id = $1`, vals);

  const loaded = await loadNotebook(req.user.id);
  res.json({ item: itemJson(await db.get(`${ITEM_SELECT} WHERE i.id = $1`, [row.id])), notebook: notebookJson(loaded.nb, loaded.items) });
}));

/* POST /api/notebook/items/:id/pay — تسجيل دفعة على بند (يُجمع على المدفوع). */
router.post('/api/notebook/items/:id/pay', auth.requireAuth, asyncRoute(async (req, res) => {
  const row = await ownItem(req, res);
  if (!row) return undefined;
  const amount = toInt((req.body || {}).amount, -1);
  if (amount === null || amount <= 0 || amount > 500000000) return fail(res, 400, 'اكتب مبلغاً صحيحاً');
  const paid = Number(row.amount_paid || 0) + amount;
  const state = row.state === 'cancelled' ? 'cancelled' : (Number(row.amount_est || 0) > 0 && paid >= Number(row.amount_est) ? 'done' : 'reserved');
  await db.query(
    `UPDATE notebook_items SET amount_paid = $2, state = $3, updated_at = now() WHERE id = $1`,
    [row.id, paid, state]
  );
  const loaded = await loadNotebook(req.user.id);
  res.json({ item: itemJson(await db.get(`${ITEM_SELECT} WHERE i.id = $1`, [row.id])), notebook: notebookJson(loaded.nb, loaded.items), message: `تم تسجيل ${money(amount)} ريال مدفوعة` });
}));

/* DELETE /api/notebook/items/:id — حذف بند يدوي، أو بند حجز صار حجزه غير موجود. */
router.delete('/api/notebook/items/:id', auth.requireAuth, asyncRoute(async (req, res) => {
  const row = await ownItem(req, res);
  if (!row) return undefined;
  if (row.source === 'booking' && row.booking_id) {
    const live = await db.get('SELECT id FROM bookings WHERE id = $1', [row.booking_id]);
    if (live) return fail(res, 409, 'بند الحجز مربوط بحجزك — ألغِ الحجز نفسه بدل حذفه');
  }
  await db.query('DELETE FROM notebook_items WHERE id = $1', [row.id]);
  const loaded = await loadNotebook(req.user.id);
  res.json({ ok: true, notebook: notebookJson(loaded.nb, loaded.items) });
}));

/* DELETE /api/quotes/:id — العميل يحذف طلب عرض سعر ما عاد يبيه (بلا عروض سارية). */
router.delete('/api/quotes/:id', auth.requireAuth, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return fail(res, 400, 'رقم الطلب غير صحيح');
  const request = await db.get('SELECT id, customer_id, status FROM quote_requests WHERE id = $1', [id]);
  if (!request) return fail(res, 404, 'الطلب غير موجود');
  if (request.customer_id !== req.user.id) return fail(res, 403, 'هذا الطلب مو لك');
  const live = await db.get(
    `SELECT count(*)::int AS n FROM quotes q JOIN halls h ON h.id = q.hall_id
      WHERE q.request_id = $1 AND q.status IN ('offered', 'accepted')`,
    [id]
  );
  if (Number(live.n) > 0) return fail(res, 409, 'فيه عرض سعر ساري على هذا الطلب — قرّره أو اتركه');
  await db.query('DELETE FROM quotes WHERE request_id = $1', [id]);
  await db.query('DELETE FROM quote_requests WHERE id = $1', [id]);
  res.json({ ok: true, message: 'انحذف طلب عرض السعر' });
}));

/* ═════════════════════════ ٦) حاسبة مناسبتك ═════════════════════════ */

let priceCache = { at: 0, data: null };

/** أسعار «تبدأ من» المنشورة فعلاً: أرخص صالة/مزوّد لكل قسم. */
async function calculatorPrices() {
  if (priceCache.data && Date.now() - priceCache.at < 10 * 60 * 1000) return priceCache.data;

  const halls = await db.all(
    `SELECT city, min(price_from)::int AS min_price, percentile_cont(0.5) WITHIN GROUP (ORDER BY price_from)::int AS median_price, count(*)::int AS n
       FROM halls
      WHERE status = 'published' AND visible = true AND price_from > 0
      GROUP BY city ORDER BY n DESC`
  );
  const services = await db.all(
    `SELECT category, min(price)::int AS min_price, percentile_cont(0.5) WITHIN GROUP (ORDER BY price)::int AS median_price, count(*)::int AS n
       FROM services
      WHERE status = 'published' AND price > 0
      GROUP BY category ORDER BY n DESC`
  );
  const hallRow = await db.get(
    `SELECT min(price_from)::int AS min_price, percentile_cont(0.5) WITHIN GROUP (ORDER BY price_from)::int AS median_price, count(*)::int AS n
       FROM halls WHERE status = 'published' AND visible = true AND price_from > 0`
  );
  const areaRows = await db.all(
    `SELECT area, count(*)::int AS n, min(price_from)::int AS min_price
       FROM halls WHERE status = 'published' AND visible = true AND price_from > 0
      GROUP BY area ORDER BY n DESC LIMIT 12`
  );

  const data = {
    halls: {
      min: Number(hallRow.min_price || 0),
      median: Number(hallRow.median_price || hallRow.min_price || 0),
      count: Number(hallRow.n || 0),
      by_city: halls.map((r) => ({ city: r.city, min: Number(r.min_price), median: Number(r.median_price), count: Number(r.n) })),
      by_area: areaRows.map((r) => ({ area: r.area, min: Number(r.min_price), count: Number(r.n) })),
    },
    services: services.map((r) => ({ category: r.category, min: Number(r.min_price), median: Number(r.median_price), count: Number(r.n) })),
  };
  priceCache = { at: Date.now(), data };
  return data;
}

const CALC_CAVEAT = 'الأسعار كلها «تبدأ من» من الصالات والمزوّدين المنشورين في مناسباتك، وقد تتغير بالتفاوض أو حسب اليوم والخدمات الإضافية — الحاسبة تقدير للبداية لا عرض سعر ملزم.';

/* GET /api/calculator/prices — أرقام «تبدأ من» المنشورة (عام، بلا تسجيل دخول). */
router.get('/api/calculator/prices', asyncRoute(async (_req, res) => {
  const prices = await calculatorPrices();
  res.json({ prices, caveat: CALC_CAVEAT, currency: 'ريال يمني', updated_at: new Date(priceCache.at).toISOString() });
}));

/* POST /api/calculator — تقدير بلا تسجيل دخول (حدّ لكل IP) وتخزين مجهول للمدخلات. */
router.post('/api/calculator', calcLimiter, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const guests = toInt(body.guests, 0);
  const budget = body.budget === undefined || body.budget === null || body.budget === '' ? null : toInt(body.budget, -1);
  const area = cleanText(body.area, 40);
  const occasion = occasionOk(body.occasion) ? String(body.occasion).trim() : 'عرس';

  if (!guests || guests < 10 || guests > 5000) return fail(res, 400, 'اكتب عدد حضور بين 10 و5000');
  if (budget !== null && (budget === null || budget < 0 || budget > 500000000)) return fail(res, 400, 'الميزانية غير منطقية');

  const prices = await calculatorPrices();
  if (!prices.halls.count) return fail(res, 409, 'ما فيه أسعار منشورة بعد — جرّب لاحقاً');

  let hallMin = prices.halls.min;
  let hallMedian = prices.halls.median;
  let cityLabel = '';
  if (area) {
    const match = prices.halls.by_area.find((a) => String(a.area).includes(area) || area.includes(String(a.area)));
    if (match) { hallMin = Math.min(hallMin, match.min); }
    const cityMatch = prices.halls.by_city.find((c) => String(c.city).includes(area) || area.includes(String(c.city)));
    if (cityMatch) { hallMin = Math.min(hallMin, cityMatch.min); hallMedian = Math.min(hallMedian, cityMatch.median); cityLabel = cityMatch.city; }
  }

  const lines = [];
  lines.push({
    key: 'hall', label: 'القاعة', min: hallMin, max: Math.max(hallMin, hallMedian),
    note: `تبدأ من ${money(hallMin)} ريال — ${prices.halls.count} صالة منشورة${cityLabel ? ' منها في ' + cityLabel : ''}`,
  });

  const serviceLine = (keys, label, cappedAt) => {
    const found = prices.services.filter((s) => keys.some((k) => s.category.includes(k)));
    if (!found.length) return;
    const min = Math.min(...found.map((s) => s.min));
    const max = Math.min(Math.max(...found.map((s) => s.median || s.min)), cappedAt || Number.MAX_SAFE_INTEGER);
    lines.push({ key: label, label, min, max: Math.max(min, max), note: `تبدأ من ${money(min)} ريال (${found.map((s) => s.category).join(' · ')})` });
  };
  serviceLine(['كوشة', 'كوش', 'إضاءة'], 'الكوشة والإضاءة');
  serviceLine(['ضيافة', 'وجبات', 'بوفيه'], 'الضيافة');
  serviceLine(['تصوير', 'مصور'], 'التصوير');
  serviceLine(['صوت', 'دي جي', 'فنانون'], 'الصوت والفنون');

  // الضيافة تُقدَّر بالضيف: نصف تقدير القاعة لكل 100 ضيف، بحد أدنى منطقي.
  const catering = lines.find((l) => l.label === 'الضيافة');
  if (catering) {
    const perGuest = Math.max(1500, Math.round((hallMin * 0.12) / 100));
    catering.min = perGuest * guests;
    catering.max = Math.round(catering.min * 1.6);
    catering.note = `تقدير ${money(perGuest)} ريال للضيف × ${guests} ضيف — يختلف حسب البوفيه أو الوجبات`;
  }

  const totalMin = lines.reduce((s, l) => s + l.min, 0);
  const totalMax = lines.reduce((s, l) => s + l.max, 0);
  const verdict = budget === null ? null
    : budget >= totalMax ? { state: 'green', text: 'ميزانيتك تغطي التقدير الأعلى — عندك هامش للتفاوض والإضافات.' }
      : budget >= totalMin ? { state: 'amber', text: 'ميزانيتك تغطي التقدير الأقل، وتحتاج تفاوضاً للوصول للأعلى.' }
        : { state: 'red', text: 'الميزانية أقل من التقدير الأقل — قلّل الضيوف أو ابدأ بالقاعة فقط وأضف الباقي لاحقاً.' };

  // تخزين مجهول تماماً: مدخلات الحاسبة فقط، بلا حساب ولا IP ولا رمز جهاز.
  await db.query(
    `INSERT INTO calculator_events (guests, budget, area, occasion, halls_count, estimate_min, estimate_max)
     VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [guests, budget, area, occasion, prices.halls.count, totalMin, totalMax]
  );

  const share = [
    `حسبت تكلفة ${occasion} لـ${guests} ضيف على مناسباتك:`,
    `تبدأ من ${money(totalMin)} ريال، وقد توصل ${money(totalMax)} ريال.`,
    cityLabel ? `المنطقة: ${cityLabel}` : '',
    'احسب مناسبتك أنت: https://eyheen-ursak-site.onrender.com',
  ].filter(Boolean).join('\n');

  res.json({
    lines,
    guests,
    budget,
    area,
    occasion,
    total: { min: totalMin, max: totalMax },
    verdict,
    caveat: CALC_CAVEAT,
    share_text: share,
    share_link: `https://wa.me/?text=${encodeURIComponent(share)}`,
  });
}));

/* ═════════════════════════ ٧) دعوة الضيوف ═════════════════════════ */

/* ─── بيانات الدعوة: سجل واحد لكل مناسبة، وكل نص دعوة يُبنى منه ─── */

/** الافتراضي المعروض قبل الحفظ: يُعبّى من الحجز/الصالة المرتبطة إن وجدت. */
function inviteDefaults(nb) {
  const n = nb || {};
  const place = [n.venue_name || n.hall_name || '', n.hall_area || '']
    .map((s) => String(s || '').trim()).filter(Boolean).join(' · ');
  return {
    occasion_name: String(n.title || '').trim() || 'مناسبتي',
    date_text: dateAr(n.event_date),
    time_text: SLOT_AR[n.slot] || '',
    place,
    welcome: '',
  };
}

/** يقرأ سجل الدعوة (أو يرجّع الافتراضي إن لم يُحفظ بعد) — سجل واحد لكل دفتر. */
async function loadInvite(nb) {
  const defaults = inviteDefaults(nb);
  const row = await db.get('SELECT * FROM invitation_settings WHERE notebook_id = $1', [nb && nb.id]);
  if (!row) return { saved: false, settings: defaults, defaults, updated_at: null };
  return {
    saved: true,
    settings: {
      occasion_name: String(row.occasion_name || '').trim() || defaults.occasion_name,
      date_text: row.date_text || '',
      time_text: row.time_text || '',
      place: row.place || '',
      welcome: row.welcome || '',
    },
    defaults,
    updated_at: stamp(row.updated_at),
  };
}

/** نفس السجل من رقم الدفتر (لمسارات لا تمر على ensureNotebook). */
async function inviteForNotebook(notebookId) {
  const nb = await db.get(
    `SELECT n.*, h.name AS hall_name, h.area AS hall_area FROM notebooks n LEFT JOIN halls h ON h.id = n.hall_id WHERE n.id = $1`,
    [notebookId]
  );
  return (await loadInvite(nb || {})).settings;
}

/**
 * نص الدعوة لضيف واحد — نفس ترتيب الأسطر في الواجهة (المعاينة الحيّة) والخادم:
 * تحية الضيف، اسم المناسبة، التاريخ والوقت، المكان، سطر صاحب المناسبة، ثم رابطه الخاص.
 */
function inviteText(name, url, v) {
  const s = v || {};
  const out = [`السلام عليكم ${String(name || '').trim() || 'ضيفنا العزيز'}، تشرفنا بدعوتك`];
  const when = [s.date_text, s.time_text].map((x) => String(x || '').trim()).filter(Boolean).join(' · ');
  const head = s.occasion_name ? (when ? `«${s.occasion_name}» — ${when}` : `«${s.occasion_name}»`) : when;
  if (head) out.push(head);
  if (s.place) out.push(`المكان: ${s.place}`);
  if (s.welcome) out.push(String(s.welcome).trim());
  out.push(`رابطك الخاص لتأكيد الحضور: ${url}`);
  return out.join('\n');
}

function guestJson(g, nb, invite) {
  const rsvp = `${PUBLIC_BASE}/r/${g.token}`;
  const message = inviteText(g.name, rsvp, invite);
  return {
    id: g.id,
    name: g.name,
    phone: g.phone,
    status: g.status,
    headcount: Number(g.headcount || 0),
    note: g.note || '',
    replied_at: stamp(g.replied_at),
    rsvp_url: rsvp,
    message,
    wa_link: waLink(g.phone, message),
  };
}

/* GET /api/invitation — بيانات الدعوة المحفوظة + الافتراضي المعروض قبل الحفظ. */
router.get('/api/invitation', auth.requireAuth, asyncRoute(async (req, res) => {
  const loaded = await loadNotebook(req.user.id);
  if (!loaded) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  const inv = await loadInvite(loaded.nb);
  res.json({
    invitation: inv.settings,
    saved: inv.saved,
    defaults: inv.defaults,
    updated_at: inv.updated_at,
    notebook: notebookRowJson(loaded.nb),
  });
}));

/** يحفظ الجسم على سجل الدعوة: كل حقل موجود يُحدَّث، والباقي يبقى كما هو. */
async function saveInvite(req, res) {
  const body = req.body || {};
  const loaded = await loadNotebook(req.user.id);
  if (!loaded) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  const nb = loaded.nb;
  const cur = await loadInvite(nb);

  const read = (key, max, fallback) => (body[key] === undefined ? fallback : (cleanText(body[key], max) || ''));
  const next = {
    occasion_name: read('occasion_name', 80, cur.settings.occasion_name),
    date_text: read('date_text', 60, cur.settings.date_text),
    time_text: read('time_text', 40, cur.settings.time_text),
    place: read('place', 120, cur.settings.place),
    welcome: read('welcome', 240, cur.settings.welcome),
  };
  if (!next.occasion_name) return fail(res, 400, 'اكتب اسم المناسبة أو الجهة');

  await db.query(
    `INSERT INTO invitation_settings (notebook_id, occasion_name, date_text, time_text, place, welcome)
     VALUES ($1,$2,$3,$4,$5,$6)
     ON CONFLICT (notebook_id) DO UPDATE SET
       occasion_name = EXCLUDED.occasion_name,
       date_text     = EXCLUDED.date_text,
       time_text     = EXCLUDED.time_text,
       place         = EXCLUDED.place,
       welcome       = EXCLUDED.welcome,
       updated_at    = now()`,
    [nb.id, next.occasion_name, next.date_text, next.time_text, next.place, next.welcome]
  );

  const fresh = await loadInvite(nb);
  res.json({
    invitation: fresh.settings,
    saved: true,
    defaults: fresh.defaults,
    updated_at: fresh.updated_at,
    message: 'انحفظت بيانات الدعوة — كل دعوة بعدها تطلع منها',
  });
}

/* PUT /api/invitation — حفظ بيانات الدعوة لمناسبتك (سجل واحد لكل مناسبة). */
router.put('/api/invitation', auth.requireAuth, asyncRoute(saveInvite));
/* PATCH /api/invitation — تعديل جزئي: يكفي ترسل اللي تغيّر. */
router.patch('/api/invitation', auth.requireAuth, asyncRoute(saveInvite));

/* GET /api/guests — لوحة الدعوة: مؤكد/معتذر/لم يرد + عدد الحضور المؤكد. */
router.get('/api/guests', auth.requireAuth, asyncRoute(async (req, res) => {
  const loaded = await loadNotebook(req.user.id);
  if (!loaded) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  const { nb } = loaded;
  const rows = await db.all('SELECT * FROM guests WHERE notebook_id = $1 ORDER BY status, name', [nb.id]);
  const confirmed = rows.filter((g) => g.status === 'confirmed');
  const invite = (await loadInvite(nb)).settings;
  res.json({
    guests: rows.map((g) => guestJson(g, nb, invite)),
    counts: {
      total: rows.length,
      confirmed: confirmed.length,
      declined: rows.filter((g) => g.status === 'declined').length,
      pending: rows.filter((g) => g.status === 'pending').length,
      confirmed_headcount: confirmed.reduce((s, g) => s + Number(g.headcount || 0), 0),
    },
    notebook: notebookRowJson(nb),
  });
}));

/** يفكّ نص الأرقام الملصوق إلى ضيوف: كل سطر «اسم 77xxxxxxx» أو «77xxxxxxx، اسم». */
function parseGuestText(text) {
  const out = [];
  const seen = new Set();
  const lines = String(text || '').split(/[\n\r]+/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/(\+?967|0)?7\d{8}|(\+?967|0)?\d{9,12}/);
    if (!m) continue;
    const phone = normalizePhone(m[0]);
    if (!/^\d{7,15}$/.test(phone) || seen.has(phone)) continue;
    seen.add(phone);
    const name = line.replace(m[0], '').replace(/[,،\-–—:|]/g, ' ').replace(/\s+/g, ' ').trim() || 'ضيف';
    out.push({ name: name.slice(0, 60), phone });
  }
  return out;
}

/* POST /api/guests — لصق أرقام أو قائمة جاهزة، ويطلع لكل ضيف رابط خاص. */
router.post('/api/guests', auth.requireAuth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const nb = (await loadNotebook(req.user.id)).nb;
  let list = [];
  if (Array.isArray(body.guests)) {
    const seen = new Set();
    for (const g of body.guests.slice(0, 300)) {
      const phone = normalizePhone(g && g.phone);
      if (!/^\d{7,15}$/.test(phone) || seen.has(phone)) continue;
      seen.add(phone);
      list.push({ name: (cleanText(g.name, 60) || 'ضيف'), phone });
    }
  } else {
    list = parseGuestText(body.text).slice(0, 300);
  }
  if (!list.length) return fail(res, 400, 'ما لقينا أرقاماً في النص — كل سطر: اسم ورقم');

  const count = await db.get('SELECT count(*)::int AS n FROM guests WHERE notebook_id = $1', [nb.id]);
  const room = Math.max(0, 500 - Number(count.n || 0));
  if (!room) return fail(res, 409, 'وصلت 500 ضيف — احذف غير الضروريين وأضف من جديد');
  list = list.slice(0, room);

  let added = 0;
  let dup = 0;
  for (const g of list) {
    const ins = await db.get(
      `INSERT INTO guests (notebook_id, name, phone, token) VALUES ($1,$2,$3,$4)
       ON CONFLICT (notebook_id, phone) DO NOTHING RETURNING id`,
      [nb.id, g.name, g.phone, newCode('g')]
    );
    if (ins) added += 1; else dup += 1;
  }
  const rows = await db.all('SELECT * FROM guests WHERE notebook_id = $1 ORDER BY id DESC LIMIT 300', [nb.id]);
  const invite = (await loadInvite(nb)).settings;
  res.status(201).json({
    added,
    duplicates: dup,
    guests: rows.map((g) => guestJson(g, nb, invite)),
    message: `أضفنا ${added} ضيف${dup ? ` و${dup} رقم موجود مسبقاً` : ''} — لكل واحد رابط دعوة خاص.`,
  });
}));

/** ضيف بصلاحية صاحب الدفتر فقط. */
async function ownGuest(req, res) {
  const id = toInt(req.params.id);
  if (!id) { fail(res, 400, 'رقم الضيف غير صحيح'); return null; }
  const row = await db.get(
    `SELECT g.*, n.customer_id, n.title, n.event_date FROM guests g JOIN notebooks n ON n.id = g.notebook_id WHERE g.id = $1`,
    [id]
  );
  if (!row) { fail(res, 404, 'الضيف غير موجود'); return null; }
  if (row.customer_id !== req.user.id) { fail(res, 403, 'هذا الضيف مو في دفترك'); return null; }
  return row;
}

/* PATCH /api/guests/:id — تعديل الاسم/العدد أو تسجيل رد يدوي (حضر شخص أو اعتذر بالتلفون). */
router.patch('/api/guests/:id', auth.requireAuth, asyncRoute(async (req, res) => {
  const row = await ownGuest(req, res);
  if (!row) return undefined;
  const body = req.body || {};
  const sets = [];
  const vals = [row.id];
  const push = (sql, v) => { vals.push(v); sets.push(`${sql} = $${vals.length}`); };
  if (body.name !== undefined) {
    const name = cleanText(body.name, 60);
    if (!name) return fail(res, 400, 'اسم الضيف ما يكون فاضي');
    push('name', name);
  }
  if (body.headcount !== undefined) {
    const n = toInt(body.headcount, -1);
    if (n === null || n < 0 || n > 50) return fail(res, 400, 'عدد الأشخاص غير منطقي');
    push('headcount', n);
  }
  if (body.status !== undefined) {
    if (!['pending', 'confirmed', 'declined'].includes(String(body.status))) return fail(res, 400, 'حالة الضيف غير معروفة');
    push('status', String(body.status));
    push('replied_at', String(body.status) === 'pending' ? null : new Date().toISOString());
  }
  if (!sets.length) return fail(res, 400, 'ما فيه شي نحدّثه');
  await db.query(`UPDATE guests SET ${sets.join(', ')} WHERE id = $1`, vals);
  const fresh = await db.get('SELECT * FROM guests WHERE id = $1', [row.id]);
  const invite = await inviteForNotebook(row.notebook_id);
  res.json({ guest: guestJson(fresh, row, invite), message: 'تم تحديث الضيف' });
}));

/* DELETE /api/guests/:id */
router.delete('/api/guests/:id', auth.requireAuth, asyncRoute(async (req, res) => {
  const row = await ownGuest(req, res);
  if (!row) return undefined;
  await db.query('DELETE FROM guests WHERE id = $1', [row.id]);
  res.json({ ok: true });
}));

const formParser = express.urlencoded({ extended: false, limit: '8kb' });

/* GET /r/:token — صفحة الضيف الخاصة: هو فقط، بلا قائمة ضيوف ولا ردود غيره. */
router.get('/r/:token', pageLimiter, asyncRoute(async (req, res) => {
  const token = String(req.params.token || '').slice(0, 60);
  const g = await db.get(
    `SELECT g.id, g.name, g.status, g.headcount, g.attended_at, n.id AS notebook_id, n.tickets_enabled,
            n.title, n.occasion, n.event_date, n.slot,
            n.venue_name, n.card_show_place, h.name AS hall_name, h.area AS hall_area,
            inv.occasion_name AS inv_occasion_name, inv.date_text AS inv_date_text,
            inv.time_text AS inv_time_text, inv.place AS inv_place, inv.welcome AS inv_welcome
       FROM guests g JOIN notebooks n ON n.id = g.notebook_id LEFT JOIN halls h ON h.id = n.hall_id
       LEFT JOIN invitation_settings inv ON inv.notebook_id = n.id
      WHERE g.token = $1`,
    [token]
  );
  if (!g) {
    return renderPage(res, {
      status: 404,
      title: 'رابط الدعوة غير صحيح — مناسباتك',
      body: '<h1>الرابط غير صحيح</h1><p class="where">تأكد من الرابط اللي وصلك في واتساب، أو اطلب من صاحب المناسبة يرسله لك من جديد.</p>',
    });
  }

  // بيانات الدعوة المحفوظة هي المصدر: إن ما انحفظت بعد نرجع لبيانات الدفتر والحجز.
  const hasInv = g.inv_occasion_name !== null && g.inv_occasion_name !== undefined;
  const fallbackPlace = (g.venue_name || g.hall_name || '') + (g.hall_area ? ' · ' + g.hall_area : '');
  const who = hasInv ? g.inv_occasion_name : g.title;
  const when = hasInv ? (g.inv_date_text || '') : dateAr(g.event_date);
  const timeText = hasInv ? (g.inv_time_text || '') : (SLOT_AR[g.slot] || '');
  const place = hasInv ? (g.inv_place || '') : (g.card_show_place ? fallbackPlace : '');
  const welcome = hasInv ? (g.inv_welcome || '') : '';
  const saved = String(req.query.saved || '') === '1';
  // تذكرة الدخول: رابطها مشتق من المناسبة نفسها، وتظهر لو مفعّلة عند صاحبها.
  let ticketUrl = null;
  if (g.tickets_enabled && g.event_date) {
    try {
      const tk = require('./tickets');
      const exp = tk.expiryFor({ event_date: g.event_date });
      if (exp) ticketUrl = `${PUBLIC_BASE}/t/${tk.ticketToken(g.id, g.notebook_id, exp)}`;
    } catch (_) { ticketUrl = null; }
  }
  const statusBanner = g.status === 'confirmed'
    ? `<div class="ok">✓ حضورك مؤكد${g.headcount > 1 ? ` — ${g.headcount} أشخاص` : ''}. تشرفنا.</div>`
    : g.status === 'declined'
      ? '<div class="warn">سجّلنا اعتذارك، ووصل لصاحب المناسبة. يعوّضها الله خير.</div>'
      : '<div class="warn">ما وصلنا ردك بعد — أكّد من الأزرار تحت.</div>';

  renderPage(res, {
    title: `${who} — دعوة خاصة`,
    desc: [when, timeText, place].filter(Boolean).join(' · '),
    canonical: `${PUBLIC_BASE}/r/${token}`,
    body: `
      <h1>${H(who)}</h1>
      <span class="chip">${H(g.occasion)}</span>
      ${when ? `<div class="when">${H(when)}</div>` : ''}
      ${timeText ? `<div class="when" style="font-size:14px;font-weight:400;color:#7c6f6b">${H(timeText)}</div>` : ''}
      ${place ? `<div class="where">${H(place)}</div>` : ''}
      <p style="font-size:14px;margin:12px 0 0">أهلاً ${H(g.name)} — ${H(welcome || 'تشرّفنا بدعوتك')}. من هنا تأكيد حضورك في ثانية:</p>
      ${saved ? '<div class="ok">تم تسجيل ردك، وصاحب المناسبة يشوفه.</div>' : ''}
      ${statusBanner}
      <form method="post" action="/r/${H(token)}">
        <label for="hc">كم شخص فيك؟</label>
        <select id="hc" name="headcount">
          ${[1, 2, 3, 4, 5, 6, 8, 10].map((n) => `<option value="${n}"${Number(g.headcount) === n ? ' selected' : ''}>${n}</option>`).join('')}
        </select>
        <button class="btn green" type="submit" name="action" value="yes">✓ جايك بإذن الله</button>
        <button class="btn ghost" type="submit" name="action" value="no">ما أقدر أوصل</button>
      </form>
      <div class="note">هذه صفحتك الخاصة — ردك ما يشوفه غير صاحب المناسبة، وباقي الضيوف ما يشوفون ردك ولا اسمك.</div>
      ${g.attended_at ? '<div class="ok">✓ تذكرتك انمسحت عند الباب — أهلاً وسهلاً.</div>' : ''}
      ${ticketUrl ? `<a class="btn main" style="background:#c85d70;color:#fff" href="${H(ticketUrl)}">🎟️ تذكرتي — أظهرها عند الباب</a>` : ''}`,
  });
}));

/* POST /r/:token — تسجيل الرد (نموذج HTML عادي، بلا جافاسكربت). */
router.post('/r/:token', rsvpLimiter, formParser, asyncRoute(async (req, res) => {
  const token = String(req.params.token || '').slice(0, 60);
  const action = String((req.body || {}).action || '');
  const headcount = Math.min(10, Math.max(1, toInt((req.body || {}).headcount, 1) || 1));
  const g = await db.get('SELECT id FROM guests WHERE token = $1', [token]);
  if (!g) return res.redirect(303, `/r/${encodeURIComponent(token)}`);
  if (action === 'yes') {
    await db.query(`UPDATE guests SET status = 'confirmed', headcount = $2, replied_at = now() WHERE id = $1`, [g.id, headcount]);
  } else if (action === 'no') {
    await db.query(`UPDATE guests SET status = 'declined', headcount = 0, replied_at = now() WHERE id = $1`, [g.id]);
  }
  res.redirect(303, `/r/${encodeURIComponent(token)}?saved=1`);
}));

/* ═════════════════════════ ٨) بطاقة مناسبتي ═════════════════════════ */

function slugFor(prefix) {
  return prefix + crypto.randomBytes(5).toString('hex');
}

function cardJson(nb) {
  return {
    enabled: Boolean(nb.card_enabled),
    slug: nb.card_slug || null,
    url: nb.card_slug ? `${PUBLIC_BASE}/c/${nb.card_slug}` : null,
    time_text: nb.card_time_text || '',
    message: nb.card_message || '',
    show_place: Boolean(nb.card_show_place),
    title: nb.title,
    occasion: nb.occasion,
    event_date: isoOf(nb.event_date),
    place: nb.card_show_place ? (nb.venue_name || nb.hall_name || '') : '',
  };
}

/* GET /api/card — إعدادات بطاقة العميل ورابطها العام. */
router.get('/api/card', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = (await loadNotebook(req.user.id)).nb;
  res.json({ card: cardJson(nb), notebook: notebookRowJson(nb) });
}));

/* POST /api/card — إنشاء/تشغيل البطاقة (اختياري: ما تنشر إلا لو طلب العميل). */
router.post('/api/card', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = (await loadNotebook(req.user.id)).nb;
  const body = req.body || {};
  const slug = nb.card_slug || slugFor('c');
  await db.query(
    `UPDATE notebooks SET card_slug = $2, card_enabled = true,
            card_time_text = COALESCE($3, card_time_text),
            card_message = COALESCE($4, card_message),
            card_show_place = COALESCE($5, card_show_place),
            updated_at = now()
      WHERE id = $1`,
    [
      nb.id, slug,
      body.time_text === undefined ? null : cleanText(body.time_text, 60),
      body.message === undefined ? null : cleanText(body.message, 240),
      body.show_place === undefined ? null : Boolean(body.show_place),
    ]
  );
  const fresh = await db.get('SELECT * FROM notebooks WHERE id = $1', [nb.id]);
  res.json({ card: cardJson(fresh), message: 'بطاقتك جاهزة — انسخ الرابط وأرسله لمن تحب.' });
}));

/* PATCH /api/card — تعديل نص/وقت/إظهار المكان، أو إيقاف البطاقة. */
router.patch('/api/card', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = (await loadNotebook(req.user.id)).nb;
  const body = req.body || {};
  const sets = [];
  const vals = [nb.id];
  const push = (sql, v) => { vals.push(v); sets.push(`${sql} = $${vals.length}`); };
  if (body.time_text !== undefined) push('card_time_text', cleanText(body.time_text, 60));
  if (body.message !== undefined) push('card_message', cleanText(body.message, 240));
  if (body.show_place !== undefined) push('card_show_place', Boolean(body.show_place));
  if (body.enabled !== undefined) push('card_enabled', Boolean(body.enabled));
  if (!sets.length) return fail(res, 400, 'ما فيه شي نحدّثه');
  sets.push('updated_at = now()');
  await db.query(`UPDATE notebooks SET ${sets.join(', ')} WHERE id = $1`, vals);
  const fresh = await db.get('SELECT * FROM notebooks WHERE id = $1', [nb.id]);
  res.json({ card: cardJson(fresh), message: 'تم تحديث البطاقة' });
}));

function calendarUrl(title, date, details, location) {
  const start = String(date).replace(/-/g, '');
  const end = addDays(date, 1).replace(/-/g, '');
  const params = new URLSearchParams({ action: 'TEMPLATE', text: title, dates: `${start}/${end}`, details: details || '', location: location || '' });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function mapUrl(query) {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`;
}

/* GET /c/:slug — صفحة البطاقة العامة: تقويم وخريطة وog — بلا رقم ولا ميزانية ولا سعر. */
router.get('/c/:slug', pageLimiter, asyncRoute(async (req, res) => {
  const slug = String(req.params.slug || '').slice(0, 40);
  const nb = await db.get(
    `SELECT n.id, n.title, n.occasion, n.event_date, n.slot, n.venue_name, n.card_time_text, n.card_message,
            n.card_show_place, n.card_enabled, h.name AS hall_name, h.area AS hall_area, h.city AS hall_city
       FROM notebooks n LEFT JOIN halls h ON h.id = n.hall_id
      WHERE n.card_slug = $1`,
    [slug]
  );
  if (!nb || !nb.card_enabled) {
    return renderPage(res, {
      status: 404,
      title: 'البطاقة غير متاحة — مناسباتك',
      body: '<h1>البطاقة غير متاحة</h1><p class="where">قد يكون صاحب المناسبة أوقفها أو أن الرابط غير صحيح.</p>',
    });
  }

  const place = nb.card_show_place ? (nb.venue_name || nb.hall_name || '') : '';
  const where = [place, nb.card_show_place ? nb.hall_area : '', nb.card_show_place ? nb.hall_city : ''].filter(Boolean).join(' · ');
  const when = nb.event_date ? dateAr(nb.event_date) : 'التاريخ يُعلن قريباً';
  const timeText = nb.card_time_text || (nb.slot ? SLOT_AR[nb.slot] : '');
  const eventIso = isoOf(nb.event_date);
  const cal = eventIso ? calendarUrl(`${nb.title} — ${nb.occasion}`, eventIso, nb.card_message || '', where) : null;
  const map = where ? mapUrl(where) : null;

  renderPage(res, {
    title: `${nb.title} — ${nb.occasion}`,
    desc: `${when}${timeText ? ' · ' + timeText : ''}${where ? ' · ' + where : ''}`,
    canonical: `${PUBLIC_BASE}/c/${slug}`,
    ogImage: brandIcon(),
    body: `
      <h1>${H(nb.title)}</h1>
      <span class="chip">${H(nb.occasion)}</span>
      <div class="when">${H(when)}</div>
      ${timeText ? `<div class="where">${H(timeText)}</div>` : ''}
      ${where ? `<div class="where">${H(where)}</div>` : ''}
      ${nb.card_message ? `<div class="msg">${H(nb.card_message)}</div>` : ''}
      ${cal ? `<a class="btn main" href="${H(cal)}" target="_blank" rel="noopener">📅 أضف المناسبة للتقويم</a>` : ''}
      ${map ? `<a class="btn ghost" href="${H(map)}" target="_blank" rel="noopener">📍 افتح الموقع في الخريطة</a>` : ''}
      <div class="note">هذه بطاقة المناسبة — تشاركها مع من تحب. ما فيها أرقام هواتف ولا مبالغ.</div>`,
  });
}));

/* ═════════════════════════ ٩) إعلان مناسبتك ═════════════════════════ */

const ANNOUNCE_STATUS = ['published', 'hidden', 'expired'];

async function expireAnnouncements() {
  await db.query(`UPDATE announcements SET status = 'expired', updated_at = now() WHERE status = 'published' AND event_date < CURRENT_DATE`);
}

function announcementJson(a) {
  const today = adenToday();
  const iso = isoOf(a.event_date);
  const daysLeft = iso ? daysBetween(today, iso) : null;
  return {
    id: a.id,
    slug: a.slug,
    headline: a.headline,
    message: a.message || '',
    occasion: a.occasion,
    event_date: isoOf(a.event_date),
    venue_text: a.venue_text || '',
    city: a.city || '',
    status: a.status,
    baraks: Number(a.baraks || 0),
    views: Number(a.views || 0),
    days_left: daysLeft,
    has_image: a.has_image === undefined ? Boolean(a.image) : Boolean(a.has_image),
    url: `${PUBLIC_BASE}/e/${a.slug}`,
    image_url: a.has_image === undefined && !a.image ? null : `${PUBLIC_BASE}/api/announcements/${a.id}/image`,
    created_at: stamp(a.created_at),
  };
}

/** يقرأ data URL (JPEG/PNG/WebP) ويحدّ الحجم — كرت الحالة يُ울َّد في التطبيق 1080×1920. */
function parseImage(dataUrl) {
  const raw = String(dataUrl || '');
  const m = raw.match(/^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/);
  if (!m) return null;
  const buf = Buffer.from(m[2].replace(/\s/g, ''), 'base64');
  if (buf.length < 64 || buf.length > 3 * 1024 * 1024) return null;
  return { mime: m[1] === 'image/jpg' ? 'image/jpeg' : m[1], bytes: buf };
}

/* POST /api/announcements — نشر إعلان اختياري (العميل يختار بنفسه). */
router.post('/api/announcements', auth.requireAuth, asyncRoute(async (req, res) => {
  await expireAnnouncements();
  const body = req.body || {};
  const headline = cleanText(body.headline, 90);
  if (!headline) return fail(res, 400, 'اكتب عنوان الإعلان');
  const date = isoDate(body.event_date);
  if (!date) return fail(res, 400, 'اختر تاريخ المناسبة');
  if (date < adenToday()) return fail(res, 400, 'المناسبة فاتت — الإعلان ينشر لمناسبة جاية');
  const occasion = occasionOk(body.occasion) ? String(body.occasion).trim() : 'عرس';

  const image = body.image ? parseImage(body.image) : null;
  if (body.image && !image) return fail(res, 400, 'صورة الكرت غير مقبولة — جرّب توليدها من جديد');

  const count = await db.get('SELECT count(*)::int AS n FROM announcements WHERE customer_id = $1 AND created_at > now() - interval \'7 days\'', [req.user.id]);
  if (Number(count.n) >= 5) return fail(res, 429, 'عندك ٥ إعلانات هذا الأسبوع — احذف واحداً أو انتظر');

  const nb = await ensureNotebook(req.user.id);
  const slug = slugFor('e');
  const row = await db.get(
    `INSERT INTO announcements (customer_id, notebook_id, slug, headline, message, occasion, event_date, venue_text, city, image, image_mime)
     VALUES ($1,$2,$3,$4,$5,$6,$7::date,$8,$9,$10,$11) RETURNING id`,
    [
      req.user.id, nb ? nb.id : null, slug, headline, cleanText(body.message, 400), occasion, date,
      cleanText(body.venue_text, 120), cleanText(body.city, 60),
      image ? image.bytes : null, image ? image.mime : null,
    ]
  );
  const fresh = await db.get('SELECT *, (image IS NOT NULL) AS has_image FROM announcements WHERE id = $1', [row.id]);
  res.status(201).json({ announcement: announcementJson(fresh), message: 'إعلانك منشور — انسخ الرابط أو شارك كرت الحالة في واتساب.' });
}));

/* GET /api/announcements — «إعلانات هذا الأسبوع» (عام): بارك ومشاهدات. */
router.get('/api/announcements', asyncRoute(async (_req, res) => {
  await expireAnnouncements();
  const rows = await db.all(
    `SELECT id, slug, headline, message, occasion, event_date::text AS event_date, venue_text, city, status, baraks, views,
            (image IS NOT NULL) AS has_image, created_at
       FROM announcements
      WHERE status = 'published' AND event_date >= CURRENT_DATE AND created_at >= now() - interval '7 days'
      ORDER BY baraks DESC, created_at DESC LIMIT 30`
  );
  res.json({ announcements: rows.map(announcementJson), count: rows.length });
}));

/* GET /api/announcements/mine — إعلانات العميل (مع المخفي والمنتهي). */
router.get('/api/announcements/mine', auth.requireAuth, asyncRoute(async (req, res) => {
  await expireAnnouncements();
  const rows = await db.all(
    `SELECT id, slug, headline, message, occasion, event_date::text AS event_date, venue_text, city, status, baraks, views,
            (image IS NOT NULL) AS has_image, created_at
       FROM announcements WHERE customer_id = $1 ORDER BY created_at DESC LIMIT 30`,
    [req.user.id]
  );
  res.json({ announcements: rows.map(announcementJson), count: rows.length });
}));

/* POST /api/announcements/:id/barak — «بارك» مرة واحدة لكل حساب. */
router.post('/api/announcements/:id/barak', auth.requireAuth, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return fail(res, 400, 'رقم الإعلان غير صحيح');
  const a = await db.get('SELECT id, status, customer_id FROM announcements WHERE id = $1', [id]);
  if (!a) return fail(res, 404, 'الإعلان غير موجود');
  if (a.status !== 'published') return fail(res, 409, 'هذا الإعلان ما عاد منشوراً');
  const ins = await db.get(
    'INSERT INTO announcement_baraks (announcement_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING RETURNING id',
    [id, req.user.id]
  );
  if (!ins) return fail(res, 409, 'باركت هذا الإعلان من قبل — يكفي مرة');
  const updated = await db.get('UPDATE announcements SET baraks = baraks + 1 WHERE id = $1 RETURNING baraks', [id]);
  res.json({ ok: true, baraks: Number(updated.baraks), message: 'بارك الله فيك — وصلت تحيتك.' });
}));

/* PATCH /api/announcements/:id — إخفاء/إعادة نشر إعلان صاحبه فقط. */
router.patch('/api/announcements/:id', auth.requireAuth, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return fail(res, 400, 'رقم الإعلان غير صحيح');
  const a = await db.get('SELECT id, customer_id, event_date::text AS event_date, status FROM announcements WHERE id = $1', [id]);
  if (!a) return fail(res, 404, 'الإعلان غير موجود');
  if (a.customer_id !== req.user.id) return fail(res, 403, 'هذا الإعلان مو لك');
  const body = req.body || {};
  const status = String(body.status || '');
  if (!['published', 'hidden'].includes(status)) return fail(res, 400, 'الحالة لازم تكون published أو hidden');
  if (status === 'published' && a.event_date < adenToday()) return fail(res, 409, 'المناسبة انتهت — الإعلان ما يرجع ينشر');
  await db.query('UPDATE announcements SET status = $2, updated_at = now() WHERE id = $1', [id, status]);
  const fresh = await db.get('SELECT *, (image IS NOT NULL) AS has_image FROM announcements WHERE id = $1', [id]);
  res.json({ announcement: announcementJson(fresh), message: status === 'hidden' ? 'تم إخفاء الإعلان — ما يظهر لأحد' : 'الإعلان رجع منشوراً' });
}));

/* DELETE /api/announcements/:id — حذف إعلان صاحبه فقط (يختفي كرت الحالة من العام). */
router.delete('/api/announcements/:id', auth.requireAuth, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return fail(res, 400, 'رقم الإعلان غير صحيح');
  const a = await db.get('SELECT id, customer_id FROM announcements WHERE id = $1', [id]);
  if (!a) return fail(res, 404, 'الإعلان غير موجود');
  if (a.customer_id !== req.user.id) return fail(res, 403, 'هذا الإعلان مو لك');
  await db.query('DELETE FROM announcements WHERE id = $1', [id]);
  res.json({ ok: true, message: 'تم حذف الإعلان' });
}));

/* GET /api/announcements/:id/image — صورة كرت الحالة (عامة للقراءة فقط). */
router.get('/api/announcements/:id/image', asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return fail(res, 400, 'رقم الإعلان غير صحيح');
  const row = await db.get('SELECT image, image_mime FROM announcements WHERE id = $1', [id]);
  if (!row || !row.image) return fail(res, 404, 'ما فيه صورة لهذا الإعلان');
  res.setHeader('Content-Type', row.image_mime || 'image/jpeg');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.send(row.image);
}));

/* GET /e/:slug — الإعلان العام: عدّاد تنازلي، بارك، وينتهي تلقائياً بعد المناسبة. */
router.get('/e/:slug', pageLimiter, asyncRoute(async (req, res) => {
  await expireAnnouncements();
  const slug = String(req.params.slug || '').slice(0, 40);
  const a = await db.get(
    `SELECT id, slug, headline, message, occasion, event_date::text AS event_date, venue_text, city, status, baraks, views,
            (image IS NOT NULL) AS has_image, created_at
       FROM announcements WHERE slug = $1`,
    [slug]
  );
  if (!a || a.status === 'hidden') {
    return renderPage(res, {
      status: 404,
      title: 'الإعلان غير متاح — مناسباتك',
      body: '<h1>الإعلان غير متاح</h1><p class="where">قد يكون صاحبه أخفاه أو أن الرابط غير صحيح.</p>',
    });
  }
  if (a.status === 'expired') {
    return renderPage(res, {
      status: 410,
      title: `انتهت المناسبة — ${a.headline}`,
      body: `<h1>انتهت المناسبة</h1><p class="where">إعلان «${H(a.headline)}» انتهى تلقائياً بعد يوم المناسبة (${H(dateAr(a.event_date))}).</p>
             <a class="btn main" href="${FRONTEND_BASE}">تصفّح مناسباتك</a>`,
    });
  }

  const views = await db.get('UPDATE announcements SET views = views + 1 WHERE id = $1 RETURNING views', [a.id]);
  const days = daysBetween(adenToday(), a.event_date);
  const countdown = days > 1 ? `باقي ${days} يوم` : days === 1 ? 'بكرة' : days === 0 ? 'اليوم' : 'انتهت';

  renderPage(res, {
    title: `${a.headline} — مناسباتك`,
    desc: `${a.occasion} · ${dateAr(a.event_date)}${a.venue_text ? ' · ' + a.venue_text : ''}`,
    canonical: `${PUBLIC_BASE}/e/${a.slug}`,
    ogImage: a.has_image ? `${PUBLIC_BASE}/api/announcements/${a.id}/image` : brandIcon(),
    body: `
      <h1>${H(a.headline)}</h1>
      <span class="chip">${H(a.occasion)} · ${H(countdown)}</span>
      ${a.has_image ? `<img class="img" src="/api/announcements/${a.id}/image" alt="كرت إعلان ${H(a.headline)}">` : ''}
      <div class="when">${H(dateAr(a.event_date))}</div>
      ${a.venue_text ? `<div class="where">${H(a.venue_text)}</div>` : ''}
      ${a.message ? `<div class="msg">${H(a.message)}</div>` : ''}
      <div class="stat">
        <div><b>${Number(views.views)}</b><span>مشاهدة</span></div>
        <div><b>${Number(a.baraks)}</b><span>بارك</span></div>
        <div><b>${H(countdown)}</b><span>العدّاد</span></div>
      </div>
      <a class="btn main" href="${FRONTEND_BASE}">افتح مناسباتك وبارك في التطبيق</a>
      <div class="note">الإعلان ينتهي تلقائياً بعد يوم المناسبة، وصاحبه يقدر يخفيه في أي وقت.</div>`,
  });
}));

/* ═════════════════════════ ١٠) مناسبات الخير ═════════════════════════ */

const CHARITY_JAIB = String(process.env.CHARITY_JAIB || '967773201030').replace(/\D/g, '');
const CHARITY_ONECASH = String(process.env.CHARITY_ONECASH || '967773201030').replace(/\D/g, '');
const CHARITY_WA = String(process.env.CHARITY_WHATSAPP || '967773201030').replace(/\D/g, '');

const CHARITY_SELECT = `
  SELECT c.id, c.ref, c.applicant_id, c.occasion, c.title, c.public_title, c.story, c.city, c.area,
         c.event_date::text AS event_date, c.guests, c.target_amount, c.consent_visit, c.status,
         c.verifier_id, c.verify_notes, c.verified_at, c.created_at,
         COALESCE(d.amt, 0)::int AS donated, COALESCE(o.amt, 0)::int AS offered
    FROM charity_cases c
    LEFT JOIN (SELECT case_id, sum(amount)::int AS amt FROM charity_donations GROUP BY case_id) d ON d.case_id = c.id
    LEFT JOIN (SELECT case_id, sum(amount)::int AS amt FROM charity_offers WHERE status = 'accepted' GROUP BY case_id) o ON o.case_id = c.id`;

function charityPercent(covered, target) {
  if (!target) return 0;
  return Math.max(0, Math.min(100, Math.round((Number(covered) / Number(target)) * 100)));
}

/** التغطية = التبرعات المسجّلة + عروض الصالات المقبولة. تكتمل الحالة تلقائياً عند ١٠٠٪. */
async function refreshCaseStatus(caseId) {
  const row = await db.get(`${CHARITY_SELECT} WHERE c.id = $1`, [caseId]);
  if (!row) return null;
  const covered = Number(row.donated || 0) + Number(row.offered || 0);
  const percent = charityPercent(covered, row.target_amount);
  if ((row.status === 'approved' || row.status === 'verifying') && percent >= 100) {
    await db.query(`UPDATE charity_cases SET status = 'covered', updated_at = now() WHERE id = $1`, [caseId]);
    row.status = 'covered';
  } else if (row.status === 'covered' && percent < 100) {
    await db.query(`UPDATE charity_cases SET status = 'approved', updated_at = now() WHERE id = $1`, [caseId]);
    row.status = 'approved';
  }
  return { ...row, covered, percent };
}

/** ما يُنشر: بلا اسم ولا رقم ولا صورة — مدينة ونوع ونسبة فقط. */
function charityPublicJson(row) {
  const covered = Number(row.donated || 0) + Number(row.offered || 0);
  const percent = charityPercent(covered, row.target_amount);
  return {
    ref: row.ref,
    title: row.public_title || row.title,
    occasion: row.occasion,
    city: row.city,
    event_date: row.event_date || null,
    guests: row.guests === null || row.guests === undefined ? null : Number(row.guests),
    percent,
    remaining_percent: Math.max(0, 100 - percent),
    status: row.status,
    covered: percent >= 100 || row.status === 'covered',
    donors: Number(row.donors || 0),
    halls_offered: Number(row.halls_offered || 0),
    url: `${PUBLIC_BASE}/api/charity/cases/${row.ref}`,
    donate_url: `${PUBLIC_BASE}/api/charity/cases/${row.ref}/donate`,
  };
}

const CHARITY_PUBLIC_SELECT = `
  SELECT c.id, c.ref, c.occasion, c.title, c.public_title, c.city, c.event_date::text AS event_date, c.guests,
         c.target_amount, c.status,
         COALESCE(d.amt, 0)::int AS donated, COALESCE(o.amt, 0)::int AS offered,
         COALESCE(d.n, 0)::int AS donors, COALESCE(o.n, 0)::int AS halls_offered
    FROM charity_cases c
    LEFT JOIN (SELECT case_id, sum(amount)::int AS amt, count(*)::int AS n FROM charity_donations GROUP BY case_id) d ON d.case_id = c.id
    LEFT JOIN (SELECT case_id, sum(amount)::int AS amt, count(*)::int AS n FROM charity_offers WHERE status = 'accepted' GROUP BY case_id) o ON o.case_id = c.id`;

/* POST /api/charity/cases — طلب مساعدة من عميل، بموافقة زيارة ميدانية صريحة. */
router.post('/api/charity/cases', auth.requireAuth, asyncRoute(async (req, res) => {
  const body = req.body || {};
  const title = cleanText(body.title, 90);
  const story = cleanText(body.story, 1500);
  const target = toInt(body.target_amount, 0);
  if (!title || title.length < 4) return fail(res, 400, 'اكتب وصفاً قصيراً للمناسبة (٤ أحرف على الأقل)');
  if (!story || story.length < 20) return fail(res, 400, 'اكتب التفاصيل (٢٠ حرفاً على الأقل) عشان نقدر نتحقق');
  if (!target || target < 50000 || target > 50000000) return fail(res, 400, 'المبلغ المطلوب بين 50,000 و50,000,000 ريال');
  if (body.consent_visit !== true) return fail(res, 400, 'موافقتك على زيارة ميدانية للتحقق مطلوبة');

  const open = await db.get(
    `SELECT id FROM charity_cases WHERE applicant_id = $1 AND status IN ('submitted', 'verifying', 'approved', 'covered') LIMIT 1`,
    [req.user.id]
  );
  if (open) return fail(res, 409, 'عندك طلب مناسبتك الخير قائم — تابع حالته في «طلباتي»');

  const row = await db.get(
    `INSERT INTO charity_cases (ref, applicant_id, occasion, title, story, city, area, event_date, guests, target_amount, consent_visit)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::date,$9,$10,true) RETURNING id, ref`,
    [
      'k' + crypto.randomBytes(4).toString('hex'),
      req.user.id,
      occasionOk(body.occasion) ? String(body.occasion).trim() : 'عرس',
      title, story,
      cleanText(body.city, 60) || 'صنعاء',
      cleanText(body.area, 60),
      isoDate(body.event_date),
      body.guests === undefined || body.guests === '' ? null : toInt(body.guests, null),
      target,
    ]
  );
  res.status(201).json({
    case: { id: row.id, ref: row.ref, status: 'submitted' },
    message: 'وصل طلبك — نتواصل معك لترتيب زيارة التحقق، وبعدها يُنشر مجهول الهوية.',
  });
}));

/* GET /api/charity/mine — طلبات العميل وحالتها وملاحظات التحقق. */
router.get('/api/charity/mine', auth.requireAuth, asyncRoute(async (req, res) => {
  const rows = await db.all(
    `SELECT c.*, to_char(c.event_date, 'YYYY-MM-DD') AS event_date, v.name AS verifier_name,
            COALESCE((SELECT sum(amount) FROM charity_donations d WHERE d.case_id = c.id), 0)::int AS donated
       FROM charity_cases c LEFT JOIN users v ON v.id = c.verifier_id
      WHERE c.applicant_id = $1 ORDER BY c.created_at DESC LIMIT 20`,
    [req.user.id]
  );
  res.json({
    cases: rows.map((r) => ({
      id: r.id,
      ref: r.ref,
      title: r.title,
      status: r.status,
      city: r.city,
      event_date: r.event_date,
      target_amount: Number(r.target_amount),
      covered_amount: Number(r.donated || 0),
      percent: charityPercent(r.donated, r.target_amount),
      verifier_name: r.verifier_name || null,
      verify_notes: r.verify_notes || '',
      created_at: stamp(r.created_at),
    })),
    count: rows.length,
  });
}));

/* GET /api/charity/cases — الحالات المنشورة في الرئيسية (مجهولة الهوية). */
router.get('/api/charity/cases', asyncRoute(async (_req, res) => {
  const rows = await db.all(
    `${CHARITY_PUBLIC_SELECT} WHERE c.status IN ('approved', 'covered') ORDER BY (c.status = 'approved') DESC, c.created_at DESC LIMIT 20`
  );
  res.json({ cases: rows.map(charityPublicJson), count: rows.length });
}));

/* GET /api/charity/cases/:ref — تفاصيل عامة + قنوات التبرّع (بلا أرقام مستفيدين). */
router.get('/api/charity/cases/:ref', asyncRoute(async (req, res) => {
  const ref = String(req.params.ref || '').slice(0, 30);
  const row = await db.get(`${CHARITY_PUBLIC_SELECT} WHERE c.ref = $1 AND c.status IN ('approved', 'covered')`, [ref]);
  if (!row) return fail(res, 404, 'الحالة غير موجودة أو ما زالت قيد التحقق');
  const offers = await db.all(
    `SELECT o.scope, o.kind, o.amount, o.status, s.title AS service_title, h.name AS hall_name
       FROM charity_offers o LEFT JOIN halls h ON h.id = o.hall_id LEFT JOIN services s ON s.id = o.service_id
      WHERE o.case_id = $1 AND o.status IN ('offered', 'accepted') ORDER BY o.amount DESC LIMIT 10`,
    [row.id]
  );
  res.json({
    ...charityPublicJson(row),
    offers: offers.map((o) => ({ scope: o.scope, kind: o.kind, status: o.status, hall_name: o.hall_name || o.service_title || null })),
    donate: {
      note: 'التبرّع يدوي: حوّل المبلغ ثم أرسل صورة التحويل على واتساب المنصة، ويُسجَّل في سجل الحالة.',
      jaib: CHARITY_JAIB,
      onecash: CHARITY_ONECASH,
      whatsapp: CHARITY_WA,
      whatsapp_link: `https://wa.me/${CHARITY_WA}?text=${encodeURIComponent('أريد التبرع للحالة ' + row.ref)}`,
      accepted_methods: ['جيب', 'ONE Cash', 'واتساب'],
    },
  });
}));

/* GET /api/charity/cases/:ref/donate — قنوات التبرّع فقط (بلا أي بيانات مستفيد). */
router.get('/api/charity/cases/:ref/donate', asyncRoute(async (req, res) => {
  const ref = String(req.params.ref || '').slice(0, 30);
  const row = await db.get(`SELECT id, ref, status FROM charity_cases WHERE ref = $1 AND status IN ('approved', 'covered')`, [ref]);
  if (!row) return fail(res, 404, 'الحالة غير موجودة');
  res.json({
    ref: row.ref,
    status: row.status,
    jaib: CHARITY_JAIB,
    onecash: CHARITY_ONECASH,
    whatsapp: CHARITY_WA,
    whatsapp_link: `https://wa.me/${CHARITY_WA}?text=${encodeURIComponent('أريد التبرع للحالة ' + row.ref)}`,
    steps: [
      'حوّل المبلغ على جيب أو ONE Cash لرقم المنصة أعلاه.',
      'أرسل صورة التحويل على واتساب المنصة مع رقم الحالة.',
      'تظهر النسبة العامة في التطبيق بعد ما يسجّل المدير المبلغ.',
    ],
  });
}));

/* ── لوحة الإدارة ── */

/* GET /api/admin/charity/cases — طابور التحقق مع بيانات مقدّم الطلب (إدارة فقط). */
router.get('/api/admin/charity/cases', auth.requireAuth, auth.requireRole('admin'), asyncRoute(async (req, res) => {
  const status = String((req.query && req.query.status) || 'queue');
  const filter = status === 'all' ? '' : status === 'queue'
    ? `WHERE c.status IN ('submitted', 'verifying')`
    : `WHERE c.status = $1`;
  const rows = await db.all(
    `SELECT c.id, c.ref, c.occasion, c.title, c.public_title, c.story, c.city, c.area,
            c.event_date::text AS event_date, c.guests, c.target_amount, c.consent_visit, c.status,
            c.verifier_id, c.verify_notes, c.verified_at, c.created_at,
            COALESCE(d.amt, 0)::int AS donated, COALESCE(o.amt, 0)::int AS offered,
            u.name AS applicant_name, u.phone AS applicant_phone
       FROM charity_cases c
       LEFT JOIN users u ON u.id = c.applicant_id
       LEFT JOIN (SELECT case_id, sum(amount)::int AS amt FROM charity_donations GROUP BY case_id) d ON d.case_id = c.id
       LEFT JOIN (SELECT case_id, sum(amount)::int AS amt FROM charity_offers WHERE status = 'accepted' GROUP BY case_id) o ON o.case_id = c.id
      ${filter}
      ORDER BY c.created_at ASC LIMIT 100`,
    status === 'all' || status === 'queue' ? [] : [status]
  );
  const donations = await db.all(
    `SELECT d.id, d.case_id, d.amount, d.method, d.reference, d.created_at FROM charity_donations d ORDER BY d.created_at DESC LIMIT 100`
  );
  res.json({
    cases: rows.map((r) => ({
      id: r.id, ref: r.ref, title: r.title, public_title: r.public_title || '', story: r.story,
      occasion: r.occasion, city: r.city, area: r.area || '', event_date: r.event_date, guests: r.guests,
      target_amount: Number(r.target_amount), status: r.status, consent_visit: Boolean(r.consent_visit),
      verifier_id: r.verifier_id || null, verify_notes: r.verify_notes || '',
      donated: Number(r.donated || 0), offered: Number(r.offered || 0),
      percent: charityPercent(Number(r.donated || 0) + Number(r.offered || 0), r.target_amount),
      applicant_name: r.applicant_name || 'بدون اسم', applicant_phone: r.applicant_phone || '',
      created_at: stamp(r.created_at),
    })),
    donations: donations.map((d) => ({ id: d.id, case_id: d.case_id, amount: Number(d.amount), method: d.method, reference: d.reference || '', created_at: stamp(d.created_at) })),
    count: rows.length,
  });
}));

/* PATCH /api/admin/charity/cases/:id — تعيين محقّق / قبول / رفض / إغلاق + ملاحظات. */
router.patch('/api/admin/charity/cases/:id', auth.requireAuth, auth.requireRole('admin'), asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return fail(res, 400, 'رقم الحالة غير صحيح');
  const row = await db.get('SELECT * FROM charity_cases WHERE id = $1', [id]);
  if (!row) return fail(res, 404, 'الحالة غير موجودة');
  const body = req.body || {};
  const action = String(body.action || '');

  if (action === 'assign') {
    const phone = normalizePhone(body.verifier_phone);
    if (!/^\d{7,15}$/.test(phone)) return fail(res, 400, 'رقم المحقّق غير صحيح');
    const verifier = await db.get('SELECT id, name, role FROM users WHERE phone = $1', [phone]);
    if (!verifier) return fail(res, 404, 'ما فيه حساب بهذا الرقم — أنشئه أولاً');
    if (!['admin', 'owner', 'provider'].includes(verifier.role)) return fail(res, 400, 'هذا الحساب عميل — المحقّق لازم يكون حساب إدارة أو صالة');
    await db.query(
      `UPDATE charity_cases SET verifier_id = $2, status = CASE WHEN status = 'submitted' THEN 'verifying' ELSE status END, updated_at = now() WHERE id = $1`,
      [id, verifier.id]
    );
    return res.json({ ok: true, status: 'verifying', verifier: { id: verifier.id, name: verifier.name }, message: `تم تعيين ${verifier.name} للتحقق` });
  }

  if (action === 'approve' || action === 'reject' || action === 'close') {
    const notes = cleanText(body.notes, 600);
    if (action === 'reject' && !notes) return fail(res, 400, 'اكتب سبب الرفض');
    if (action === 'approve') {
      const publicTitle = cleanText(body.public_title, 90);
      await db.query(
        `UPDATE charity_cases SET status = 'approved', verify_notes = COALESCE($2, verify_notes), public_title = COALESCE($3, public_title),
                verified_at = now(), updated_at = now() WHERE id = $1`,
        [id, notes, publicTitle]
      );
    } else if (action === 'reject') {
      await db.query(`UPDATE charity_cases SET status = 'rejected', verify_notes = $2, updated_at = now() WHERE id = $1`, [id, notes]);
    } else {
      await db.query(`UPDATE charity_cases SET status = 'closed', verify_notes = COALESCE($2, verify_notes), updated_at = now() WHERE id = $1`, [id, notes]);
    }
    const fresh = await refreshCaseStatus(id);
    return res.json({ ok: true, case: fresh ? charityPublicJson(fresh) : null, message: action === 'approve' ? 'الحالة نُشرت مجهولة الهوية' : 'تم تحديث الحالة' });
  }

  return fail(res, 400, 'الإجراء لازم يكون assign أو approve أو reject أو close');
}));

/* POST /api/admin/charity/cases/:id/donations — قيد تبرّع في السجل (جيب/ون كاش/واتساب). */
router.post('/api/admin/charity/cases/:id/donations', auth.requireAuth, auth.requireRole('admin'), asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return fail(res, 400, 'رقم الحالة غير صحيح');
  const c = await db.get('SELECT id, status FROM charity_cases WHERE id = $1', [id]);
  if (!c) return fail(res, 404, 'الحالة غير موجودة');
  const body = req.body || {};
  const amount = toInt(body.amount, 0);
  const method = ['jaib', 'onecash', 'whatsapp', 'other'].includes(String(body.method || '')) ? String(body.method) : 'jaib';
  if (!amount || amount <= 0 || amount > 50000000) return fail(res, 400, 'المبلغ غير منطقي');
  const ins = await db.get(
    `INSERT INTO charity_donations (case_id, amount, method, reference, note, recorded_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
    [id, amount, method, cleanText(body.reference, 80), cleanText(body.note, 200), req.user.id]
  );
  const fresh = await refreshCaseStatus(id);
  res.status(201).json({
    id: ins.id,
    case: fresh ? charityPublicJson(fresh) : null,
    message: fresh && fresh.status === 'covered' ? 'تمت تغطية الحالة بالكامل — تنغلق تلقائياً' : 'تم تسجيل التبرّع في السجل',
  });
}));

/* PATCH /api/admin/charity/offers/:id — قبول/رفض عرض صالة أو مزوّد (يؤثر في التغطية). */
router.patch('/api/admin/charity/offers/:id', auth.requireAuth, auth.requireRole('admin'), asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return fail(res, 400, 'رقم العرض غير صحيح');
  const offer = await db.get('SELECT * FROM charity_offers WHERE id = $1', [id]);
  if (!offer) return fail(res, 404, 'العرض غير موجود');
  const action = String((req.body || {}).action || '');
  if (!['accept', 'decline'].includes(action)) return fail(res, 400, 'الإجراء لازم يكون accept أو decline');
  await db.query(
    `UPDATE charity_offers SET status = $2, updated_at = now() WHERE id = $1`,
    [id, action === 'accept' ? 'accepted' : 'declined']
  );
  const fresh = await refreshCaseStatus(offer.case_id);
  res.json({ ok: true, case: fresh ? charityPublicJson(fresh) : null, message: action === 'accept' ? 'قبلنا العرض واحتُسب في التغطية' : 'رُفض العرض' });
}));

/* ── صاحب صالة/مزوّد: الحالات المحتاجة وعروض المساعدة ── */

/* GET /api/owner/charity/cases — الحالات المعتمدة + عروض صاحب الحساب. */
router.get('/api/owner/charity/cases', auth.requireAuth, auth.requireRole('owner', 'provider', 'admin'), asyncRoute(async (req, res) => {
  const cases = await db.all(`${CHARITY_PUBLIC_SELECT} WHERE c.status IN ('approved', 'covered') ORDER BY c.created_at DESC LIMIT 20`);
  const mine = await db.all(
    `SELECT o.id, o.case_id, o.scope, o.amount, o.status, o.message, o.kind, o.hall_id, o.service_id, o.created_at
       FROM charity_offers o WHERE o.owner_id = $1 ORDER BY o.created_at DESC LIMIT 50`,
    [req.user.id]
  );
  res.json({
    cases: cases.map((c) => ({ ...charityPublicJson(c) })),
    mine: mine.map((o) => ({
      id: o.id, case_id: o.case_id, scope: o.scope, amount: Number(o.amount), status: o.status,
      message: o.message || '', kind: o.kind, hall_id: o.hall_id, service_id: o.service_id, created_at: stamp(o.created_at),
    })),
  });
}));

/* POST /api/owner/charity/cases/:id/offers — عرض مساعدة بجزء أو كل المبلغ. */
router.post('/api/owner/charity/cases/:id/offers', auth.requireAuth, auth.requireRole('owner', 'provider', 'admin'), asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return fail(res, 400, 'رقم الحالة غير صحيح');
  const c = await db.get('SELECT id, status, target_amount FROM charity_cases WHERE id = $1', [id]);
  if (!c) return fail(res, 404, 'الحالة غير موجودة');
  if (!['approved', 'covered'].includes(c.status)) return fail(res, 409, 'الحالة ما زالت قيد التحقق');

  const body = req.body || {};
  const scope = String(body.scope || 'part') === 'full' ? 'full' : 'part';
  let amount = toInt(body.amount, 0);
  if (scope === 'full') amount = Number(c.target_amount);
  if (!amount || amount <= 0) return fail(res, 400, 'اكتب قيمة ما تساهم به');

  // نوع العرض ومكانه من حساب المزوّد/المالك نفسه — بلا اختيار صالات الآخرين.
  const hall = await db.get('SELECT id, name FROM halls WHERE owner_id = $1 ORDER BY id LIMIT 1', [req.user.id]);
  const service = await db.get('SELECT id, title FROM services WHERE owner_id = $1 ORDER BY id LIMIT 1', [req.user.id]);
  const kind = req.user.role === 'provider' ? 'provider' : (hall ? 'hall' : (service ? 'provider' : 'hall'));

  const row = await db.get(
    `INSERT INTO charity_offers (case_id, owner_id, kind, hall_id, service_id, scope, amount, message)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (case_id, owner_id) DO UPDATE
       SET scope = EXCLUDED.scope, amount = EXCLUDED.amount, message = EXCLUDED.message,
           status = 'offered', kind = EXCLUDED.kind, updated_at = now()
     RETURNING id`,
    [id, req.user.id, kind, hall ? hall.id : null, service ? service.id : null, scope, amount, cleanText(body.message, 200)]
  );
  res.status(201).json({
    offer: { id: row.id, scope, amount, status: 'offered' },
    message: 'وصل عرضك للإدارة — يُحتسب في التغطية بعد قبوله، وصاحب الحالة ما يعرف هويتك العامة.',
  });
}));

/* DELETE /api/owner/charity/cases/:id/offers — سحب العرض. */
router.delete('/api/owner/charity/cases/:id/offers', auth.requireAuth, auth.requireRole('owner', 'provider', 'admin'), asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return fail(res, 400, 'رقم الحالة غير صحيح');
  const offer = await db.get('SELECT id, case_id FROM charity_offers WHERE case_id = $1 AND owner_id = $2', [id, req.user.id]);
  if (!offer) return fail(res, 404, 'ما عندك عرض على هذه الحالة');
  await db.query(`UPDATE charity_offers SET status = 'withdrawn', updated_at = now() WHERE id = $1`, [offer.id]);
  await refreshCaseStatus(offer.case_id);
  res.json({ ok: true, message: 'تم سحب عرضك' });
}));

module.exports = { router };
