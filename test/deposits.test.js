/**
 * اختبارات السلوك الحقيقي على الخادم:
 *   1) تقويم التوفر بنطاق تواريخ (from/to)
 *   2) رفض الحجز المزدوج على نفس اليوم
 *   3) حالة العربون: لا تأكيد قبل paid، ومسار الرجيع يلغي الحجز ويفك الموعد
 *
 * التشغيل: BASE=https://... node --test test/deposits.test.js
 * الحسابات الافتراضية هي حسابات العرض المزروعة، ويمكن تجاوزها بالبيئة.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const BASE = (process.env.BASE || 'http://localhost:3000').replace(/\/+$/, '');
const OWNER = { phone: process.env.OWNER_PHONE || '777000111', pin: process.env.OWNER_PIN || '1234' };
const CUSTOMER_A = { phone: process.env.CUSTOMER_A_PHONE || '777333001', pin: process.env.CUSTOMER_A_PIN || '4321' };
const CUSTOMER_B = { phone: process.env.CUSTOMER_B_PHONE || '777333002', pin: process.env.CUSTOMER_B_PIN || '1357' };

async function call(path, { method = 'GET', token, body } = {}) {
  const headers = { Accept: 'application/json' };
  const init = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, init);
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  return { status: res.status, data };
}

async function login(who) {
  const { status, data } = await call('/api/auth/login', { method: 'POST', body: who });
  assert.equal(status, 200, `فشل دخول ${who.phone}: ${JSON.stringify(data)}`);
  return { token: data.token, user: data.user };
}

test('التوفر والعربون والحجز المزدوج', async (t) => {
  const owner = await login(OWNER);
  const a = await login(CUSTOMER_A);
  const b = await login(CUSTOMER_B);

  const hallName = `صالة اختبار ${Date.now() % 100000}`;
  const created = await call('/api/halls', {
    method: 'POST',
    token: owner.token,
    body: {
      name: hallName,
      city: 'صنعاء',
      area: 'الحصبة',
      capacity: 180,
      price_from: 200000,
      deposit_amount: 50000,
      status: 'published',
      phone: '777000111',
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const hallId = created.data.hall.id;
  assert.equal(created.data.hall.deposit_amount, 50000);

  t.after(async () => {
    await call(`/api/admin/halls/${hallId}`, {
      method: 'PATCH',
      token: (await login({ phone: process.env.ADMIN_PHONE || '777000000', pin: process.env.ADMIN_PIN || '1234' })).token,
      body: { visible: false, status: 'draft' },
    });
  });

  const bookedDay = '2027-03-10';
  const firstFree = '2027-03-12';
  const secondFree = '2027-03-14';

  await t.test('نطاق التواريخ يرجع from/to والأيام الحرّة', async () => {
    const { status, data } = await call(`/api/halls/${hallId}/dates?from=2027-03-01&to=2027-03-31`);
    assert.equal(status, 200, JSON.stringify(data));
    assert.equal(data.from, '2027-03-01');
    assert.equal(data.to, '2027-03-31');
    assert.ok(Array.isArray(data.free), 'لازم يرجع قائمة الأيام الحرّة');
    assert.ok(data.free.includes(firstFree), 'اليوم الجديد لازم يكون حرّ');
  });

  await t.test('المالك يحظر يوماً فيختفي من الأيام الحرّة', async () => {
    const marked = await call(`/api/halls/${hallId}/dates`, {
      method: 'POST',
      token: owner.token,
      body: { dates: [bookedDay], state: 'booked' },
    });
    assert.equal(marked.status, 200, JSON.stringify(marked.data));

    const { data } = await call(`/api/halls/${hallId}/dates?from=2027-03-01&to=2027-03-31`);
    assert.ok(!data.free.includes(bookedDay), 'اليوم المحظور ما يكون في قائمة الحرّة');
    const row = data.dates.find((d) => d.date === bookedDay);
    assert.equal(row && row.state, 'booked');
  });

  await t.test('الحجز في يوم محظور يُرفض برسالة عربية', async () => {
    const { status, data } = await call('/api/bookings', {
      method: 'POST',
      token: a.token,
      body: { hall_id: hallId, date: bookedDay, guests: 150 },
    });
    assert.equal(status, 409, JSON.stringify(data));
    assert.match(data.error, /[\u0600-\u06FF]/, 'الرسالة لازم تكون عربية');
  });

  let bookingId;
  await t.test('الحجز في يوم حرّ ينشئ طلباً بعربون مستحق', async () => {
    const { status, data } = await call('/api/bookings', {
      method: 'POST',
      token: a.token,
      body: { hall_id: hallId, date: firstFree, guests: 150, note: 'اختبار' },
    });
    assert.equal(status, 201, JSON.stringify(data));
    bookingId = data.booking.id;
    assert.equal(data.booking.status, 'requested');
    assert.equal(data.booking.deposit_state, 'due');
    assert.equal(data.booking.deposit_amount, 50000);
  });

  await t.test('الحجز المزدوج على نفس اليوم يُرفض', async () => {
    const { status, data } = await call('/api/bookings', {
      method: 'POST',
      token: b.token,
      body: { hall_id: hallId, date: firstFree, guests: 100 },
    });
    assert.equal(status, 409, JSON.stringify(data));
  });

  await t.test('لا تأكيد قبل وصول العربون', async () => {
    const { status, data } = await call(`/api/bookings/${bookingId}`, {
      method: 'PATCH',
      token: owner.token,
      body: { status: 'confirmed' },
    });
    assert.equal(status, 409, JSON.stringify(data));
    assert.match(data.error, /عربون/);
  });

  await t.test('العميل يرسل إشعار العربون ثم المالك يسجّل الاستلام', async () => {
    const sent = await call(`/api/bookings/${bookingId}/deposit`, {
      method: 'POST',
      token: a.token,
      body: { action: 'sent', ref: 'JAIB-99881' },
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
    assert.equal(sent.data.booking.deposit_state, 'sent');
    assert.equal(sent.data.booking.deposit_ref, 'JAIB-99881');

    const paid = await call(`/api/bookings/${bookingId}/deposit`, {
      method: 'POST',
      token: owner.token,
      body: { action: 'paid' },
    });
    assert.equal(paid.status, 200, JSON.stringify(paid.data));
    assert.equal(paid.data.booking.deposit_state, 'paid');

    const confirmed = await call(`/api/bookings/${bookingId}`, {
      method: 'PATCH',
      token: owner.token,
      body: { status: 'confirmed' },
    });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.data));
    assert.equal(confirmed.data.booking.status, 'confirmed');
  });

  await t.test('مسار الرجيع: يلغي الحجز ويفك الموعد', async () => {
    const created2 = await call('/api/bookings', {
      method: 'POST',
      token: b.token,
      body: { hall_id: hallId, date: secondFree, guests: 120 },
    });
    assert.equal(created2.status, 201, JSON.stringify(created2.data));
    const id2 = created2.data.booking.id;

    const sent = await call(`/api/bookings/${id2}/deposit`, {
      method: 'POST',
      token: b.token,
      body: { action: 'sent' },
    });
    assert.equal(sent.status, 200, JSON.stringify(sent.data));

    const refunded = await call(`/api/bookings/${id2}/deposit`, {
      method: 'POST',
      token: owner.token,
      body: { action: 'refunded' },
    });
    assert.equal(refunded.status, 200, JSON.stringify(refunded.data));
    assert.equal(refunded.data.booking.deposit_state, 'refunded');
    assert.equal(refunded.data.booking.status, 'cancelled');

    const { data } = await call(`/api/halls/${hallId}/dates?from=2027-03-01&to=2027-03-31`);
    assert.ok(data.free.includes(secondFree), 'بعد الرجيع اليوم يرجع حرّاً');

    const reopen = await call(`/api/bookings/${id2}`, {
      method: 'PATCH',
      token: owner.token,
      body: { status: 'confirmed' },
    });
    assert.equal(reopen.status, 409, 'الحجز الملغى ما يتأكد');
  });

  await t.test('انتقالات العربون غير المسموحة تُرفض', async () => {
    const late = await call(`/api/bookings/${bookingId}/deposit`, {
      method: 'POST',
      token: a.token,
      body: { action: 'sent' },
    });
    assert.equal(late.status, 409, 'العربون المستلم ما يرجع «مُرسل»: ' + JSON.stringify(late.data));

    const stranger = await call(`/api/bookings/${bookingId}/deposit`, {
      method: 'POST',
      token: b.token,
      body: { action: 'sent' },
    });
    assert.equal(stranger.status, 403, 'غير صاحب الحجز ما يرسل إشعار العربون');

    const again = await call(`/api/bookings/${bookingId}/deposit`, {
      method: 'POST',
      token: a.token,
      body: { action: 'sent' },
    });
    assert.equal(again.status, 409, JSON.stringify(again.data));

    const twice = await call(`/api/bookings/${bookingId}/deposit`, {
      method: 'POST',
      token: owner.token,
      body: { action: 'paid' },
    });
    assert.equal(twice.status, 409, 'العربون ما ينستلم مرتين: ' + JSON.stringify(twice.data));

    const ownerSend = await call(`/api/bookings/${bookingId}/deposit`, {
      method: 'POST',
      token: owner.token,
      body: { action: 'sent' },
    });
    assert.equal(ownerSend.status, 403, 'إشعار التحويل يرسله العميل فقط');
  });
});
