/**
 * حرّاس الأدوار على مسارات «مناسباتك» الجديدة (البنود ٥–١٠).
 *
 * التشغيل: BASE=https://eyheen-ursak-backend.onrender.com node --test test/extras.test.js
 *
 * المنطق: كل مسار إما 401 (بلا جلسة) أو 403 (دور/مالك غلط)، ومسار العميل
 * يرجع بيانات صاحبه فقط. الاختبارات تنظّف نفسها: تحذف البنود والضيوف والإعلان،
 * وترفض حالة الخير التي أنشأتها حتى لا تبقى في طابور الإدارة.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const BASE = (process.env.BASE || 'http://localhost:3000').replace(/\/+$/, '');
const CUSTOMER = { phone: process.env.EXTRAS_CUSTOMER || '777000222', pin: process.env.EXTRAS_CUSTOMER_PIN || '1234' };
const OWNER = { phone: process.env.EXTRAS_OWNER || '777000111', pin: process.env.EXTRAS_OWNER_PIN || '1234' };
const ADMIN = { phone: process.env.EXTRAS_ADMIN || '777000000', pin: process.env.EXTRAS_ADMIN_PIN || '1234' };

async function call(path, { method = 'GET', token, body, raw = false } = {}) {
  const init = { method, headers: { Accept: raw ? 'text/html' : 'application/json' } };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  if (token) init.headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, init);
  const text = await res.text();
  let data = {};
  if (!raw) {
    try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text.slice(0, 160) }; }
  }
  return { status: res.status, data, text: raw ? text : undefined };
}

async function login(who) {
  const { status, data } = await call('/api/auth/login', { method: 'POST', body: who });
  assert.equal(status, 200, `دخول ${who.phone}: ${JSON.stringify(data)}`);
  return data.token;
}

/** صورة كرت صغيرة صالحة (PNG ١×١) لتجربة رفع كرت الحالة. */
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('حرّاس الأدوار ونطاق الملكية لمسارات مناسباتك ٥–١٠', async (t) => {
  const [customerToken, ownerToken, adminToken] = await Promise.all([login(CUSTOMER), login(OWNER), login(ADMIN)]);
  const tokens = { customer: customerToken, owner: ownerToken, admin: adminToken };

  /* ── ٥) دفتر مناسبتك ── */
  assert.equal((await call('/api/notebook')).status, 401, 'دفتر بلا جلسة لازم 401');

  const nb = await call('/api/notebook', { token: tokens.customer });
  assert.equal(nb.status, 200, JSON.stringify(nb.data));
  assert.ok(Array.isArray(nb.data.notebook.items), 'الدفتر يرجع بنوداً');
  assert.ok(nb.data.notebook.completion && typeof nb.data.notebook.completion.line === 'string', 'فيه سطر إنجاز');

  const item = await call('/api/notebook/items', {
    method: 'POST', token: tokens.customer,
    body: { category: 'الضيافة', label: `بند اختبار ${Date.now()}`, amount_est: 25000, amount_paid: 5000 },
  });
  assert.equal(item.status, 201, JSON.stringify(item.data));
  const itemId = item.data.item.id;

  const foreignPatch = await call(`/api/notebook/items/${itemId}`, {
    method: 'PATCH', token: tokens.owner, body: { amount_est: 1 },
  });
  assert.equal(foreignPatch.status, 403, 'مالك أجنبي يعدّل بند عميل لازم 403');

  assert.equal((await call(`/api/notebook/items/${itemId}`, { method: 'DELETE' })).status, 401);
  assert.equal((await call(`/api/notebook/items/${itemId}`, { method: 'DELETE', token: tokens.owner })).status, 403);

  const pay = await call(`/api/notebook/items/${itemId}/pay`, { method: 'POST', token: tokens.customer, body: { amount: 5000 } });
  assert.equal(pay.status, 200, JSON.stringify(pay.data));
  assert.equal(pay.data.notebook.totals.paid >= 5000, true, 'المصروف يزيد بالدفعة');

  assert.equal((await call(`/api/notebook/items/${itemId}`, { method: 'DELETE', token: tokens.customer })).status, 200, 'صاحب البند يحذفه');

  /* ── ٧) دعوة الضيوف ── */
  assert.equal((await call('/api/guests')).status, 401);
  assert.equal((await call('/api/guests', { token: tokens.customer })).status, 200);

  const stamp = Date.now().toString().slice(-6);
  const phone = `7770${stamp}`;
  const added = await call('/api/guests', {
    method: 'POST', token: tokens.customer, body: { text: `ضيف اختبار ${phone}\n` },
  });
  assert.equal(added.status, 201, JSON.stringify(added.data));
  assert.ok(added.data.guests.length >= 1);
  const guestId = added.data.guests[0].id;
  assert.match(String(added.data.guests[0].rsvp_url), /\/r\/g[0-9a-f]+$/, 'لكل ضيف رابط خاص');

  assert.equal((await call(`/api/guests/${guestId}`, { method: 'PATCH', token: tokens.owner, body: { name: 'x' } })).status, 403);
  assert.equal((await call(`/api/guests/${guestId}`, { method: 'DELETE' })).status, 401);
  assert.equal((await call(`/api/guests/${guestId}`, { method: 'DELETE', token: tokens.owner })).status, 403);

  // صفحة الضيف العامة: تعرض دعوته فقط، بلا رقم هاتف ولا قائمة ضيوف.
  const rsvp = await call(`/r/${added.data.guests[0].rsvp_url.split('/r/')[1]}`, { raw: true });
  assert.equal(rsvp.status, 200);
  assert.ok(rsvp.text.includes('تأكيد حضورك') || rsvp.text.includes('جايك'), 'صفحة RSVP فيها أزرار الرد');
  assert.equal(/tel:/.test(rsvp.text), false, 'ما فيها رابط هاتف');
  assert.equal((await call('/r/gdeadbeefdeadbeef', { raw: true })).status, 404, 'رمز غلط يرجع 404');

  assert.equal((await call(`/api/guests/${guestId}`, { method: 'DELETE', token: tokens.customer })).status, 200);

  /* ── ٨) بطاقة مناسبتي ── */
  assert.equal((await call('/api/card')).status, 401);
  const card = await call('/api/card', {
    method: 'POST', token: tokens.customer, body: { time_text: 'بعد العصر', message: 'مناسبة اختبار', show_place: true },
  });
  assert.equal(card.status, 200, JSON.stringify(card.data));
  const cardUrl = card.data.card.url;
  assert.match(String(cardUrl), /\/c\/[0-9a-f]+$/, 'البطاقة لها رابط عام');

  const cardPage = await call(`/c/${cardUrl.split('/c/')[1]}`, { raw: true });
  assert.equal(cardPage.status, 200);
  assert.ok(cardPage.text.includes('calendar.google.com'), 'فيها رابط تقويم');
  assert.ok(cardPage.text.includes('google.com/maps'), 'فيها رابط خريطة');
  assert.ok(cardPage.text.includes('og:title'), 'فيها og tags');
  assert.equal(/ميزانية|ريال|tel:/.test(cardPage.text), false, 'البطاقة بلا ميزانية أو سعر أو هاتف');
  assert.equal((await call('/c/cdoesnotexist', { raw: true })).status, 404);

  /* ── ٩) إعلان مناسبتك ── */
  assert.equal((await call('/api/announcements', { method: 'POST', body: {} })).status, 401);
  const eventDate = new Date(Date.now() + 9 * 86400000).toISOString().slice(0, 10);
  const ann = await call('/api/announcements', {
    method: 'POST', token: tokens.customer,
    body: { headline: `إعلان اختبار ${stamp}`, message: 'تجربة', occasion: 'عرس', event_date: eventDate, venue_text: 'صنعاء', image: TINY_PNG },
  });
  assert.equal(ann.status, 201, JSON.stringify(ann.data));
  const annId = ann.data.announcement.id;
  assert.ok(ann.data.announcement.has_image, 'كرت الحالة انتُخب وخُزّن');
  assert.equal((await call(`/api/announcements/${annId}/image`)).status, 200, 'صورة الكرت تُخدم عامة');

  const feed = await call('/api/announcements');
  assert.equal(feed.status, 200);
  assert.ok((feed.data.announcements || []).some((a) => a.id === annId), 'الإعلان يظهر في إعلانات هذا الأسبوع');

  const barak1 = await call(`/api/announcements/${annId}/barak`, { method: 'POST', token: tokens.owner });
  assert.equal(barak1.status, 200, JSON.stringify(barak1.data));
  assert.equal((await call(`/api/announcements/${annId}/barak`, { method: 'POST', token: tokens.owner })).status, 409, 'بارك مرة واحدة فقط');
  assert.equal((await call(`/api/announcements/${annId}/barak`, { method: 'POST' })).status, 401);

  const publicAnn = await call(`/e/${ann.data.announcement.slug}`, { raw: true });
  assert.equal(publicAnn.status, 200);
  assert.ok(publicAnn.text.includes('بارك'), 'الصفحة العامة تعرض البارك');

  assert.equal((await call(`/api/announcements/${annId}`, { method: 'PATCH', token: tokens.owner, body: { status: 'hidden' } })).status, 403);
  assert.equal((await call(`/api/announcements/${annId}`, { method: 'PATCH', token: tokens.customer, body: { status: 'hidden' } })).status, 200);
  assert.equal((await call(`/e/${ann.data.announcement.slug}`, { raw: true })).status, 404, 'المخفي ما ينفتح');
  assert.equal((await call(`/api/announcements/${annId}`, { method: 'DELETE', token: tokens.owner })).status, 403);
  assert.equal((await call(`/api/announcements/${annId}`, { method: 'DELETE', token: tokens.customer })).status, 200);

  /* ── ١٠) مناسبات الخير ── */
  assert.equal((await call('/api/charity/cases')).status, 200, 'الحالات العامة بلا تسجيل دخول');
  assert.equal((await call('/api/charity/cases', { method: 'POST', body: {} })).status, 401);

  const noConsent = await call('/api/charity/cases', {
    method: 'POST', token: tokens.customer,
    body: { title: 'حالة اختبار', story: 'تفاصيل كافية للاختبار فقط بدون بيانات حقيقية', target_amount: 200000 },
  });
  assert.equal(noConsent.status, 400, 'بلا موافقة زيارة ميدانية = 400');

  const charity = await call('/api/charity/cases', {
    method: 'POST', token: tokens.customer,
    body: {
      title: `حالة اختبار ${stamp}`, story: 'حالة أنشأها اختبار آلي للتحقق من الحرّاس فقط، تُرفض بعد الفحص.',
      target_amount: 200000, consent_visit: true, city: 'صنعاء', guests: 120,
    },
  });
  assert.equal(charity.status, 201, JSON.stringify(charity.data));
  const caseId = charity.data.case.id;

  // الطابور الإداري مقفل على غير الإدارة.
  assert.equal((await call('/api/admin/charity/cases')).status, 401);
  assert.equal((await call('/api/admin/charity/cases', { token: tokens.customer })).status, 403);
  assert.equal((await call('/api/admin/charity/cases', { token: tokens.owner })).status, 403);
  const queue = await call('/api/admin/charity/cases', { token: tokens.admin });
  assert.equal(queue.status, 200, JSON.stringify(queue.data));
  assert.ok((queue.data.cases || []).some((c) => c.id === caseId), 'الطلب الجديد في الطابور');

  assert.equal((await call(`/api/admin/charity/cases/${caseId}`, { method: 'PATCH', token: tokens.customer, body: { action: 'approve' } })).status, 403);
  assert.equal((await call(`/api/admin/charity/cases/${caseId}/donations`, { method: 'POST', token: tokens.owner, body: { amount: 1000 } })).status, 403);

  // الحالة المرسلة ما تنشر: ما فيه صفحة عامة ولا تفاصيل قبل الموافقة.
  const mine = await call('/api/charity/mine', { token: tokens.customer });
  assert.equal(mine.status, 200);
  assert.ok((mine.data.cases || []).some((c) => c.id === caseId), 'صاحبها يشوفها في طلباتي');
  assert.equal((await call(`/api/charity/cases/${charity.data.case.ref}`)).status, 404, 'حالة قيد التحقق ما تظهر للعامة');

  // تنظيف: الإدارة ترفض حالة الاختبار بسبب واضح (تخرج من الطابور ولا تُنشر).
  const rejected = await call(`/api/admin/charity/cases/${caseId}`, {
    method: 'PATCH', token: tokens.admin, body: { action: 'reject', notes: 'حالة اختبار آلي — تُرفض للتنظيف' },
  });
  assert.equal(rejected.status, 200, JSON.stringify(rejected.data));

  /* ── ٦) حاسبة مناسبتك (بلا تسجيل دخول) ── */
  const prices = await call('/api/calculator/prices');
  assert.equal(prices.status, 200);
  assert.ok(prices.data.prices.halls.count > 0, 'فيها أسعار صالات منشورة');
  assert.match(prices.data.caveat, /تبدأ من/, 'تنبيه «تبدأ من» موجود');

  const calc = await call('/api/calculator', { method: 'POST', body: { guests: 300, budget: 1500000, area: 'صنعاء', occasion: 'عرس' } });
  assert.equal(calc.status, 200, JSON.stringify(calc.data));
  assert.ok(calc.data.total.min > 0, 'التقدير فيه حد أدنى');
  assert.match(calc.data.caveat, /تبدأ من/);
  assert.equal((await call('/api/calculator', { method: 'POST', body: { guests: 5 } })).status, 400, 'عدد ضيوف غير منطقي = 400');
});
