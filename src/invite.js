'use strict';
/**
 * «مناسباتك» — خدمة الدعوات الممتازة (طبقة فوق دعوة الضيوف):
 *   ١) ستة قوالب دعوة مصمّمة — لكل مناسبة قالب بلوحة ألوان وزخرفة يمنية وخطوط
 *      عربية حقيقية (Amiri للعناوين، Tajawal للتفاصيل). لا نص داخل الصورة: كل
 *      النصوص تُرسم وقت العرض من بيانات الدعوة، وتُختار من منتقي القوالب.
 *   ٢) معاينة حيّة بنفس دالة العرض (guestDoc) — وزر «شوف كذا يشوفها الضيف» يفتح
 *      رابطاً موقّعاً مؤقتاً يعرض الصفحة كما يراها الضيف تماماً.
 *   ٣) تذكيرات تلقائية: لمن لم يرد قبل المناسبة بيوم، وتذكير ثانٍ للضيوف المؤكدين
 *      يوم المناسبة لو المناسبة بتذاكر. حالة كل تذكير محفوظة لكل ضيف — ما يتكرر.
 *   ٤) إشعارات فورية لصاحب المناسبة: كل رد يُشتق من guests.replied_at (بلا لمس
 *      مسار الرد نفسه)، مع عدّاد غير مقروء و«تم الاطلاع».
 *   ٥) صفحة طباعة A5/A6 بنفس القالب، ونفس الملف يولّد PDF من المتصفح (tpl.js).
 *
 * القواعد: كل مسار محمي بنفس حرّاس الأدوار ونطاق الملكية؛ الصفحات العامة تُبنى من
 * حقول المناسبة فقط (بلا رقم صاحب المناسبة ولا ميزانية)؛ ولا إرسال واتساب آلي —
 * الرسائل تجهز كنصوص ورابط wa.me/‏sms: وصاحب المناسبة هو من يضغط.
 */

const express = require('express');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const rateLimit = require('express-rate-limit');

const db = require('./db');
const auth = require('./auth');
const TPL = require('./invite-templates');

const router = express.Router();

const PUBLIC_BASE = String(process.env.PUBLIC_API_BASE || 'https://eyheen-ursak-backend.onrender.com').replace(/\/+$/, '');
const FRONTEND_BASE = String(process.env.FRONTEND_BASE || 'https://eyheen-ursak-site.onrender.com').replace(/\/+$/, '');
const PREVIEW_SECRET = String(process.env.PREVIEW_SECRET || process.env.JOB_TOKEN || 'manasatk-preview-2026');

/* ─────────────────────────── أدوات ─────────────────────────── */

const asyncRoute = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const fail = (res, status, error) => res.status(status).json({ error });

function toInt(value, fallback = null) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}
function isoOf(value) {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}
function adenToday() {
  return new Date(Date.now() + 3 * 3600 * 1000).toISOString().slice(0, 10);
}
const WEEKDAYS = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];

function dateAr(iso) {
  const s = isoOf(iso);
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  const p = s.split('-');
  const d = new Date(Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])));
  if (Number.isNaN(d.getTime())) return s;
  return `${WEEKDAYS[d.getUTCDay()]} ${Number(p[2])} ${MONTHS[Number(p[1]) - 1]} ${p[0]}`;
}
function stamp(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}
function cleanText(value, max) {
  const s = String(value === undefined || value === null ? '' : value).trim();
  return s ? s.slice(0, max) : null;
}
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
  return `https://wa.me/${digits.startsWith('967') ? digits : '967' + digits}?text=${encodeURIComponent(text)}`;
}
function smsHref(phone, text) {
  const digits = normalizePhone(phone);
  if (!/^7\d{8}$/.test(digits)) return null;
  return `sms:+967${digits}?body=${encodeURIComponent(text)}`;
}
const H = TPL.esc;

const pageLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.PAGE_RATE_LIMIT || 400),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'طلبات كثيرة على هذه الصفحة. جرّب بعد شوي' },
});

/* ─────────────────────── الدفتر والتصميم ─────────────────────── */

async function loadNotebook(userId) {
  return db.get(
    `SELECT n.*, h.name AS hall_name, h.area AS hall_area, h.city AS hall_city
       FROM notebooks n LEFT JOIN halls h ON h.id = n.hall_id
      WHERE n.customer_id = $1 AND n.is_active ORDER BY n.id DESC LIMIT 1`,
    [userId]
  );
}

async function designOf(notebookId) {
  const row = await db.get('SELECT * FROM invite_design WHERE notebook_id = $1', [notebookId]);
  const ph = await db.get('SELECT updated_at FROM invite_photo WHERE notebook_id = $1', [notebookId]);
  const tp = await db.get('SELECT updated_at FROM invite_thanks_photo WHERE notebook_id = $1', [notebookId]).catch(() => null);
  const vo = await db.get('SELECT updated_at, secs FROM invite_voice WHERE notebook_id = $1', [notebookId]);
  const vi = await db.get('SELECT updated_at FROM invite_verse_image WHERE notebook_id = $1', [notebookId]).catch(() => null);
  return {
    template: row ? row.template : 'auto',
    palette: row && row.palette ? row.palette : 'original',
    verse: row && row.verse ? row.verse : 'auto',
    reminders_enabled: row ? Boolean(row.reminders_enabled) : true,
    tickets: row ? Boolean(row.tickets) : false,
    photo_url: ph ? `${PUBLIC_BASE}/api/invite/photo/${notebookId}?v=${Date.parse(ph.updated_at) || 0}` : '',
    has_photo: Boolean(ph),
    thanks_photo_url: tp ? `${PUBLIC_BASE}/api/invite/thanks-photo/${notebookId}?v=${Date.parse(tp.updated_at) || 0}` : '',
    has_thanks_photo: Boolean(tp),
    thanks_enabled: row ? Boolean(row.thanks_enabled) : true,
    thanks_text: row ? String(row.thanks_text || '') : '',
    thanks_views: row ? Number(row.thanks_views || 0) : 0,
    voice_url: vo ? `${PUBLIC_BASE}/api/invite/voice/${notebookId}?v=${Date.parse(vo.updated_at) || 0}` : '',
    voice_secs: vo ? Number(vo.secs || 0) : 0,
    has_voice: Boolean(vo),
    verse_image_url: vi ? `${PUBLIC_BASE}/api/invite/verse-image/${notebookId}?v=${Date.parse(vi.updated_at) || 0}` : '',
    has_verse_image: Boolean(vi),
    updated_at: row ? stamp(row.updated_at) : null,
  };
}

/** صورة بديلة أنيقة لصفحة الشكر عندما لا يرفع المضيف صورة */
const THANKS_PLACEHOLDER = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="600" viewBox="0 0 600 600">' +
  '<defs><radialGradient id="g" cx="50%" cy="35%" r="75%">' +
  '<stop offset="0%" stop-color="#f7ece1"/><stop offset="100%" stop-color="#e6cdb4"/></radialGradient></defs>' +
  '<rect width="600" height="600" fill="url(#g)"/>' +
  '<circle cx="300" cy="300" r="252" fill="none" stroke="#b08d5b" stroke-width="3" opacity="0.65"/>' +
  '<circle cx="300" cy="300" r="238" fill="none" stroke="#b08d5b" stroke-width="1.2" opacity="0.45"/>' +
  '<g fill="#b08d5b" opacity="0.8"><path d="M300 118c10 34 28 52 62 62-34 10-52 28-62 62-10-34-28-52-62-62 34-10 52-28 62-62z"/>' +
  '<path d="M300 358c10 34 28 52 62 62-34 10-52 28-62 62-10-34-28-52-62-62 34-10 52-28 62-62z" opacity="0.5"/></g>' +
  '<text x="300" y="316" text-anchor="middle" font-family="Amiri,serif" font-size="58" fill="#8a5a3b">شكراً</text>' +
  '</svg>');

/** هل مضى يوم المناسبة؟ (بتوقيت صنعاء/عدن) */
const { validEventDate } = require("./event-date");

function afterEventDay(eventDate) {
  if (!eventDate) return false;
  const iso = (eventDate instanceof Date) ? eventDate.toISOString().slice(0, 10) : String(eventDate).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  let today = '';
  try {
    today = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Aden', year: 'numeric', month: '2-digit', day: '2-digit',
    }).format(new Date());
  } catch (e) {
    today = new Date().toISOString().slice(0, 10);
  }
  return iso < today;
}

/** بيانات الدعوة (اسم المناسبة، التاريخ، الوقت، المكان، الترحيب) + الافتراضي. */
async function inviteSettings(nb) {
  const row = await db.get('SELECT * FROM invitation_settings WHERE notebook_id = $1', [nb.id]);
  const fallbackPlace = [nb.venue_name || nb.hall_name || '', nb.hall_area || '']
    .map((s) => String(s || '').trim()).filter(Boolean).join(' · ');
  const defaults = {
    occasion_name: String(nb.title || '').trim() || 'مناسبتي',
    date_text: dateAr(nb.event_date),
    time_text: { morning: 'صباحي', evening: 'مسائي', full: 'يوم كامل' }[nb.slot] || '',
    place: fallbackPlace,
    welcome: '',
  };
  if (!row) return { saved: false, settings: defaults, defaults };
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
  };
}

/** نموذج العرض الموحّد: نفسه للصفحة والمعاينة والكرت والـPDF. */
function viewOf(nb, inv, design, guestName) {
  return {
    template: design.template,
    palette: design.palette || 'original',
    verse: design.verse || 'auto',
    verse_image: design.verse_image_url || '',
    photo_url: design.photo_url || '',
    occasion: nb.occasion,
    occasion_name: inv.occasion_name,
    when_text: inv.date_text,
    time_text: inv.time_text,
    place: inv.place,
    welcome: inv.welcome,
    guest_name: guestName || '',
  };
}

/* ─────────────────────── القالب: صفحة الضيف الواحدة ─────────────────────── */

function fontCss(rel) {
  const base = rel ? '' : `${FRONTEND_BASE}/`;
  return `<style>
@font-face{font-family:Amiri;src:url(${base}assets/fonts/amiri-arabic-700.woff2) format('woff2');font-weight:700;font-display:swap}
@font-face{font-family:Tajawal;src:url(${base}assets/fonts/tajawal-arabic-400.woff2) format('woff2');font-weight:400;font-display:swap}
@font-face{font-family:Tajawal;src:url(${base}assets/fonts/tajawal-arabic-700.woff2) format('woff2');font-weight:700;font-display:swap}
@font-face{font-family:'Amiri Quran';src:url(${base}assets/fonts/amiri-quran-arabic-400.woff2) format('woff2');font-weight:400;font-display:swap}
@font-face{font-family:'Reem Kufi';src:url(${base}assets/fonts/reem-kufi-arabic-400.woff2) format('woff2');font-weight:400 700;font-display:swap}
</style>`;
}

function baseCss() {
  return `<style>
*{box-sizing:border-box}
body{margin:0;font-family:Tajawal,system-ui,sans-serif;color:#2f2a2a;background:#fdf6f2;line-height:1.7}
.sheet{max-width:430px;margin:0 auto;background:#fdf6f2;min-height:100vh;box-shadow:0 0 40px rgba(0,0,0,.12)}
.rsvp{padding:18px 16px 28px}
.wish{margin-top:16px;border-top:1px solid #e6dad3;padding-top:14px;display:flex;flex-direction:column;gap:8px}
.wish b{font-size:15px;color:#3a2b2b}
.wish .hint{font-size:12px;color:#8d7b74;line-height:1.6}
.wish input{padding:11px 12px;border-radius:10px;border:1px solid #e0d2cb;background:#fff;color:#2f2a2a;font-family:inherit;font-size:14px;width:100%}
.voice{margin-top:16px;border-top:1px solid #e6dad3;padding-top:14px}
.voice b{font-size:15px;color:#3a2b2b}
.voice audio{width:100%;margin-top:8px}
.voice .hint{font-size:12px;color:#8d7b74;line-height:1.6;margin-top:4px}
.ref{margin-top:14px;border-top:1px solid #e6dad3;padding-top:12px;font-size:12px;color:#8d7b74;line-height:1.7}
.ref input{width:100%;margin-top:6px;padding:9px;border:1px dashed #d9c8c0;border-radius:8px;background:#fff;font-size:11px;color:#5a4a44;font-family:inherit}
.rsvp h2{font-family:Amiri,serif;font-size:20px;margin:0 0 4px}
.lede{font-size:13px;color:#6b5d58;margin:0 0 6px}
.ok{background:#eef7f1;border:1px solid #cfe6d8;color:#225f45;border-radius:14px;padding:11px;font-size:13.5px;margin:10px 0}
.warn{background:#fff5e8;border:1px solid #f2ddbd;color:#8a5a16;border-radius:14px;padding:11px;font-size:13px;margin:10px 0}
label{font-size:13px;font-weight:700;display:block;margin:12px 0 6px}
select{width:100%;padding:12px;border-radius:14px;border:1px solid #ead9d2;background:#fff;font-family:inherit;font-size:15px}
.btn{display:block;width:100%;text-align:center;text-decoration:none;border-radius:16px;padding:14px 12px;font-weight:700;font-size:15px;margin:10px 0 0;border:1px solid transparent;font-family:inherit}
.btn.green{background:#2f7d5b;color:#fff}
.btn.ghost{background:#fff;border-color:#f0dcd4;color:#a8455a}
.btn.line{background:#fff;border-color:#ead9d2;color:#5b4b46}
.note{font-size:11.5px;color:#9b8d88;text-align:center;line-height:1.7;margin-top:14px}
</style>`;
}

function shell(title, inner) {
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${H(title)} — مناسباتك</title>${fontCss()}<style>.box{max-width:390px;margin:60px auto;background:#fff;border-radius:20px;padding:22px;text-align:center;font-family:Tajawal,sans-serif}h1{font-family:Amiri,serif;font-size:22px;margin:0 0 8px}.note{font-size:12.5px;color:#8d7f7a;line-height:1.8}</style></head><body><div class="box"><h1>${H(title)}</h1>${inner}</div></body></html>`;
}

/**
 * guestDoc — نفس الشيء يراه الضيف بالحرف: الدعوة المصمّمة + تأكيد الحضور تحتها.
 * تُستخدم لصفحة الضيف (/r/<token>)، لمعاينة التطبيق (inline)، ولمعاينة الرابط الموقّع.
 */
function guestDoc(view, g, opts) {
  const o = opts || {};
  const spec = TPL.templateFor(view.template, view.occasion);  const token = g.token || '';
  const refCode = (normAr(g.name).replace(/\s+/g, '-').slice(0, 24)) || 'guest';
  const cal = g.event_date
    ? `https://calendar.google.com/calendar/render?${new URLSearchParams({
      action: 'TEMPLATE',
      text: view.occasion_name,
      dates: `${isoOf(g.event_date).replace(/-/g, '')}/${isoOf(g.event_date).replace(/-/g, '')}`,
      details: `${view.occasion_name}${view.place ? ' — ' + view.place : ''}`,
      location: view.place || '',
    }).toString()}`
    : '';
  const statusBanner = g.status === 'confirmed'
    ? `<div class="ok">✓ حضورك مؤكد${g.headcount > 1 ? ` — ${g.headcount} أشخاص` : ''}. تشرفنا.</div>`
    : g.status === 'declined'
      ? '<div class="warn">سجّلنا اعتذارك، ووصل لصاحب المناسبة. يعوّضها الله خير.</div>'
      : '<div class="warn">ما وصلنا ردك بعد — أكّد من الأزرار تحت.</div>';
  const options = [1, 2, 3, 4, 5, 6, 8, 10].map((n) => `<option value="${n}"${Number(g.headcount) === n ? ' selected' : ''}>${n}</option>`).join('');
  const headcount = `<label>كم شخص فيك؟</label><select id="hc" name="headcount"${o.preview ? ' disabled' : ''}>${options}</select>`;
  const buttons = `<button class="btn green" type="submit" name="action" value="yes"${o.preview ? ' disabled' : ''}>✓ جايك بإذن الله</button>
    <button class="btn ghost" type="submit" name="action" value="no"${o.preview ? ' disabled' : ''}>ما أقدر أوصل</button>`;

  const rsvpInner = o.thanks ? `
  <h2>شكراً ${H(g.name)}</h2>
  <div class="lede">${H(o.thanksText || '')}</div>
  ${o.preview ? '' : `<form class="wish" method="post" action="/api/invite/wish">
    <input type="hidden" name="token" value="${H(token)}">
    <b>كلمة أخيرة</b>
    <div class="hint">اكتب سطراً لصاحب المناسبة — يشوفه هو بس.</div>
    <input name="name" maxlength="40" placeholder="اسمك" value="${H(g.name || '')}">
    <input name="text" maxlength="140" placeholder="شكراً لكم على الكرم" required>
    <button class="btn green" type="submit">أرسل</button>
  </form>`}
  <div class="note">انتهت المناسبة — هذي الصفحة بقيت ذكرى.</div>` : `
  <h2>أهلاً ${H(g.name)}</h2>
  <div class="lede">${H(view.welcome || 'تشرّفنا بدعوتك — أكّد حضورك من هنا في ثانية.')}</div>
  ${o.saved ? '<div class="ok">تم تسجيل ردك، وصاحب المناسبة يشوفه.</div>' : ''}
  ${o.wished ? '<div class="ok">وصلت تهنئتك — يشوفها صاحب المناسبة، وما تظهر لأحد إلا بموافقته.</div>' : ''}
  ${statusBanner}
  ${headcount}
  ${o.preview ? `<div>${buttons}</div>` : `<form method="post" action="/r/${H(token)}">${buttons}</form>`}
  ${cal ? `<a class="btn line" href="${H(cal)}" target="_blank" rel="noopener">أضف الموعد لتقويمي</a>` : ''}
  ${o.voiceUrl ? `<div class="voice">
    <b>رسالة صوتية من صاحب المناسبة</b>
    <audio controls preload="none" src="${H(o.voiceUrl)}"></audio>
    <div class="hint">${o.voiceSecs ? H(o.voiceSecs) + ' ثانية · ' : ''}ما تشتغل إلا لما تضغط تشغيل — ما نحمّلها إلا وقتها.</div>
  </div>` : ''}
  ${o.preview ? '' : `<form class="wish" method="post" action="/api/invite/wish">
    <input type="hidden" name="token" value="${H(token)}">
    <b>بارك للمناسبة</b>
    <div class="hint">سطر واحد يوصل لصاحب المناسبة — بلا رقم وبلا تسجيل. ما يظهر لأحد إلا لو سمح.</div>
    <input name="name" maxlength="40" placeholder="اسمك" value="${H(g.name || '')}">
    <input name="text" maxlength="140" placeholder="بارك الله لكم وبارك عليكم" required>
    <button class="btn green" type="submit">أرسل التهنئة</button>
  </form>`}
  <div class="note">هذه صفحتك الخاصة — ردك ما يشوفه غير صاحب المناسبة، وباقي الضيوف ما يشوفون ردك ولا اسمك.</div>
  ${o.preview ? '' : `<div class="ref">ادعُ غيرك للفرح — الرابط منك:<br>
    <input readonly value="${H(PUBLIC_BASE + '/r/' + token + '?ref=' + refCode)}">
  </div>`}`;

  const head = `<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${H(view.occasion_name)} — ${o.preview ? 'معاينة' : 'دعوة خاصة'}</title>
<meta name="theme-color" content="${spec.bg[0]}">` +
    (o.preview ? '<meta name="robots" content="noindex">' : `
<meta property="og:type" content="website"><meta property="og:site_name" content="مناسباتك">
<meta property="og:title" content="${H(view.occasion_name)} — دعوة خاصة">
<meta property="og:description" content="${H([view.when_text, view.time_text, view.place].filter(Boolean).join(' · '))}">
<meta property="og:url" content="${PUBLIC_BASE}/r/${H(token)}">
<meta name="twitter:card" content="summary">`);

  // دعوة رفعها صاحب المناسبة بنفسه (صورة مطبوعة) تسبق القالب المصمّم.
  const cover = (o.artworkUrl && !view.verse_image)
    ? `<div style="background:#20171a"><a href="${H(o.artworkUrl)}" target="_blank" rel="noopener"><img src="${H(o.artworkUrl)}" alt="دعوة ${H(view.occasion_name)}" style="display:block;width:100%;height:auto;border:0"></a></div>`
    : TPL.html(view, { unit: 3.9 });

  return `<!doctype html><html lang="ar" dir="rtl"><head>${head}
${fontCss(o.relativeFonts)}${baseCss()}<style>${TPL.CSS}</style>
<style>.sheet{background:#20171a}</style></head>
<body><div class="sheet">${cover}
<div class="rsvp">${rsvpInner}</div></div></body></html>`;
}

/** صورة الدعوة المرفوعة (لو وُجدت) — من وحدة الرفع نفسها بلا تكرار. */
async function artworkUrlFor(notebookId) {
  try {
    const mod = require('./invitation-artwork');
    if (!mod || typeof mod.artworkFor !== 'function') return null;
    const art = await mod.artworkFor(notebookId);
    return (art && art.url) || null;
  } catch (e) {
    return null;
  }
}

/* ─────────────────────── التصميم (منتقي القوالب) ─────────────────────── */

/* GET /api/invite/design — القالب المختار وقائمة القوالب الستة. */
router.get('/api/invite/design', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = await loadNotebook(req.user.id);
  if (!nb) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  // ?guest_token= يرجّع تصميم دفتر ذلك الضيف (نفس ما يراه في صفحته) — للتحقق ومعاينة العدّاد
  let target = nb;
  if (req.query.guest_token) {
    const g = await guestByToken(String(req.query.guest_token).slice(0, 60));
    if (g && g.notebook_id) {
      const own = await db.get('SELECT * FROM notebooks WHERE id = $1 AND customer_id = $2', [g.notebook_id, req.user.id]);
      if (own) target = own;
    }
  }
  const design = await designOf(target.id);
  const inv = await inviteSettings(nb);
  res.json({
    design,
    templates: TPL.list(),
    applied: TPL.templateFor(design.template, nb.occasion).key,
    invitation: inv.settings,
    notebook: { id: nb.id, title: nb.title, occasion: nb.occasion, event_date: isoOf(nb.event_date), slot: nb.slot },
  });
}));

/** حفظ جزئي لتصميم الدعوة (قالب/تذكيرات/تذاكر). */
async function saveDesign(req, res) {
  const nb = await loadNotebook(req.user.id);
  if (!nb) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  const body = req.body || {};
  const cur = await designOf(nb.id);
  let template = cur.template;
  if (body.template !== undefined) {
    const t = String(body.template || '').trim();
    if (t !== 'auto' && !TPL.SPECS[t]) return fail(res, 400, 'قالب غير معروف');
    template = t;
  }
  const reminders = body.reminders_enabled === undefined ? cur.reminders_enabled : Boolean(body.reminders_enabled);
  const tickets = body.tickets === undefined ? cur.tickets : Boolean(body.tickets);

  let palette = cur.palette || 'original';
  if (body.palette !== undefined) {
    const p = String(body.palette || '').trim();
    if (!TPL.PALETTES.some((x) => x.key === p)) return fail(res, 400, 'لوحة ألوان غير معروفة');
    palette = p;
  }
  let verse = cur.verse || 'auto';
  if (body.verse !== undefined) {
    const v = String(body.verse || '').trim();
    if (!['auto', 'full', 'short', 'none'].includes(v)) return fail(res, 400, 'اختيار آية غير معروف');
    verse = v;
  }
  const thanksEnabled = body.thanks_enabled === undefined ? (cur.thanks_enabled !== false) : Boolean(body.thanks_enabled);
  // تغيير تاريخ المناسبة (يفتح/يغلق صفحة الشكر). guest_token اختياري: يطبّق على دفتر ذلك الضيف.
  if (body.event_date !== undefined) {
    const ed = validEventDate(body.event_date);
    if (!ed) return fail(res, 400, 'تاريخ غير صحيح — اختر يوماً موجوداً بين 2020-01-01 و2035-12-31');
    let targetNb = nb.id;
    if (body.guest_token) {
      const g = await guestByToken(String(body.guest_token).slice(0, 60));
      if (g && g.notebook_id) {
        const own = await db.get(
          'SELECT id FROM notebooks WHERE id = $1 AND customer_id = $2',
          [g.notebook_id, req.user.id]
        );
        if (own) targetNb = own.id;
      }
    }
    await db.query('UPDATE notebooks SET event_date = $1 WHERE id = $2', [ed, targetNb]);
  }
  const thanksText = body.thanks_text === undefined
    ? String(cur.thanks_text || '')
    : (cleanText(body.thanks_text, 160) || '');

  await db.query(
    `INSERT INTO invite_design (notebook_id, template, palette, verse, thanks_enabled, thanks_text, reminders_enabled, tickets)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     ON CONFLICT (notebook_id) DO UPDATE SET
       template = EXCLUDED.template,
       palette = EXCLUDED.palette,
       verse = EXCLUDED.verse,
       thanks_enabled = EXCLUDED.thanks_enabled,
       thanks_text = EXCLUDED.thanks_text,
       reminders_enabled = EXCLUDED.reminders_enabled,
       tickets = EXCLUDED.tickets,
       updated_at = now()`,
    [nb.id, template, palette, verse, thanksEnabled, thanksText, reminders, tickets]
  );
  const design = await designOf(nb.id);
  const applied = TPL.templateFor(design.template, nb.occasion);
  res.json({
    design,
    applied: {
      key: applied.key, label: applied.label, eyebrow: applied.eyebrow,
      palette: TPL.PALETTES.find((p) => p.key === design.palette) || TPL.PALETTES[0],
    },
    message: 'انحفظ — نفس الشكل على صفحة الضيف والكرت وملف الطباعة',
  });
}

router.put('/api/invite/design', auth.requireAuth, asyncRoute(saveDesign));
router.patch('/api/invite/design', auth.requireAuth, asyncRoute(saveDesign));

/* ─────────────────────── صورة الدعوة ───────────────────────
 * العميل يرفع صورة مقصوصة من الجهاز (تُعاد ترميزها هناك فيزول EXIF).
 * نخزّنها في جدول خاص بالدعوة حتى لا نلمس جدول photos المشترك.
 */
const PHOTO_MAX_BYTES = 700 * 1024;

router.post('/api/invite/photo', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = await loadNotebook(req.user.id);
  if (!nb) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  const raw = String((req.body || {}).data || '');
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(raw);
  if (!m) return fail(res, 400, 'أرسل الصورة من الاستوديو (JPG أو PNG)');
  const mime = m[1];
  const bytes = Buffer.from(m[2], 'base64');
  if (!bytes.length) return fail(res, 400, 'الصورة فاضية');
  if (bytes.length > PHOTO_MAX_BYTES) return fail(res, 413, 'الصورة كبيرة — صغّرها من الاستوديو أولاً');
  await db.query(
    `INSERT INTO invite_photo (notebook_id, mime, bytes, updated_at)
     VALUES ($1,$2,$3,now())
     ON CONFLICT (notebook_id) DO UPDATE SET mime = EXCLUDED.mime, bytes = EXCLUDED.bytes, updated_at = now()`,
    [nb.id, mime, bytes]
  );
  const design = await designOf(nb.id);
  res.json({ ok: true, design, photo_url: design.photo_url, message: 'الصورة انحفظت — تطلع في الدعوة والكرت والطباعة' });
}));

router.delete('/api/invite/photo', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = await loadNotebook(req.user.id);
  if (!nb) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  await db.query('DELETE FROM invite_photo WHERE notebook_id = $1', [nb.id]);
  res.json({ ok: true, has_photo: false, message: 'انشالت الصورة' });
}));

/** عامة: الصورة نفسها — بلا بيانات صاحبها، وبتخزين مؤقت في المتصفح. */
router.get('/api/invite/photo/:notebook', asyncRoute(async (req, res) => {
  const id = Number(req.params.notebook);
  if (!Number.isFinite(id) || id <= 0) return res.status(404).end();
  const row = await db.get('SELECT mime, bytes FROM invite_photo WHERE notebook_id = $1', [id]);
  if (!row || !row.bytes) return res.status(404).end();
  res.set('Content-Type', row.mime || 'image/jpeg');
  res.set('Cache-Control', 'public, max-age=86400');
  res.set('X-Content-Type-Options', 'nosniff');
  res.end(row.bytes);
}));

/* ─────────────────────── المعاينة ─────────────────────── */

/** مفتاح معاينة موقّع: يفتح الصفحة في تبويب جديد بلا تسجيل دخول، لمدة يوم. */
function previewKey(notebookId) {
  const exp = Date.now() + 24 * 3600 * 1000;
  const body = `${notebookId}.${exp}`;
  const sig = crypto.createHmac('sha256', PREVIEW_SECRET).update(body).digest('base64url').slice(0, 24);
  return `${body}.${sig}`;
}
function readPreviewKey(key) {
  const parts = String(key || '').split('.');
  if (parts.length !== 3) return null;
  const [id, exp, sig] = parts;
  const want = crypto.createHmac('sha256', PREVIEW_SECRET).update(`${id}.${exp}`).digest('base64url').slice(0, 24);
  if (!auth.safeEqual(sig, want)) return null;
  if (Number(exp) < Date.now()) return null;
  return toInt(id) || null;
}

/* POST /api/invite/preview — مستند كامل للدعوة ببيانات المسودة (قبل الحفظ). */
router.post('/api/invite/preview', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = await loadNotebook(req.user.id);
  if (!nb) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  const body = req.body || {};
  const design = await designOf(nb.id);
  const saved = (await inviteSettings(nb)).settings;
  const first = await db.get('SELECT name FROM guests WHERE notebook_id = $1 ORDER BY id LIMIT 1', [nb.id]);
  const view = {
    template: body.template && TPL.SPECS[body.template] ? body.template : design.template,
    palette: body.palette && TPL.PALETTES.some((p) => p.key === body.palette) ? body.palette : design.palette,
    verse: body.verse !== undefined && ['auto', 'full', 'short', 'none'].includes(String(body.verse))
      ? String(body.verse) : design.verse,
    photo_url: body.photo_url !== undefined && body.photo_url === ''
      ? '' : (body.photo_url || design.photo_url),
    occasion: nb.occasion,
    occasion_name: cleanText(body.occasion_name, 80) || saved.occasion_name,
    when_text: body.when_text === undefined ? saved.date_text : (cleanText(body.when_text, 60) || ''),
    time_text: body.time_text === undefined ? saved.time_text : (cleanText(body.time_text, 40) || ''),
    place: body.place === undefined ? saved.place : (cleanText(body.place, 120) || ''),
    welcome: body.welcome === undefined ? saved.welcome : (cleanText(body.welcome, 240) || ''),
    guest_name: cleanText(body.guest_name, 60) || (first && first.name) || 'ضيفنا العزيز',
  };
  const spec = TPL.templateFor(view.template, nb.occasion);
  const thanksPreview = Boolean(body.thanks);
  const html = guestDoc(
    thanksPreview ? { ...view, occasion_name: 'شكراً لحضوركم', welcome: design.thanks_text || 'شكراً لحضورك ومشاركتنا الفرح — دعاؤكم وسام لنا.' } : view,
    {
      name: view.guest_name, status: 'pending', headcount: 1, token: '', event_date: nb.event_date,
    },
    { preview: true, relativeFonts: true, thanks: thanksPreview, thanksText: design.thanks_text || 'شكراً لحضورك ومشاركتنا الفرح — دعاؤكم وسام لنا.' }
  );
  res.json({
    html,
    template: spec.key,
    template_label: spec.label,
    eyebrow: spec.eyebrow,
    view,
    preview_url: `${PUBLIC_BASE}/i/${previewKey(nb.id)}`,
  });
}));

/* GET /i/:key — المفتاح الموقّع: نفس صفحة الضيف بلا بيانات ضيف حقيقي. */
router.get('/i/:key', pageLimiter, asyncRoute(async (req, res) => {
  const notebookId = readPreviewKey(req.params.key);
  if (!notebookId) return res.status(404).type('html').send(shell('انتهت المعاينة', '<p class="note">رابط المعاينة صالح ليوم واحد. ارجع للتطبيق واضغط «شوف كذا يشوفها الضيف» من جديد.</p>'));
  const nb = await db.get(
    `SELECT n.*, h.name AS hall_name, h.area AS hall_area FROM notebooks n LEFT JOIN halls h ON h.id = n.hall_id WHERE n.id = $1`,
    [notebookId]
  );
  if (!nb) return res.status(404).type('html').send(shell('معاينة غير متاحة', '<p class="note">المناسبة غير موجودة.</p>'));
  const design = await designOf(nb.id);
  const inv = (await inviteSettings(nb)).settings;
  const view = viewOf(nb, inv, design, 'ضيفنا العزيز');
  const html = guestDoc(view, { name: 'ضيفنا العزيز', status: 'pending', headcount: 1, token: '', event_date: nb.event_date },
    { preview: true, artworkUrl: await artworkUrlFor(nb.id) });
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy', `default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; font-src ${FRONTEND_BASE}; frame-ancestors 'none'; base-uri 'none'`);
  res.send(html);
}));

/* ─────────────────────── الصفحة العامة للضيف ─────────────────────── */

async function guestByToken(token) {
  return db.get(
    `SELECT g.id, g.name, g.status, g.headcount, g.token, g.notebook_id,
            n.title, n.occasion, n.event_date, n.slot, n.venue_name, n.card_show_place,
            h.name AS hall_name, h.area AS hall_area
       FROM guests g JOIN notebooks n ON n.id = g.notebook_id
       LEFT JOIN halls h ON h.id = n.hall_id
      WHERE g.token = $1`,
    [token]
  );
}

/* GET /r/:token — صفحة الضيف: الدعوة المصمّمة + تأكيد الحضور تحتها. */
router.get('/r/:token', pageLimiter, asyncRoute(async (req, res) => {
  const token = String(req.params.token || '').slice(0, 60);
  const g = await guestByToken(token);
  if (!g) {
    return res.status(404).type('html').send(shell('الرابط غير صحيح',
      '<p class="note">تأكد من الرابط اللي وصلك في واتساب، أو اطلب من صاحب المناسبة يرسله لك من جديد.</p>'));
  }
  const nb = { ...g, id: g.notebook_id };
  await recordRef(g.id, req.query.ref);
  const design = await designOf(g.notebook_id);
  const inv = (await inviteSettings(nb)).settings;
  const view = viewOf(nb, inv, design, g.name);

  // بعد يوم المناسبة تتحوّل الدعوة نفسها إلى صفحة شكر (اختياري، افتراضياً مفعّلة).
  const thanksMode = design.thanks_enabled && afterEventDay(g.event_date);
  res.set('X-Inv-Nb', String(g.notebook_id || ''));
  res.set('X-Inv-Date', (g.event_date instanceof Date) ? g.event_date.toISOString().slice(0, 10) : String(g.event_date || '').slice(0, 10));
  res.set('X-Inv-Thanks', thanksMode ? '1' : '0');
  const thanksText = design.thanks_text || 'شكراً لحضورك ومشاركتنا الفرح — دعاؤكم وسام لنا.';
  if (thanksMode) {
    await db.query(
      `INSERT INTO invite_design (notebook_id, thanks_views) VALUES ($1, 1)
       ON CONFLICT (notebook_id) DO UPDATE SET thanks_views = invite_design.thanks_views + 1`,
      [g.notebook_id]
    ).catch(() => {});
  }
  const pageView = thanksMode
    ? { ...view, occasion_name: 'شكراً لحضوركم', welcome: thanksText, photo_url: design.thanks_photo_url || THANKS_PLACEHOLDER }
    : view;

  const html = guestDoc(pageView, g, {
    saved: String(req.query.saved || '') === '1',
    wished: String(req.query.wished || '') === '1',
    thanks: thanksMode,
    thanksText,
    voiceUrl: design.voice_url || '',
    voiceSecs: design.voice_secs || 0,
    artworkUrl: await artworkUrlFor(g.notebook_id),
  });
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy',
    `default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; font-src ${FRONTEND_BASE}; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`);
  res.send(html);
}));

/* ─────────────────────── صورة صفحة الشكر ─────────────────────── */

router.post('/api/invite/thanks-photo', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = await loadNotebook(req.user.id);
  if (!nb) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  const raw = String((req.body || {}).data || '');
  const m = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(raw);
  if (!m) return fail(res, 400, 'أرسل الصورة من الاستوديو (JPG أو PNG)');
  const mime = m[1];
  const bytes = Buffer.from(m[2], 'base64');
  if (!bytes.length) return fail(res, 400, 'الصورة فاضية');
  if (bytes.length > PHOTO_MAX_BYTES) return fail(res, 413, 'الصورة كبيرة — صغّرها من الاستوديو أولاً');
  await db.query(
    `INSERT INTO invite_thanks_photo (notebook_id, mime, bytes, updated_at)
     VALUES ($1,$2,$3,now())
     ON CONFLICT (notebook_id) DO UPDATE SET mime = EXCLUDED.mime, bytes = EXCLUDED.bytes, updated_at = now()`,
    [nb.id, mime, bytes]
  );
  const design = await designOf(nb.id);
  res.json({ ok: true, design, thanks_photo_url: design.thanks_photo_url, message: 'صورة الشكر انحفظت — تطلع بعد يوم المناسبة' });
}));

router.delete('/api/invite/thanks-photo', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = await loadNotebook(req.user.id);
  if (!nb) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  await db.query('DELETE FROM invite_thanks_photo WHERE notebook_id = $1', [nb.id]);
  res.json({ ok: true, has_thanks_photo: false, message: 'انشالت صورة الشكر' });
}));

router.get('/api/invite/thanks-photo/:notebook', asyncRoute(async (req, res) => {
  const id = Number(req.params.notebook);
  if (!Number.isFinite(id) || id <= 0) return res.status(404).end();
  const row = await db.get('SELECT mime, bytes FROM invite_thanks_photo WHERE notebook_id = $1', [id]).catch(() => null);
  if (!row || !row.bytes) return res.status(404).end();
  res.set('Content-Type', row.mime || 'image/jpeg');
  res.set('Cache-Control', 'public, max-age=3600');
  res.set('X-Content-Type-Options', 'nosniff');
  res.end(row.bytes);
}));

/* ─────────────────────── صورة الآية (خط الثلث) ─────────────────────── */
const VERSE_IMG_MAX = 420 * 1024;

router.post('/api/invite/verse-image', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = await loadNotebook(req.user.id);
  if (!nb) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  const raw = String((req.body || {}).data || '');
  const m = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(raw);
  if (!m) return fail(res, 400, 'أرسل صورة المخطوطة (PNG أو JPG)');
  const bytes = Buffer.from(m[2], 'base64');
  if (!bytes.length) return fail(res, 400, 'الصورة فاضية');
  if (bytes.length > VERSE_IMG_MAX) return fail(res, 413, 'الصورة أكبر من ٣٠٠ كيلوبايت بعد المعالجة');
  const mime = 'image/' + (m[1].toLowerCase() === 'jpg' ? 'jpeg' : m[1].toLowerCase());
  const w = Math.max(0, Math.min(4000, Number((req.body || {}).width) || 0));
  const h = Math.max(0, Math.min(4000, Number((req.body || {}).height) || 0));
  await db.query(
    `INSERT INTO invite_verse_image (notebook_id, mime, bytes, width, height, updated_at) VALUES ($1,$2,$3,$4,$5,now())
     ON CONFLICT (notebook_id) DO UPDATE SET mime=EXCLUDED.mime, bytes=EXCLUDED.bytes, width=EXCLUDED.width, height=EXCLUDED.height, updated_at=now()`,
    [nb.id, mime, bytes, w, h]
  );
  const design = await designOf(nb.id);
  res.json({ ok: true, design, bytes: bytes.length, message: 'انحفظت صورة الآية — تظهر أعلى الكرت' });
}));

router.delete('/api/invite/verse-image', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = await loadNotebook(req.user.id);
  if (!nb) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  await db.query('DELETE FROM invite_verse_image WHERE notebook_id = $1', [nb.id]);
  res.json({ ok: true, has_verse_image: false, message: 'رجعت الآية المكتوبة' });
}));

router.get('/api/invite/verse-image/:notebook', asyncRoute(async (req, res) => {
  const id = Number(req.params.notebook);
  if (!Number.isFinite(id) || id <= 0) return res.status(404).end();
  const row = await db.get('SELECT mime, bytes FROM invite_verse_image WHERE notebook_id = $1', [id]).catch(() => null);
  if (!row || !row.bytes) return res.status(404).end();
  res.set('Content-Type', row.mime || 'image/png');
  res.set('Cache-Control', 'public, max-age=86400');
  res.set('X-Content-Type-Options', 'nosniff');
  res.end(row.bytes);
}));

/* ─────────────────────── الرسالة الصوتية ─────────────────────── */
const VOICE_MAX_BYTES = 1200 * 1024;
const VOICE_TYPES = ['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/aac', 'audio/x-m4a'];

router.post('/api/invite/voice', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = await loadNotebook(req.user.id);
  if (!nb) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  const raw = String((req.body || {}).data || '');
  const m = /^data:(audio\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(raw);
  if (!m) return fail(res, 400, 'أرسل التسجيل من الاستوديو');
  const mime = m[1].toLowerCase();
  if (VOICE_TYPES.indexOf(mime) === -1) return fail(res, 400, 'صيغة الصوت غير مدعومة');
  const bytes = Buffer.from(m[2], 'base64');
  if (!bytes.length) return fail(res, 400, 'التسجيل فاضي');
  if (bytes.length > VOICE_MAX_BYTES) return fail(res, 413, 'التسجيل أكبر من المسموح — سجّل أقصر');
  const secs = Math.max(0, Math.min(60, Math.round(Number((req.body || {}).secs) || 0)));
  await db.query(
    `INSERT INTO invite_voice (notebook_id, mime, bytes, secs, updated_at) VALUES ($1,$2,$3,$4,now())
     ON CONFLICT (notebook_id) DO UPDATE SET mime = EXCLUDED.mime, bytes = EXCLUDED.bytes, secs = EXCLUDED.secs, updated_at = now()`,
    [nb.id, mime, bytes, secs]
  );
  const design = await designOf(nb.id);
  res.json({ ok: true, design, voice_url: design.voice_url, secs, message: 'التسجيل انحفظ — يظهر للضيف بزر تشغيل' });
}));

router.delete('/api/invite/voice', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = await loadNotebook(req.user.id);
  if (!nb) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  await db.query('DELETE FROM invite_voice WHERE notebook_id = $1', [nb.id]);
  res.json({ ok: true, has_voice: false, message: 'انشال التسجيل' });
}));

/** عامة: الصوت — يدعم Range حتى يعمل الشريط على الآيفون. */
router.get('/api/invite/voice/:notebook', asyncRoute(async (req, res) => {
  const id = Number(req.params.notebook);
  if (!Number.isFinite(id) || id <= 0) return res.status(404).end();
  const row = await db.get('SELECT mime, bytes FROM invite_voice WHERE notebook_id = $1', [id]);
  if (!row || !row.bytes) return res.status(404).end();
  const buf = row.bytes;
  res.set('Content-Type', row.mime || 'audio/webm');
  res.set('Accept-Ranges', 'bytes');
  res.set('Cache-Control', 'public, max-age=86400');
  res.set('X-Content-Type-Options', 'nosniff');
  const range = String(req.headers.range || '');
  const mm = /^bytes=(\d*)-(\d*)$/.exec(range);
  if (mm) {
    const total = buf.length;
    let start = mm[1] === '' ? null : Number(mm[1]);
    let end = mm[2] === '' ? null : Number(mm[2]);
    if (start === null) { start = Math.max(0, total - (end || 0)); end = total - 1; }
    else if (end === null || end >= total) end = total - 1;
    if (start > end || start >= total) {
      res.status(416).set('Content-Range', `bytes */${total}`).end();
      return;
    }
    res.status(206);
    res.set('Content-Range', `bytes ${start}-${end}/${total}`);
    res.end(buf.subarray(start, end + 1));
    return;
  }
  res.end(buf);
}));

/* ─────────────────────── دفتر التهاني ───────────────────────
 * نموذج HTML عادي (بلا جافاسكربت) حتى يظل يشتغل على أي شبكة وأي متصفح.
 */
const formParser = express.urlencoded({ extended: false, limit: '8kb' });

router.post('/api/invite/wish', pageLimiter, formParser, asyncRoute(async (req, res) => {
  const token = String((req.body || {}).token || '').slice(0, 60);
  const g = await guestByToken(token);
  if (!g) return res.redirect(303, '/');
  const name = cleanText((req.body || {}).name, 40) || g.name || 'ضيف';
  const text = cleanText((req.body || {}).text, 140);
  if (text) {
    await db.query(
      'INSERT INTO invite_wish (notebook_id, guest_id, name, text) VALUES ($1,$2,$3,$4)',
      [g.notebook_id, g.id, name, text]
    );
  }
  res.redirect(303, `/r/${encodeURIComponent(token)}?wished=${text ? 1 : 0}`);
}));

router.get('/api/invite/wishes', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = await loadNotebook(req.user.id);
  if (!nb) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  const rows = await db.all(
    'SELECT id, name, text, hidden, created_at FROM invite_wish WHERE notebook_id = $1 ORDER BY created_at DESC LIMIT 200',
    [nb.id]
  );
  res.json({
    total: rows.length,
    shown: rows.filter((r) => !r.hidden).length,
    items: rows.map((r) => ({ id: r.id, name: r.name, text: r.text, hidden: r.hidden, at: stamp(r.created_at) })),
  });
}));

router.post('/api/invite/wishes/:id/hide', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = await loadNotebook(req.user.id);
  if (!nb) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  const id = Number(req.params.id);
  const row = await db.get('SELECT id, hidden FROM invite_wish WHERE id = $1 AND notebook_id = $2', [id, nb.id]);
  if (!row) return fail(res, 404, 'التهنئة غير موجودة');
  const hidden = !row.hidden;
  await db.query('UPDATE invite_wish SET hidden = $1 WHERE id = $2', [hidden, id]);
  res.json({ ok: true, id, hidden });
}));

/* ─────────────────────── حضور بالاسم + مطابع + إحالة ─────────────────────── */

/** تطبيع عربي: همزات، تاء مربوطة، ألف مقصورة، تشكيل، مسافات. */
function normAr(s) {
  return String(s || '')
    .replace(/[\u064B-\u0652\u0670\u0640]/g, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/* GET /api/invite/checkin?q=… — بحث بالاسم داخل ضيوف دفترك. */
router.get('/api/invite/checkin', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = await loadNotebook(req.user.id);
  if (!nb) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  const q = normAr(req.query.q || '');
  const rows = await db.all(
    `SELECT id, name, status, headcount, attended_at, referred_by FROM guests
      WHERE notebook_id = $1 ORDER BY attended_at NULLS LAST, name LIMIT 800`,
    [nb.id]
  );
  const items = rows
    .filter((r) => !q || normAr(r.name).indexOf(q) !== -1)
    .slice(0, 60)
    .map((r) => ({
      id: r.id, name: r.name, status: r.status, headcount: Number(r.headcount || 1),
      attended: Boolean(r.attended_at), attended_at: stamp(r.attended_at),
      ref: r.referred_by || '',
    }));
  const total = rows.length;
  const attended = rows.filter((r) => r.attended_at).length;
  const referred = rows.filter((r) => r.referred_by).length;
  res.json({ total, attended, referred, items });
}));

/* POST /api/invite/checkin/:id — تسجيل/إلغاء حضور ضيف بالاسم. */
router.post('/api/invite/checkin/:id', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = await loadNotebook(req.user.id);
  if (!nb) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  const id = Number(req.params.id);
  const row = await db.get('SELECT id, attended_at FROM guests WHERE id = $1 AND notebook_id = $2', [id, nb.id]);
  if (!row) return fail(res, 404, 'الضيف غير موجود');
  const on = req.body && req.body.attended !== undefined ? Boolean(req.body.attended) : !row.attended_at;
  await db.query('UPDATE guests SET attended_at = $1 WHERE id = $2', [on ? new Date() : null, id]);
  res.json({ ok: true, id, attended: on });
}));

/* GET /api/invite/print-shops — مطابع شريكة (بلا دفع داخل التطبيق). */
router.get('/api/invite/print-shops', auth.requireAuth, asyncRoute(async (req, res) => {
  const rows = await db.all(
    'SELECT id, name, area, phone, note FROM print_shop WHERE active ORDER BY id LIMIT 30'
  ).catch(() => []);
  res.json({
    shops: rows,
    share_note: 'التطبيق يأخذ حصة من كل طلب يمر عبره — الدفع عند المطبعة، ما فيه دفع داخل التطبيق.',
    spec: 'A5 (148×210 مم) أو A6 — ورق 300 جرام، وجهين، وهامش قصّ 3 مم.',
  });
}));

/* سطر الإحالة: يُسجَّل مرة واحدة عند أول فتح للرابط. */
async function recordRef(guestId, ref) {
  const code = cleanText(ref, 24);
  if (!code || !guestId) return;
  await db.query(
    "UPDATE guests SET referred_by = $1 WHERE id = $2 AND (referred_by IS NULL OR referred_by = '')",
    [code, guestId]
  ).catch(() => {});
}

/* ─────────────────────── الطباعة A5 / A6 ─────────────────────── */

const SIZES = {
  a5: { w: 148, h: 210, px: [1748, 2481] },
  a6: { w: 105, h: 148, px: [1240, 1748] },
};

/* GET /r/:token/print?size=a5|a6&blank=1 — ورقة دعوة جاهزة للطباعة أو PDF. */
router.get('/r/:token/print', pageLimiter, asyncRoute(async (req, res) => {
  const token = String(req.params.token || '').slice(0, 60);
  const sizeKey = SIZES[String(req.query.size || 'a5')] ? String(req.query.size || 'a5') : 'a5';
  const size = SIZES[sizeKey];
  const blank = String(req.query.blank || '') === '1';
  const g = await guestByToken(token);
  if (!g) return res.status(404).type('html').send(shell('الرابط غير صحيح', '<p class="note">ملف الطباعة يُبنى من رابط دعوة صحيح.</p>'));
  const nb = { ...g, id: g.notebook_id };
  const design = await designOf(g.notebook_id);
  const inv = (await inviteSettings(nb)).settings;
  const view = viewOf(nb, inv, design, blank ? '' : g.name);
  const spec = TPL.templateFor(design.template, g.occasion);
  const viewJson = JSON.stringify(view).replace(/</g, '\\u003c');

  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Security-Policy',
    `default-src 'none'; img-src 'self' data: blob:; style-src 'unsafe-inline'; font-src ${FRONTEND_BASE}; script-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'none'`);
  res.send(`<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>طباعة الدعوة ${sizeKey.toUpperCase()} — ${H(inv.occasion_name)}</title>
${fontCss()}<style>${TPL.CSS}</style>
<style>
@page{size:${size.w}mm ${size.h}mm;margin:0}
html,body{margin:0;padding:0;background:#ece7e1}
.page{width:${size.w}mm;height:${size.h}mm;margin:14px auto;overflow:hidden;box-shadow:0 6px 20px rgba(0,0,0,.18)}
.page .inv{width:100%;height:100%;--u:${(size.w / 100).toFixed(3)}mm}
.tools{max-width:${size.w}mm;margin:14px auto 0;display:flex;gap:8px;flex-wrap:wrap;font-family:Tajawal,sans-serif}
.tools button,.tools a{flex:1 1 44%;padding:12px;border-radius:14px;border:1px solid #d9ccc4;background:#fff;font-family:inherit;font-size:14px;font-weight:700;color:#3a2b2b;text-decoration:none;text-align:center}
.tools button.main{background:${spec.bg[0]};color:${spec.ink};border-color:transparent}
.tools .hint{flex:1 1 100%;font-size:11.5px;color:#6b5f5a;text-align:center;margin:2px 0 0}
@media print{body{background:#fff}.tools{display:none}.page{margin:0;box-shadow:none}}
</style></head><body>
<div class="page" id="invPage">${TPL.html(view, { unit: 3.9 })}</div>
<div class="tools">
  <button class="main" id="pdfBtn">⤓ حمّل PDF (${sizeKey.toUpperCase()})</button>
  <button id="printBtn">🖨 اطبعها</button>
  <div class="hint">${blank ? 'نسخة فارغة بلا اسم ضيف — تنكتب باليد.' : `نسخة باسم: ${H(g.name)}`} · مقاس ${size.w}×${size.h} مم</div>
</div>
<script src="/api/invite/templates.js"></script>
<script>
(function(){
  var px={w:${size.px[0]},h:${size.px[1]}};
  var pt=${JSON.stringify(sizeKey === 'a5' ? [420, 595] : [298, 420])};
  var view=${viewJson};
  var guest=${blank ? 'false' : 'true'};
  var btn=document.getElementById('pdfBtn');
  document.getElementById('printBtn').onclick=function(){window.print();};
  function done(){btn.disabled=false;btn.textContent='⤓ حمّل PDF (${sizeKey.toUpperCase()})';}
  btn.onclick=function(){
    btn.disabled=true;btn.textContent='جاري التجهيز…';
    var go=function(){
      try{
        var draw=function(img,shot){
          try{
            var c=document.createElement('canvas');c.width=px.w;c.height=px.h;
            INVITE_TPL.poster(c,view,{guest:guest,photo:img||null,verseImg:shot||null});
            var url=c.toDataURL('image/jpeg',0.93);
            var blob=INVITE_TPL.pdfFromJpeg(url.split(',')[1],c.width,c.height,pt[0],pt[1]);
            var name='invitation-${sizeKey}-'+Date.now()+'.pdf';
            var file=new File([blob],name,{type:'application/pdf'});
            var save=function(){var a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;document.body.appendChild(a);a.click();setTimeout(function(){URL.revokeObjectURL(a.href);a.remove();},4000);done();};
            if(navigator.canShare&&navigator.canShare({files:[file]})){
              navigator.share({files:[file],title:'دعوة'}).then(done,function(){save();});
            } else save();
          }catch(e){done();alert('ما قدرنا نجهّز الملف — استخدم زر الطباعة واختر «حفظ كـPDF».');}
        };
        var withVerse=function(photoImg){
          if(!view.verse_image){draw(photoImg,null);return;}
          var v=new Image();v.crossOrigin='anonymous';
          v.onload=function(){draw(photoImg,v);};
          v.onerror=function(){draw(photoImg,null);};
          v.src=view.verse_image+'&_='+Date.now();
        };
        if(view.photo_url){
          var im=new Image();im.crossOrigin='anonymous';
          im.onload=function(){withVerse(im);};
          im.onerror=function(){withVerse(null);};
          im.src=view.photo_url+'&_='+Date.now();
        } else withVerse(null);
      }catch(e){done();}
    };
    if(document.fonts&&document.fonts.load){
      Promise.all([
        document.fonts.load('700 100px Amiri'),
        document.fonts.load('400 40px Tajawal'),
        document.fonts.load('700 40px Tajawal')
      ]).then(go).catch(go);
    } else go();
  };
})();
</script>
</body></html>`);
}));

/* الملف المشترك نفسه — المتصفح يحمّله من هنا (مصدر واحد للقوالب). */
const TPL_SRC = (() => {
  try {
    return fs.readFileSync(path.join(__dirname, 'invite-templates.js'), 'utf8');
  } catch (e) {
    return '';
  }
})();
router.get('/api/invite/templates.js', (req, res) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=600');
  res.send(TPL_SRC || '/* ملف القوالب غير متاح */');
});

/* ─────────────────────── الإشعارات الفورية لصاحب المناسبة ─────────────────────── */

/**
 * كل رد ضيف = سطر في guests.replied_at. لا نكتب شيئاً في مسار الرد نفسه:
 * نشتق التغذية من الحقل ونحفظ «آخر اطلاع» في invite_seen.
 */
async function feedOf(notebookId, limit) {
  const seen = await db.get('SELECT seen_at FROM invite_seen WHERE notebook_id = $1', [notebookId]);
  const lastSeen = seen ? seen.seen_at : null;
  const rows = await db.all(
    `SELECT id, name, status, headcount, replied_at
       FROM guests WHERE notebook_id = $1 AND replied_at IS NOT NULL
      ORDER BY replied_at DESC LIMIT $2`,
    [notebookId, limit || 20]
  );
  const unread = await db.get(
    `SELECT count(*)::int AS n FROM guests
      WHERE notebook_id = $1 AND replied_at IS NOT NULL
        AND ($2::timestamptz IS NULL OR replied_at > $2::timestamptz)`,
    [notebookId, lastSeen]
  );
  return {
    items: rows.map((r) => ({
      guest_id: r.id,
      name: r.name,
      status: r.status,
      headcount: Number(r.headcount || 0),
      at: stamp(r.replied_at),
      text: r.status === 'confirmed'
        ? `${r.name} أكّد الحضور${Number(r.headcount) > 1 ? ` — ${Number(r.headcount)} أشخاص` : ''}`
        : r.status === 'declined' ? `${r.name} اعتذر عن الحضور` : `${r.name} أعاد الحالة إلى «لم يرد»`,
    })),
    unread: Number((unread && unread.n) || 0),
    seen_at: stamp(lastSeen),
  };
}

/* GET /api/invite/feed — آخر الردود + عدّاد غير المقروء (للتحديث الدوري). */
router.get('/api/invite/feed', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = await loadNotebook(req.user.id);
  if (!nb) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  res.json({ feed: await feedOf(nb.id, 20) });
}));

/* POST /api/invite/feed/seen — «تم الاطلاع»: تصفير العدّاد. */
router.post('/api/invite/feed/seen', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = await loadNotebook(req.user.id);
  if (!nb) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  await db.query(
    `INSERT INTO invite_seen (notebook_id, seen_at) VALUES ($1, now())
     ON CONFLICT (notebook_id) DO UPDATE SET seen_at = now()`,
    [nb.id]
  );
  res.json({ feed: await feedOf(nb.id, 20) });
}));

/* ─────────────────────── التذكيرات التلقائية ─────────────────────── */

/**
 * يولّد التذكيرات المستحقة لهذا الدفتر — idempotent:
 *   pending_1d : لكل ضيف لم يرد، اليوم = يوم المناسبة − 1
 *   ticket_4h  : للمناسبات اللي فيها تذاكر، يوم المناسبة، للضيوف المؤكدين
 * القيد UNIQUE(guest_id, kind) يضمن إن الضيف نفسه ما توصله نفس التذكرة مرتين.
 */
async function generateReminders(notebookId, todayOverride) {
  const nb = await db.get(
    `SELECT n.id, n.title, n.occasion, n.event_date, u.name AS host_name
       FROM notebooks n JOIN users u ON u.id = n.customer_id WHERE n.id = $1`,
    [notebookId]
  );
  if (!nb || !nb.event_date) return { created: 0, days_left: null };
  const design = await designOf(nb.id);
  if (!design.reminders_enabled) return { created: 0, days_left: null, disabled: true };

  const eventDate = isoOf(nb.event_date);
  const today = todayOverride || adenToday();
  const daysLeft = Math.round((new Date(eventDate + 'T00:00:00Z') - new Date(today + 'T00:00:00Z')) / 86400000);
  const inv = (await inviteSettings(nb)).settings;
  const host = String(nb.host_name || '').trim() || 'صاحب المناسبة';
  const occ = inv.occasion_name || nb.title || 'مناسبتنا';

  const plan = [];
  if (daysLeft === 1) plan.push({ kind: 'pending_1d', status: 'pending' });
  if (daysLeft === 0 && design.tickets) plan.push({ kind: 'ticket_4h', status: 'confirmed' });
  if (!plan.length) return { created: 0, days_left: daysLeft };

  let created = 0;
  for (const p of plan) {
    const guests = await db.all('SELECT id, name, phone, token FROM guests WHERE notebook_id = $1 AND status = $2', [nb.id, p.status]);
    for (const g of guests) {
      const url = `${PUBLIC_BASE}/r/${g.token}`;
      const when = p.kind === 'pending_1d' ? 'بكرة' : 'اليوم';
      const message = p.kind === 'pending_1d'
        ? `تذكير من ${host}: مناسبة «${occ}» ${when}${inv.date_text ? ` (${inv.date_text})` : ''}. ما وصلنا ردك بعد — أكّد حضورك من رابطك: ${url}`
        : `تذكير من ${host}: مناسبة «${occ}» ${when}. تذكرتك جاهزة على رابطك، وبوابة الدخول تفتح قبل الموعد: ${url}`;
      const ins = await db.get(
        `INSERT INTO guest_reminders (notebook_id, guest_id, kind, event_date, message, wa_link)
         VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (guest_id, kind) DO NOTHING RETURNING id`,
        [nb.id, g.id, p.kind, eventDate, message, waLink(g.phone, message)]
      );
      if (ins) created += 1;
    }
  }
  return { created, days_left: daysLeft };
}

/** صياغة صفوف التذكير للعرض (مع رابط واتساب وSMS جاهزين). */
async function reminderRows(notebookId) {
  const rows = await db.all(
    `SELECT r.*, g.name, g.phone, g.token, g.status
       FROM guest_reminders r JOIN guests g ON g.id = r.guest_id
      WHERE r.notebook_id = $1
      ORDER BY r.kind, r.sent_at NULLS FIRST, g.name`,
    [notebookId]
  );
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    kind_label: r.kind === 'pending_1d' ? 'ما ردّ — المناسبة بكرة' : 'تذكير التذكرة — اليوم',
    guest_id: r.guest_id,
    name: r.name,
    phone: r.phone,
    status: r.status,
    message: r.message,
    wa_link: r.wa_link || waLink(r.phone, r.message),
    sms_href: smsHref(r.phone, r.message),
    sent_at: stamp(r.sent_at),
  }));
}

/* GET /api/invite/reminders — يولّد المستحق ثم يعرضه (تشغيل كسول عند فتح الشاشة). */
router.get('/api/invite/reminders', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = await loadNotebook(req.user.id);
  if (!nb) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  const gen = await generateReminders(nb.id, cleanText(req.query.today, 10) || undefined);
  const items = await reminderRows(nb.id);
  const design = await designOf(nb.id);
  res.json({
    reminders: items,
    created: gen.created || 0,
    days_left: gen.days_left === undefined ? null : gen.days_left,
    reminders_enabled: design.reminders_enabled,
    tickets: design.tickets,
    counts: {
      total: items.length,
      waiting: items.filter((i) => !i.sent_at).length,
      pending_1d: items.filter((i) => i.kind === 'pending_1d').length,
      ticket_4h: items.filter((i) => i.kind === 'ticket_4h').length,
    },
  });
}));

/* POST /api/invite/reminders/:id/sent — صاحب المناسبة ضغط «أرسلت». */
router.post('/api/invite/reminders/:id/sent', auth.requireAuth, asyncRoute(async (req, res) => {
  const id = toInt(req.params.id);
  if (!id) return fail(res, 400, 'رقم التذكير غير صحيح');
  const row = await db.get(
    `SELECT r.id, n.customer_id FROM guest_reminders r JOIN notebooks n ON n.id = r.notebook_id WHERE r.id = $1`,
    [id]
  );
  if (!row) return fail(res, 404, 'التذكير غير موجود');
  if (row.customer_id !== req.user.id) return fail(res, 403, 'هذا التذكير مو في دفترك');
  await db.query('UPDATE guest_reminders SET sent_at = now() WHERE id = $1', [id]);
  res.json({ ok: true });
}));

/* POST /api/jobs/invite-reminders — للمجدول: يولّد المستحق لكل المناسبات القريبة. */
router.post('/api/jobs/invite-reminders', asyncRoute(async (req, res) => {
  const today = cleanText((req.query && req.query.today) || (req.body && req.body.today), 10) || adenToday();
  const rows = await db.all(
    `SELECT id FROM notebooks
      WHERE is_active AND event_date BETWEEN $1::date - 1 AND $1::date
      ORDER BY id`,
    [today]
  );
  let created = 0;
  const per = [];
  for (const r of rows) {
    const out = await generateReminders(r.id, today);
    created += out.created || 0;
    if (out.created) per.push({ notebook_id: r.id, created: out.created });
  }
  res.json({ ok: true, today, notebooks: rows.length, created, per });
}));

/* ─────────────────────── لوحة الاستوديو ─────────────────────── */

/* GET /api/invite/studio — كل ما تحتاجه شاشة «دعوة الضيوف» بنظرة واحدة. */
router.get('/api/invite/studio', auth.requireAuth, asyncRoute(async (req, res) => {
  const nb = await loadNotebook(req.user.id);
  if (!nb) return fail(res, 404, 'ما قدرنا نفتح دفترك');
  const design = await designOf(nb.id);
  const inv = await inviteSettings(nb);
  const applied = TPL.templateFor(design.template, nb.occasion);
  const feed = await feedOf(nb.id, 6);
  const gen = await generateReminders(nb.id);
  const rem = await reminderRows(nb.id);
  const counts = await db.get(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE status = 'confirmed')::int AS confirmed,
            count(*) FILTER (WHERE status = 'pending')::int AS pending
       FROM guests WHERE notebook_id = $1`,
    [nb.id]
  );
  const sample = await db.get('SELECT token, name FROM guests WHERE notebook_id = $1 ORDER BY id LIMIT 1', [nb.id]);
  const waiting = rem.filter((r) => !r.sent_at);

  res.json({
    design,
    templates: TPL.list(),
    applied: { key: applied.key, label: applied.label, eyebrow: applied.eyebrow },
    invitation: inv.settings,
    defaults: inv.defaults,
    saved: inv.saved,
    notebook: {
      id: nb.id,
      title: nb.title,
      occasion: nb.occasion,
      event_date: isoOf(nb.event_date),
      date_ar: dateAr(nb.event_date),
      slot: nb.slot,
      hall_name: nb.hall_name || '',
    },
    guests: { total: counts.total, confirmed: counts.confirmed, pending: counts.pending },
    feed,
    reminders: {
      waiting: waiting.length,
      days_left: gen.days_left === undefined ? null : gen.days_left,
      items: waiting.slice(0, 12),
    },
    preview_url: `${PUBLIC_BASE}/i/${previewKey(nb.id)}`,
    sample_guest_url: sample ? `${PUBLIC_BASE}/r/${sample.token}` : null,
    print_url: sample ? `${PUBLIC_BASE}/r/${sample.token}/print` : null,
  });
}));

module.exports = { router, generateReminders, PUBLIC_BASE, validEventDate };
