'use strict';
/**
 * invite-templates.js — محرّك قوالب الدعوة الستة (ملف واحد للخادم والمتصفح).
 *
 * لماذا UMD: نفس ملف القوالب يُقدَّم من الخادم (صفحة الضيف، صفحة الطباعة) ويُحمّل
 * في التطبيق (tpl.js) لرسم كرت 1080×1920 وملف PDF — فلا تختلف النسختان أبداً.
 *   في Node: module.exports
 *   في المتصفح: window.INVITE_TPL
 *
 * القاعدة الذهبية: لا نص داخل الصورة. كل النصوص (الاسم، التاريخ، الوقت، المكان،
 * الترحيب) تُرسم وقت العرض من بيانات الدعوة، فتبقى قابلة للتعديل وصحيحة دائماً.
 *
 * كل القياسات بوحدة u = عرض الحاوية ÷ 100 — فالقالب نفسه يطلع صحيحاً على شاشة
 * 390px، وعلى كرت 1080px، وعلى ورقة A5/A6.
 */

(function (root, factory) {
  var T = factory();
  if (typeof module === 'object' && module.exports) module.exports = T;
  else root.INVITE_TPL = T;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  /* ─────────────────────────── أدوات هندسية ─────────────────────────── */

  function circle(cx, cy, r) {
    return `M${cx - r},${cy} a${r},${r} 0 1,0 ${2 * r},0 a${r},${r} 0 1,0 ${-2 * r},0`;
  }
  function rotEllipse(cx, cy, rx, ry, deg) {
    return `M${cx},${cy} m${-rx},0 a${rx},${ry} ${deg} 1,0 ${2 * rx},0 a${rx},${ry} ${deg} 1,0 ${-2 * rx},0`;
  }

  /* ─────────────────────────── زخارف يمنية ───────────────────────────
   * كل زخرفة = مسارات SVG جاهزة، ترسم في HTML كـ<path> وفي الكانفس كـPath2D
   * بنفس النص، فالشكل واحد في الصفحة والكرت والـPDF.
   */

  // قوس باب صنعاء: قوس مدبّب بدرجة، وعليه حجر مفتاح معيّن.
  var ARCH = 'M140,620 L140,330 C140,236 200,178 250,140 C300,102 392,54 500,14 C608,54 700,102 750,140 C800,178 860,236 860,330 L860,620';
  var ARCH_IN = 'M196,620 L196,352 C196,272 248,220 292,190 C336,160 408,120 500,86 C592,120 664,160 708,190 C752,220 804,272 804,352 L804,620';
  var KEYSTONE = 'M500,34 l26,34 -26,34 -26,-34 z';

  // قمرية: نصف دائرة بتقسيمات زجاج ملوّن (خطوط شعاعية + أقواس).
  function qamariya() {
    var out = ['M180,470 a320,320 0 0,1 640,0', 'M240,470 a260,260 0 0,1 520,0'];
    for (var i = 0; i <= 8; i += 1) {
      var a = Math.PI + (i / 8) * Math.PI;
      out.push(`M500,470 L${(500 + 320 * Math.cos(a)).toFixed(1)},${(470 + 320 * Math.sin(a)).toFixed(1)}`);
    }
    out.push('M500,470 L500,150');
    return out;
  }

  // خاتم الخطوبة: دائرتان متشابكتان + معيّن في نقطة التلاقي.
  function rings() {
    var out = [circle(392, 320, 150), circle(608, 320, 150), 'M500,148 l34,44 -34,44 -34,-44 z'];
    for (var i = 0; i < 3; i += 1) {
      out.push(circle(500, 320, 210 + i * 46));
    }
    return out;
  }

  // غار التخرج: فرعان من ورق اللاورا على جانبي الحرف.
  function laurel() {
    var out = ['M500,600 C300,556 176,410 186,214', 'M500,600 C700,556 824,410 814,214'];
    for (var i = 0; i < 8; i += 1) {
      var t = i / 7;
      var x = 500 - 314 * t * t - 60 * t;
      var y = 600 - 386 * t;
      out.push(rotEllipse(x, y, 52, 22, -35 - i * 6));
      out.push(rotEllipse(x + (500 - x) * 2, y, 52, 22, 35 + i * 6));
    }
    return out;
  }

  // عيد ميلاد: هلال + نجوم + قصاصات ملوّنة.
  function party() {
    var out = ['M640,150 a132,132 0 1,0 -74,-214 a104,104 0 1,1 74,214'];
    var stars = [[250, 180, 26], [760, 330, 18], [300, 420, 14], [690, 470, 22], [430, 110, 12]];
    stars.forEach(function (s) {
      var x = s[0]; var y = s[1]; var r = s[2];
      out.push(`M${x},${y - r} L${x + r * 0.32},${y - r * 0.32} L${x + r},${y} L${x + r * 0.32},${y + r * 0.32} L${x},${y + r} L${x - r * 0.32},${y + r * 0.32} L${x - r},${y} L${x - r * 0.32},${y - r * 0.32} Z`);
    });
    return out;
  }

  // مشربية المؤتمر: نجمة ثمانية في مربّع تتكرّر كبلاط.
  var TILE = 'M50,4 L61,39 L96,50 L61,61 L50,96 L39,61 L4,50 L39,39 Z';
  var TILE2 = 'M50,22 L57,43 L78,50 L57,57 L50,78 L43,57 L22,50 L43,43 Z';

  function latticeStar() {
    var out = [];
    for (var i = 0; i < 4; i += 1) {
      var a = (i * Math.PI) / 2 + Math.PI / 4;
      out.push(`M500,320 L${(500 + 220 * Math.cos(a)).toFixed(1)},${(320 + 220 * Math.sin(a)).toFixed(1)}`);
    }
    out.push(circle(500, 320, 210), circle(500, 320, 150), circle(500, 320, 86));
    return out;
  }

  // معرض: إطارات بأحجام مختلفة مثل جدار لوحات.
  function frames() {
    return [
      'M170,120 L470,120 L470,330 L170,330 Z',
      'M530,120 L830,120 L830,240 L530,240 Z',
      'M530,300 L830,300 L830,520 L530,520 Z',
      'M170,390 L470,390 L470,520 L170,520 Z',
    ];
  }

  /* ─────────────────────────── القوالب الستة ─────────────────────────── */

  var SPECS = {
    wedding: {
      key: 'wedding', label: 'عرس', occasion: 'عرس',
      bg: ['#3d0f18', '#7a2033', '#24080e'],
      ink: '#fdf4e8', dim: '#efd9c2', gold: '#e6c07c', accent: '#f3d9a4',
      panel: 'rgba(255,244,232,.10)', rule: 'rgba(230,192,124,.55)',
      motif: 'arch', top: [ARCH, ARCH_IN, KEYSTONE], wash: [ARCH, ARCH_IN],
      eyebrow: 'دعوة عرس',
      blurb: 'يتشرّفون بدعوتكم لحضور حفل زفافهم',
    },
    engagement: {
      key: 'engagement', label: 'خطوبة', occasion: 'خطوبة',
      bg: ['#fff6f1', '#f8dfe2', '#f2cfd6'],
      ink: '#4b2a2f', dim: '#7d5a60', gold: '#c08a52', accent: '#b05d6e',
      panel: 'rgba(255,255,255,.55)', rule: 'rgba(176,93,110,.45)',
      motif: 'rings', top: rings(), wash: [circle(500, 320, 300)],
      eyebrow: 'دعوة خطوبة',
      blurb: 'يتشرّفون بدعوتكم لحضور حفل خطوبتهم',
    },
    graduation: {
      key: 'graduation', label: 'تخرج', occasion: 'تخرج',
      bg: ['#0c2b22', '#164a3c', '#081d17'],
      ink: '#f6f2e4', dim: '#cfe3d7', gold: '#d9b45e', accent: '#8ecfae',
      panel: 'rgba(246,242,228,.09)', rule: 'rgba(217,180,94,.5)',
      motif: 'laurel', top: laurel(), wash: [],
      eyebrow: 'دعوة تخرج',
      blurb: 'يتشرّفون بدعوتكم لحضور حفل التخرج',
    },
    birthday: {
      key: 'birthday', label: 'عيد ميلاد', occasion: 'عيد ميلاد',
      bg: ['#fff6e6', '#ffd9b3', '#f9c3a0'],
      ink: '#3a2434', dim: '#6d4f63', gold: '#b9702a', accent: '#d9552f',
      panel: 'rgba(255,255,255,.5)', rule: 'rgba(217,85,47,.4)',
      motif: 'party', top: party(), wash: [],
      eyebrow: 'دعوة عيد ميلاد',
      blurb: 'يسعدنا حضوركم حفل عيد الميلاد',
    },
    conference: {
      key: 'conference', label: 'مؤتمر', occasion: 'مؤتمر',
      bg: ['#0a112c', '#182449', '#060a1c'],
      ink: '#eef2ff', dim: '#c3cdf0', gold: '#c9a44c', accent: '#8fa6ff',
      panel: 'rgba(238,242,255,.08)', rule: 'rgba(201,164,76,.5)',
      motif: 'lattice', top: latticeStar(), wash: [], tile: TILE,
      eyebrow: 'دعوة مؤتمر',
      blurb: 'يتشرّفون بدعوتكم لحضور',
    },
    expo: {
      key: 'expo', label: 'معرض', occasion: 'معرض',
      bg: ['#f7f3ea', '#eae2d2', '#ded4c0'],
      ink: '#231f1a', dim: '#5f574c', gold: '#b9832a', accent: '#c8862a',
      panel: 'rgba(255,255,255,.55)', rule: 'rgba(35,31,26,.28)',
      motif: 'frames', top: frames(), wash: frames(),
      eyebrow: 'دعوة معرض',
      blurb: 'يتشرّفون بدعوتكم لحضور افتتاح',
    },
  };

  var ORDER = ['wedding', 'engagement', 'graduation', 'birthday', 'conference', 'expo'];

  /* ─────────────────────────── لوحات الألوان ───────────────────────────
   * اللون اختيار العميل لا القاعة. ستّ لوحات مشتركة تُطبَّق على أي قالب،
   * كل واحدة تعيد تلوين الخلفية والإطار والزخرفة ولهجة الخطوط معاً.
   * الأرقام في التعليق = نسبة تباين WCAG للنص الأساسي/التفاصيل على وسط الخلفية.
   */
  var PALETTES = [
    { key: 'original', label: 'الأصلية' },
    { key: 'emerald', label: 'زمردي وذهبي',
      bg: ['#0b2b22', '#14503d', '#071f19'], ink: '#f7f3e6', dim: '#d6e5dc',
      gold: '#d9b45e', accent: '#9ad3b4', panel: 'rgba(247,243,230,.10)', rule: 'rgba(217,180,94,.55)' },
    { key: 'navy', label: 'كحلي وذهبي',
      bg: ['#0a112c', '#1b2a55', '#060a1c'], ink: '#f0f3ff', dim: '#c8d3f2',
      gold: '#cfab55', accent: '#9db2ff', panel: 'rgba(240,243,255,.09)', rule: 'rgba(207,171,85,.5)' },
    { key: 'rose', label: 'وردي ورمادي',
      bg: ['#fdf7f7', '#f0e2e5', '#e3d3d8'], ink: '#3b2b31', dim: '#6a5660',
      gold: '#8c5f4a', accent: '#a8536a', panel: 'rgba(255,255,255,.62)', rule: 'rgba(140,95,74,.35)' },
    { key: 'maroon', label: 'عنابي وذهبي',
      bg: ['#3d0f18', '#7a2033', '#24080e'], ink: '#fdf4e8', dim: '#efd9c2',
      gold: '#e6c07c', accent: '#f3d9a4', panel: 'rgba(255,244,232,.10)', rule: 'rgba(230,192,124,.55)' },
    { key: 'mint', label: 'أخضر فاتح',
      bg: ['#f4fbf6', '#e2f1e8', '#cfe6d7'], ink: '#1c3b2c', dim: '#426653',
      gold: '#2f6a4c', accent: '#2f7d5b', panel: 'rgba(255,255,255,.6)', rule: 'rgba(47,106,76,.3)' },
    { key: 'onyx', label: 'أسود وذهبي',
      bg: ['#121212', '#221d18', '#050505'], ink: '#f7f0e3', dim: '#d3c7b2',
      gold: '#d8b56a', accent: '#e9c98a', panel: 'rgba(247,240,227,.08)', rule: 'rgba(216,181,106,.5)' },
  ];

  var PAL_BY_KEY = {};
  PALETTES.forEach(function (p) { PAL_BY_KEY[p.key] = p; });

  function paletteList() {
    return PALETTES.map(function (p) { return { key: p.key, label: p.label }; });
  }

  /** يدمج اللوحة فوق ألوان القالب — الأصلي = ألوان القالب نفسها. */
  function resolve(spec, paletteKey) {
    var p = PAL_BY_KEY[paletteKey];
    if (!p || !p.bg) return spec;
    var out = {};
    for (var k in spec) if (Object.prototype.hasOwnProperty.call(spec, k)) out[k] = spec[k];
    out.bg = p.bg;
    out.ink = p.ink; out.dim = p.dim; out.gold = p.gold;
    out.accent = p.accent; out.panel = p.panel; out.rule = p.rule;
    out.palette = p.key;
    return out;
  }

  /* ─────────────────────────── آية سورة الروم ٢١ ───────────────────────────
   * نصّ مقدّس: يُخزَّن مرة واحدة هنا ولا يُركَّب ولا يُقصّ ولا يُعدَّل أبداً.
   */
  var VERSE_FULL = 'وَمِنْ آيَاتِهِ أَنْ خَلَقَ لَكُم مِّنْ أَنفُسِكُمْ أَزْوَاجًا لِّتَسْكُنُوا إِلَيْهَا وَجَعَلَ بَيْنَكُم مَّوَدَّةً وَرَحْمَةً ۚ إِنَّ فِي ذَٰلِكَ لَآيَاتٍ لِّقَوْمٍ يَتَفَكَّرُونَ';
  var VERSE_SHORT = 'وَجَعَلَ بَيْنَكُم مَّوَدَّةً وَرَحْمَةً';

  /** نص الآية بحسب اختيار المناسبة: none | full | short (الافتراضي حسب القالب). */
  function verseFor(view) {
    var mode = String(view.verse || 'auto');
    if (mode === 'none' || mode === 'off') return '';
    if (mode === 'short') return VERSE_SHORT;
    if (mode === 'full') return VERSE_FULL;
    var spec = templateFor(view.template, view.occasion);
    return (spec.key === 'wedding' || spec.key === 'engagement') ? VERSE_FULL : '';
  }

  /** شكل خانة الصورة لكل قالب: دائري | قوس | إطار. */
  var PHOTO_SHAPE = {
    wedding: 'arch', engagement: 'circle', graduation: 'circle',
    birthday: 'circle', conference: 'frame', expo: 'frame',
  };


  /** القالب المناسب لكل مناسبة — الاختيار اليدوي يسبق. */
  var BY_OCCASION = {
    'عرس': 'wedding', 'خطوبة': 'engagement', 'تخرج': 'graduation',
    'عيد ميلاد': 'birthday', 'مؤتمر': 'conference', 'معرض': 'expo',
  };

  function templateFor(choice, occasion) {
    if (choice && SPECS[choice]) return SPECS[choice];
    return SPECS[BY_OCCASION[String(occasion || '').trim()] || 'wedding'];
  }

  function esc(v) {
    return String(v === undefined || v === null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ─────────────────────────── نسخة HTML ───────────────────────────
   * html(view, opts) → سلسلة HTML كاملة العنصر .inv — عرضها يُحدَّد بـ--u.
   * content فاضي = دعوة بيضاء (بلا اسم ضيف).
   */

  function svgTop(spec, cls, widthU, extra) {
    var paths = spec.top.map(function (d) {
      return `<path d="${d}"/>`;
    }).join('');
    return `<svg class="inv-art ${cls}" viewBox="0 0 1000 620" width="${widthU}%" height="${Math.round(widthU * 0.62)}%" preserveAspectRatio="xMidYMin meet" aria-hidden="true">${paths}${extra || ''}</svg>`;
  }

  function svgWash(spec, tile) {
    var defs = '';
    var body = '';
    if (tile) {
      defs = `<defs><pattern id="inv-tile-${spec.key}" width="100" height="100" patternUnits="userSpaceOnUse"><path d="${TILE}"/><path d="${TILE2}"/></pattern></defs>`;
      body = `<rect width="1000" height="1600" fill="url(#inv-tile-${spec.key})"/>`;
    } else {
      body = spec.wash.map(function (d) { return `<path d="${d}"/>`; }).join('');
    }
    return `<svg class="inv-wash" viewBox="0 0 1000 1600" preserveAspectRatio="none" aria-hidden="true">${defs}${body}</svg>`;
  }

  function html(view, opts) {
    var o = opts || {};
    var spec = resolve(templateFor(view.template, view.occasion), view.palette);
    var guest = String(view.guest_name || '').trim();
    var verse = verseFor(view);
    var photo = String(view.photo_url || '').trim();
    var lines = [];
    if (view.when_text) lines.push(['inv-when', view.when_text]);
    if (view.time_text) lines.push(['inv-time', view.time_text]);
    if (view.place) lines.push(['inv-place', view.place]);
    var detail = lines.map(function (l) {
      return `<div class="${l[0]}">${esc(l[1])}</div>`;
    }).join('');

    var shape = PHOTO_SHAPE[spec.key] || 'circle';
    var photoBlock = photo
      ? `<div class="inv-photo inv-photo-${shape}"><img src="${esc(photo)}" alt=""></div>`
      : '';
    var verseBlock = view.verse_image
      ? `<div class="inv-verse-img"><img src="${esc(view.verse_image)}" alt="آية كريمة"></div>`
      : (verse
        ? `<div class="inv-verse" dir="rtl">${esc(verse)}</div>`
        : '');

    var inner =
      `<div class="inv-sheet">` +
      svgWash(spec, Boolean(spec.tile)) +
      `<div class="inv-inner">` +
      verseBlock +
      svgTop(spec, 'inv-top', photo ? 34 : 62, '') +
      (photoBlock || svgTop(spec, 'inv-ornament', 44, '')) +
      `<div class="inv-eyebrow">${esc(view.eyebrow || spec.eyebrow)}</div>` +
      `<div class="inv-rule"></div>` +
      `<div class="inv-title">${esc(view.occasion_name || spec.occasion)}</div>` +
      `<div class="inv-blurb">${esc(view.welcome || spec.blurb)}</div>` +
      (detail ? `<div class="inv-detail">${detail}</div>` : '') +
      (guest ? `<div class="inv-guest">أهلاً بك، <b>${esc(guest)}</b></div>` : '') +
      svgTop(spec, 'inv-bottom', 20, '') +
      `<div class="inv-brand">مناسباتك</div>` +
      `</div></div>`;

    return `<div class="inv inv-${spec.key}" style="--u:${o.unit || 3.9}px;--ink:${spec.ink};--dim:${spec.dim};--gold:${spec.gold};--accent:${spec.accent};--rule:${spec.rule};--panel:${spec.panel};--verse-bg:${spec.bg[1]};--bg0:${spec.bg[0]};--bg1:${spec.bg[1]};--bg2:${spec.bg[2]}">${inner}</div>`;
  }

  /** أنماط القالب المطلوبة لصفحة كاملة (تُحقن مرة واحدة في <style>). */
  var CSS = `
.inv{position:relative;isolation:isolate;overflow:hidden;color:var(--ink);
  background:linear-gradient(170deg,var(--bg0) 0%,var(--bg1) 52%,var(--bg2) 100%);
  font-family:Tajawal,system-ui,sans-serif;font-size:var(--u)}
.inv-sheet{position:relative;z-index:1;display:flex;flex-direction:column;min-height:100%}
.inv-wash{position:absolute;inset:0;width:100%;height:100%;z-index:0;opacity:.10;
  fill:none;stroke:var(--gold);stroke-width:1.1;pointer-events:none}
.inv-wash rect{stroke:none;fill:var(--gold);opacity:.5}
.inv-inner{position:relative;z-index:1;display:flex;flex-direction:column;align-items:center;text-align:center;
  padding:calc(var(--u)*7) calc(var(--u)*6.5) calc(var(--u)*7);gap:calc(var(--u)*1.4)}
.inv-art{fill:none;stroke:var(--gold);stroke-width:3.2;opacity:.92;stroke-linejoin:round}
.inv-top{margin-bottom:calc(var(--u)*1)}
.inv-bottom{opacity:.55;stroke-width:4.2}
.inv-eyebrow{font-family:Tajawal,sans-serif;font-weight:700;font-size:calc(var(--u)*2.9);letter-spacing:.16em;
  color:var(--accent);text-transform:none;margin-top:calc(var(--u)*.6)}
.inv-rule{width:calc(var(--u)*16);height:1px;background:var(--rule);margin:calc(var(--u)*1.2) 0}
.inv-title{font-family:Amiri,serif;font-weight:700;font-size:calc(var(--u)*9.2);line-height:1.16;
  margin:0;overflow-wrap:anywhere;max-width:calc(var(--u)*84)}
.inv-blurb{font-size:calc(var(--u)*3.5);line-height:1.75;color:var(--dim);max-width:calc(var(--u)*74);
  overflow-wrap:anywhere}
.inv-detail{display:flex;flex-direction:column;gap:calc(var(--u)*.5);margin-top:calc(var(--u)*1.6);
  padding:calc(var(--u)*3) calc(var(--u)*4);border-radius:calc(var(--u)*2.4);
  background:var(--panel);border:1px solid var(--rule);max-width:calc(var(--u)*84)}
.inv-when{font-family:Amiri,serif;font-weight:700;font-size:calc(var(--u)*5.1);line-height:1.4}
.inv-time{font-weight:700;font-size:calc(var(--u)*3.4);color:var(--accent)}
.inv-place{font-size:calc(var(--u)*3.3);line-height:1.6;color:var(--dim);overflow-wrap:anywhere}
.inv-guest{font-size:calc(var(--u)*3.5);color:var(--dim);margin-top:calc(var(--u)*1.2)}
.inv-guest b{font-family:Amiri,serif;font-size:calc(var(--u)*4.6);color:var(--ink);font-weight:700}
.inv-photo{position:relative;z-index:2;width:calc(var(--u)*29);height:calc(var(--u)*29);
  margin:0 0 calc(var(--u)*.5);background:var(--panel);box-shadow:0 0 0 calc(var(--u)*.35) var(--rule)}
.inv-photo img{width:100%;height:100%;object-fit:cover;display:block;border:0}
.inv-photo-circle{border-radius:50%;overflow:hidden}
.inv-photo-arch{border-radius:50% 50% calc(var(--u)*1) calc(var(--u)*1)/42% 42% calc(var(--u)*1) calc(var(--u)*1);overflow:hidden}
.inv-photo-frame{border-radius:calc(var(--u)*.6);overflow:hidden}
.inv-verse-img{position:relative;z-index:2;width:100%;max-width:calc(var(--u)*78);margin:calc(var(--u)*.8) auto calc(var(--u)*1.2);
  display:flex;align-items:center;justify-content:center;min-height:calc(var(--u)*11)}
.inv-verse-img img{display:block;max-width:100%;max-height:calc(var(--u)*17);width:auto;height:auto;object-fit:contain}
.inv-verse{position:relative;z-index:2;font-family:'Amiri Quran',Amiri,serif;font-size:calc(var(--u)*3.05);line-height:2.05;
  color:var(--ink);background:var(--verse-bg);border:1px solid var(--rule);border-radius:calc(var(--u)*.8);
  padding:calc(var(--u)*2) calc(var(--u)*2.2);max-width:calc(var(--u)*80);margin:calc(var(--u)*.5) 0;
  text-align:center;word-break:normal;overflow-wrap:normal;hyphens:none;
  min-height:calc(var(--u)*11);display:flex;align-items:center;justify-content:center}
.inv-brand{font-family:Amiri,serif;font-weight:700;font-size:calc(var(--u)*2.7);letter-spacing:.22em;
  color:var(--gold);opacity:.85;margin-top:calc(var(--u)*2)}
`;

  /* ─────────────────────────── نسخة الكانفس ───────────────────────────
   * ترسم نفس القالب على canvas بأي مقاس (كرت 1080×1920 أو PDF بدقة الطباعة).
   * القياسات من نفس جدول u = العرض ÷ 100.
   */

  function drawPaths(ctx, list, scale, dy, style) {
    ctx.save();
    ctx.translate(0, dy || 0);
    ctx.scale(scale, scale);
    ctx.strokeStyle = style.stroke;
    ctx.lineWidth = style.width / scale;
    ctx.fillStyle = style.stroke;
    ctx.globalAlpha = style.alpha;
    for (var i = 0; i < list.length; i += 1) {
      var p = new Path2D(list[i]);
      if (style.fill) ctx.fill(p); else ctx.stroke(p);
    }
    ctx.restore();
  }

  function tileCanvas(ctx, W, H, spec) {
    if (!spec.tile) return;
    var s = W / 100; // 10 بلاطات في العرض
    ctx.save();
    ctx.globalAlpha = 0.1;
    ctx.strokeStyle = spec.gold;
    ctx.lineWidth = W * 0.0022;
    for (var y = 0; y < H + 100; y += 100) {
      for (var x = 0; x < W + 100; x += 100) {
        ctx.save();
        ctx.translate(x - 50, y - 50);
        ctx.scale(s, s);
        ctx.stroke(new Path2D(TILE));
        ctx.stroke(new Path2D(TILE2));
        ctx.restore();
      }
    }
    ctx.restore();
  }

  function fitFont(ctx, text, maxW, startPx, minPx, family, weight) {
    var size = startPx;
    while (size > minPx) {
      ctx.font = (weight || '700') + ' ' + size + 'px ' + family;
      if (ctx.measureText(text).width <= maxW) break;
      size -= Math.max(1, Math.round(size * 0.04));
    }
    ctx.font = (weight || '700') + ' ' + size + 'px ' + family;
    return size;
  }

  function wrap(ctx, text, maxW, family, weight, size) {
    ctx.font = (weight || '400') + ' ' + size + 'px ' + family;
    var words = String(text || '').split(/\s+/).filter(Boolean);
    var lines = [];
    var line = '';
    for (var i = 0; i < words.length; i += 1) {
      var test = line ? line + ' ' + words[i] : words[i];
      if (ctx.measureText(test).width > maxW && line) { lines.push(line); line = words[i]; }
      else line = test;
    }
    if (line) lines.push(line);
    return lines;
  }

  /** يرسم الدعوة كاملة على الكانفس. view كما في html()، opts:{guest:true}. */
  function poster(canvas, view, opts) {
    var o = opts || {};
    var spec = resolve(templateFor(view.template, view.occasion), view.palette);
    var W = canvas.width;
    var H = canvas.height;
    var u = W / 100;
    var ctx = canvas.getContext('2d');

    ctx.clearRect(0, 0, W, H);
    var g = ctx.createLinearGradient(0, 0, W * 0.2, H);
    g.addColorStop(0, spec.bg[0]);
    g.addColorStop(0.52, spec.bg[1]);
    g.addColorStop(1, spec.bg[2]);
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // زخرفة الخلفية
    if (spec.tile) tileCanvas(ctx, W, H, spec);
    else if (spec.wash.length) drawPaths(ctx, spec.wash, W / 1000, H * 0.12, { stroke: spec.gold, width: W * 0.006, alpha: 0.12 });
    else drawPaths(ctx, spec.top, W / 1000, H * 0.06, { stroke: spec.gold, width: W * 0.005, alpha: 0.07 });

    // الزخرفة العلوية
    drawPaths(ctx, spec.top, W / 2200, H * 0.045, { stroke: spec.gold, width: W * 0.0045, alpha: 0.95 });

    // صورة الآية بخط الثلث (إن وُجدت) — أعلى الكرت، بلا تمديد
    var shot = (o.verseImg && o.verseImg.width) ? o.verseImg : null;
    var verseShift = 0;
    if (shot) {
      var maxVW = W * 0.78;
      var maxVH = H * 0.15;
      var sc = Math.min(maxVW / shot.width, maxVH / shot.height);
      var dw = shot.width * sc;
      var dh = shot.height * sc;
      ctx.drawImage(shot, W / 2 - dw / 2, H * 0.05, dw, dh);
      verseShift = dh + u * 2.2;
    }

    ctx.direction = 'rtl';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    var cx = W / 2;
    var maxW = W * 0.84;

    // خانة الصورة (اختيارية): تُقصّ داخل الكادر بلا تمديد
    var hasPhoto = Boolean(o.photo && o.photo.width);
    if (hasPhoto) {
      var ps = u * 27;
      var px = cx - ps / 2;
      var py = H * 0.085 + verseShift;
      var ph = ps * (spec.key === 'wedding' ? 1.16 : 1);
      var shape = PHOTO_SHAPE[spec.key] || 'circle';
      ctx.save();
      if (shape === 'arch') archPath(ctx, px, py, ps, ph, ps * 0.5);
      else if (shape === 'frame') roundRect(ctx, px, py, ps, ph, u * 2);
      else { ctx.beginPath(); ctx.arc(cx, py + ph / 2, ps / 2, 0, Math.PI * 2); }
      ctx.clip();
      coverDraw(ctx, o.photo, px, py, ps, ph);
      ctx.restore();
      ctx.strokeStyle = spec.gold;
      ctx.lineWidth = Math.max(2, W * 0.0035);
      ctx.beginPath();
      if (shape === 'arch') archPath(ctx, px, py, ps, ph, ps * 0.5);
      else if (shape === 'frame') roundRect(ctx, px, py, ps, ph, u * 2);
      else ctx.arc(cx, py + ph / 2, ps / 2, 0, Math.PI * 2);
      ctx.stroke();
    }

    var y = H * (hasPhoto ? 0.33 : 0.30) + verseShift;
    var eyebrowSize = u * 3.1;
    ctx.fillStyle = spec.accent;
    ctx.font = '700 ' + eyebrowSize + 'px Tajawal, sans-serif';
    ctx.fillText(String(view.eyebrow || spec.eyebrow), cx, y);
    y += u * 3.4;

    ctx.strokeStyle = spec.rule;
    ctx.lineWidth = Math.max(1, W * 0.0012);
    ctx.beginPath(); ctx.moveTo(cx - u * 8, y); ctx.lineTo(cx + u * 8, y); ctx.stroke();
    y += u * 6.2;

    // الآية (لو مفعّلة): كتلة بخلفية صلبة، بلا زخرفة تلامس الحروف
    var verse = shot ? '' : verseFor(view);
    if (verse) {
      var verseSize = u * 3.0;
      ctx.direction = 'rtl';
      ctx.font = '400 ' + verseSize + 'px Amiri, serif';
      var vlines = wrap(ctx, verse, W * 0.76, 'Amiri, serif', '400', verseSize);
      if (vlines.length > 4) {
        verseSize = u * 2.5;
        ctx.font = '400 ' + verseSize + 'px Amiri, serif';
        vlines = wrap(ctx, verse, W * 0.78, 'Amiri, serif', '400', verseSize);
      }
      var vh = vlines.length * verseSize * 2.0 + u * 3.4;
      var vw = W * 0.86;
      ctx.fillStyle = spec.bg[1];
      roundRect(ctx, cx - vw / 2, y - u * 2.2, vw, vh, u * 1.6);
      ctx.fill();
      ctx.strokeStyle = spec.rule;
      ctx.lineWidth = Math.max(1, W * 0.001);
      ctx.stroke();
      ctx.fillStyle = spec.ink;
      var vy = y + u * 1.5 + verseSize;
      for (var vi = 0; vi < vlines.length; vi += 1) {
        ctx.fillText(vlines[vi], cx, vy + vi * verseSize * 2.0);
      }
      y += vh + u * 1.8;
    }

    var titleSize = fitFont(ctx, String(view.occasion_name || spec.occasion), maxW, u * 9.4, u * 5, 'Amiri, serif', '700');
    var titleLines = wrap(ctx, String(view.occasion_name || spec.occasion), maxW, 'Amiri, serif', '700', titleSize);
    ctx.fillStyle = spec.ink;
    for (var i = 0; i < titleLines.length; i += 1) {
      ctx.fillText(titleLines[i], cx, y + i * titleSize * 1.18);
    }
    y += (titleLines.length - 1) * titleSize * 1.18 + u * 5.6;

    var blurb = String(view.welcome || spec.blurb);
    var blurbSize = u * 3.5;
    var blurbLines = wrap(ctx, blurb, W * 0.74, 'Tajawal, sans-serif', '400', blurbSize);
    ctx.fillStyle = spec.dim;
    for (var b = 0; b < Math.min(blurbLines.length, 3); b += 1) {
      ctx.fillText(blurbLines[b], cx, y + b * blurbSize * 1.7);
    }
    y += Math.min(blurbLines.length, 3) * blurbSize * 1.7 + u * 2.4;

    // لوحة التفاصيل
    var rows = [];
    if (view.when_text) rows.push(['when', view.when_text]);
    if (view.time_text) rows.push(['time', view.time_text]);
    if (view.place) {
      var placeLines = wrap(ctx, view.place, W * 0.70, 'Tajawal, sans-serif', '400', u * 3.2);
      placeLines.slice(0, 2).forEach(function (l) { rows.push(['place', l]); });
    }
    if (rows.length) {
      var padY = u * 3;
      var heights = rows.map(function (r) { return r[0] === 'when' ? u * 6.6 : u * 4.6; });
      var boxH = heights.reduce(function (a, b) { return a + b; }, 0) + padY * 2;
      var boxW = W * 0.84;
      ctx.fillStyle = spec.panel;
      roundRect(ctx, cx - boxW / 2, y, boxW, boxH, u * 2.4);
      ctx.fill();
      ctx.strokeStyle = spec.rule;
      ctx.lineWidth = Math.max(1, W * 0.0012);
      ctx.stroke();
      var ry = y + padY + u * 4.6;
      rows.forEach(function (r, idx) {
        if (r[0] === 'when') {
          ctx.fillStyle = spec.ink;
          fitFont(ctx, r[1], boxW - u * 8, u * 5.1, u * 3.2, 'Amiri, serif', '700');
          ctx.fillText(r[1], cx, ry);
        } else if (r[0] === 'time') {
          ctx.fillStyle = spec.accent;
          ctx.font = '700 ' + u * 3.4 + 'px Tajawal, sans-serif';
          ctx.fillText(r[1], cx, ry);
        } else {
          ctx.fillStyle = spec.dim;
          ctx.font = '400 ' + u * 3.2 + 'px Tajawal, sans-serif';
          ctx.fillText(r[1], cx, ry);
        }
        ry += heights[idx];
      });
      y += boxH + u * 2.6;
    }

    if (o.guest && view.guest_name) {
      ctx.fillStyle = spec.dim;
      ctx.font = '400 ' + u * 3.4 + 'px Tajawal, sans-serif';
      ctx.fillText('أهلاً بك،', cx, y + u * 3);
      ctx.fillStyle = spec.ink;
      fitFont(ctx, String(view.guest_name), maxW, u * 4.8, u * 2.6, 'Amiri, serif', '700');
      ctx.fillText(String(view.guest_name), cx, y + u * 8);
    }

    // الزخرفة السفلية والعلامة
    drawPaths(ctx, spec.top, W / 3600, H - H * 0.135, { stroke: spec.gold, width: W * 0.004, alpha: 0.5 });
    ctx.fillStyle = spec.gold;
    ctx.globalAlpha = 0.85;
    ctx.font = '700 ' + u * 2.7 + 'px Amiri, serif';
    ctx.fillText('مناسباتك', cx, H - u * 4.2);
    ctx.globalAlpha = 1;
    return canvas;
  }

  /** كادر بقوس علوي (للعرس) — القاعدة مستقيمة والقمة مقوّسة. */
  function archPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x, y + h);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + w / 2, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h);
    ctx.closePath();
  }

  /** يرسم الصورة «cover» داخل الكادر: تعبئة بلا تمديد ولا قصّ للوجوه. */
  function coverDraw(ctx, img, x, y, w, h) {
    var iw = img.naturalWidth || img.width;
    var ih = img.naturalHeight || img.height;
    if (!iw || !ih) return;
    var r = Math.max(w / iw, h / ih);
    var dw = iw * r;
    var dh = ih * r;
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  /* ─────────────────────── PDF من صورة PNG/JPEG ───────────────────────
   * كاتب PDF صغير بلا مكتبات: صفحة واحدة، الصورة تغطيها بالكامل (DCTDecode).
   * صيغة الصفحة بالنقاط: A5 = 420×595، A6 = 298×420.
   */

  function b64ToBytes(b64) {
    var bin = atob(b64);
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
    return out;
  }

  function pdfFromJpeg(b64, imgW, imgH, pageW, pageH) {
    var jpeg = b64ToBytes(b64);
    var chunks = [];
    var offsets = [];
    var length = 0;
    function push(v) {
      var b = typeof v === 'string' ? new TextEncoder().encode(v) : v;
      chunks.push(b);
      length += b.length;
    }
    function obj(n, body, stream) {
      offsets[n] = length;
      push(n + ' 0 obj\n' + body + '\n');
      if (stream) { push('stream\n'); push(stream); push('\nendstream\n'); }
      push('endobj\n');
    }

    push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
    obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
    obj(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + pageW + ' ' + pageH + '] ' +
      '/Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>');
    obj(4, '<< /Type /XObject /Subtype /Image /Width ' + imgW + ' /Height ' + imgH +
      ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ' + jpeg.length + ' >>', jpeg);
    var content = 'q ' + pageW + ' 0 0 ' + pageH + ' 0 0 cm /Im0 Do Q';
    obj(5, '<< /Length ' + content.length + ' >>', new TextEncoder().encode(content));

    var xref = length;
    var rows = ['xref\n0 6\n', '0000000000 65535 f \n'];
    for (var i = 1; i <= 5; i += 1) {
      rows.push(('0000000000' + offsets[i]).slice(-10) + ' 00000 n \n');
    }
    push(rows.join(''));
    push('trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
    return new Blob(chunks, { type: 'application/pdf' });
  }

  return {
    SPECS: SPECS, ORDER: ORDER, BY_OCCASION: BY_OCCASION,
    PALETTES: PALETTES, paletteList: paletteList, resolve: resolve,
    VERSE_FULL: VERSE_FULL, VERSE_SHORT: VERSE_SHORT, verseFor: verseFor,
    PHOTO_SHAPE: PHOTO_SHAPE,
    templateFor: templateFor, html: html, CSS: CSS, poster: poster,
    pdfFromJpeg: pdfFromJpeg, esc: esc,
    list: function () {
      return ORDER.map(function (k) {
        var s = SPECS[k];
        return { key: s.key, label: s.label, occasion: s.occasion, eyebrow: s.eyebrow, bg: s.bg, ink: s.ink, gold: s.gold };
      });
    },
  };
});
