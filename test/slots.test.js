/**
 * اختبارات الفترتين (صباحي/مسائي) وآلة حالات العربون على الخادم الحقيقي.
 *
 * التشغيل: BASE=https://eyheen-ursak-backend.onrender.com node --test test/slots.test.js
 *
 * يغطي:
 *   1) حجز صباحي لا يمنع المسائي، وحجز اليوم الكامل يحجب الفترتين ويُرفض إذا انشغلت إحداهما.
 *   2) تقويم الصالة يرجع حالتين لكل يوم (صباح/مساء).
 *   3) المالك يحجب فترة واحدة أو اليوم كله، والحجب يمنع الحجز.
 *   4) آلة العربون: لا تأكيد قبل paid، sent من العميل، paid/refunded من المالك، والرجيع يفك الموعد.
 *   5) نفس النموذج لمقدمي الخدمات (رسوم حجز).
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

/** تاريخ مستقبلي بعيد وفريد لكل تشغيل حتى لا تتصادم الاختبارات. */
function futureDate(offsetDays) {
  const d = new Date('2029-01-01T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + offsetDays + (Date.now() % 500));
  return d.toISOString().slice(0, 10);
}

async function makeHall(owner, { name, deposit = 40000 } = {}) {
  const created = await call('/api/halls', {
    method: 'POST',
    token: owner.token,
    body: {
      name: name || `صالة فترات ${Date.now() % 100000}`,
      city: 'صنعاء',
      area: 'الحصبة',
      capacity: 200,
      price_from: 250000,
      deposit_amount: deposit,
      status: 'published',
      phone: '777000111',
    },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  return created.data.hall;
}

async function dayStates(hallId, date) {
  const { status, data } = await call(`/api/halls/${hallId}/dates?from=${date}&to=${date}`);
  assert.equal(status, 200, JSON.stringify(data));
  return data.days[0];
}

test('فترتان في اليوم: الصباحي لا يمنع المسائي، واليوم الكامل يحجب الفترتين', async (t) => {
  const owner = await login(OWNER);
  const a = await login(CUSTOMER_A);
  const b = await login(CUSTOMER_B);
  const hall = await makeHall(owner, { name: `صالة اختبار الفترات ${Date.now() % 100000}` });
  const hallId = hall.id;
  const d1 = futureDate(0);
  const d2 = futureDate(10);

  const morning = await call('/api/bookings', {
    method: 'POST', token: a.token,
    body: { hall_id: hallId, date: d1, slot: 'morning', guests: 120, price: 250000 },
  });
  assert.equal(morning.status, 201, JSON.stringify(morning.data));
  assert.equal(morning.data.booking.slot, 'morning');
  assert.equal(morning.data.booking.slot_label, 'صباحي');

  // الصباحي محجوز، والمسائي حر.
  let day = await dayStates(hallId, d1);
  assert.equal(day.morning, 'hold');
  assert.equal(day.evening, 'available');
  assert.equal(day.state, 'partial');
  assert.deepEqual(day.free_slots, ['evening']);

  // حجز صباحي ثاني مرفوض.
  const secondMorning = await call('/api/bookings', {
    method: 'POST', token: b.token,
    body: { hall_id: hallId, date: d1, slot: 'morning', guests: 80 },
  });
  assert.equal(secondMorning.status, 409, JSON.stringify(secondMorning.data));
  assert.match(secondMorning.data.error, /محجوز|طلب/);

  // طلب يوم كامل مرفوض لأن الصباح مشغول — برسالة عربية واضحة.
  const fullWhenHalf = await call('/api/bookings', {
    method: 'POST', token: b.token,
    body: { hall_id: hallId, date: d1, slot: 'full', guests: 80 },
  });
  assert.equal(fullWhenHalf.status, 409, JSON.stringify(fullWhenHalf.data));
  assert.match(fullWhenHalf.data.error, /يوم كامل|الفترة/);

  // المسائي حر فعلاً.
  const evening = await call('/api/bookings', {
    method: 'POST', token: b.token,
    body: { hall_id: hallId, date: d1, slot: 'evening', guests: 80 },
  });
  assert.equal(evening.status, 201, JSON.stringify(evening.data));

  day = await dayStates(hallId, d1);
  assert.equal(day.morning, 'hold');
  assert.equal(day.evening, 'hold');
  assert.deepEqual(day.free_slots, []);

  // يوم جديد: اليوم الكامل يمنع الفترتين.
  const full = await call('/api/bookings', {
    method: 'POST', token: a.token,
    body: { hall_id: hallId, date: d2, slot: 'full', guests: 300 },
  });
  assert.equal(full.status, 201, JSON.stringify(full.data));
  assert.equal(full.data.booking.slot, 'full');

  for (const slot of ['morning', 'evening']) {
    const blocked = await call('/api/bookings', {
      method: 'POST', token: b.token,
      body: { hall_id: hallId, date: d2, slot, guests: 50 },
    });
    assert.equal(blocked.status, 409, `${slot}: ${JSON.stringify(blocked.data)}`);
  }

  day = await dayStates(hallId, d2);
  assert.equal(day.morning, 'hold');
  assert.equal(day.evening, 'hold');
  assert.equal(day.state, 'booked');

  // لم يبقَ إلا إخفاء الصالة التجريبية.
  await call(`/api/halls/${hallId}`, { method: 'PATCH', token: owner.token, body: { status: 'draft' } });
});

test('المالك يحجب فترة واحدة أو اليوم كله، والحجب يمنع الحجز', async (t) => {
  const owner = await login(OWNER);
  const a = await login(CUSTOMER_A);
  const hall = await makeHall(owner, { name: `صالة حجب الفترات ${Date.now() % 100000}` });
  const hallId = hall.id;
  const d1 = futureDate(100);
  const d2 = futureDate(110);

  const markMorning = await call(`/api/halls/${hallId}/dates`, {
    method: 'POST', token: owner.token,
    body: { dates: [d1], slot: 'morning', state: 'booked' },
  });
  assert.equal(markMorning.status, 200, JSON.stringify(markMorning.data));
  assert.equal(markMorning.data.slot, 'morning');

  const morningBooking = await call('/api/bookings', {
    method: 'POST', token: a.token, body: { hall_id: hallId, date: d1, slot: 'morning', guests: 100 },
  });
  assert.equal(morningBooking.status, 409, JSON.stringify(morningBooking.data));

  const eveningBooking = await call('/api/bookings', {
    method: 'POST', token: a.token, body: { hall_id: hallId, date: d1, slot: 'evening', guests: 100 },
  });
  assert.equal(eveningBooking.status, 201, JSON.stringify(eveningBooking.data));

  // حجب اليوم كله على يوم آخر يمنع الفترتين.
  const markFull = await call(`/api/halls/${hallId}/dates`, {
    method: 'POST', token: owner.token,
    body: { dates: [d2], slot: 'full', state: 'hold' },
  });
  assert.equal(markFull.status, 200, JSON.stringify(markFull.data));

  const d2day = await dayStates(hallId, d2);
  assert.equal(d2day.morning, 'hold');
  assert.equal(d2day.evening, 'hold');

  // حجز قائم يمنع المالك من تغيير حالته يدوياً.
  const conflict = await call(`/api/halls/${hallId}/dates`, {
    method: 'POST', token: owner.token,
    body: { dates: [d1], slot: 'evening', state: 'booked' },
  });
  assert.equal(conflict.status, 409, JSON.stringify(conflict.data));

  await call(`/api/halls/${hallId}`, { method: 'PATCH', token: owner.token, body: { status: 'draft' } });
});

test('آلة حالات العربون: لا تأكيد قبل الاستلام، والرجيع يفك الموعد', async (t) => {
  const owner = await login(OWNER);
  const a = await login(CUSTOMER_A);
  const hall = await makeHall(owner, { name: `صالة اختبار العربون ${Date.now() % 100000}`, deposit: 40000 });
  const hallId = hall.id;
  const date = futureDate(200);

  const booked = await call('/api/bookings', {
    method: 'POST', token: a.token, body: { hall_id: hallId, date, slot: 'morning', guests: 150 },
  });
  assert.equal(booked.status, 201, JSON.stringify(booked.data));
  const id = booked.data.booking.id;
  assert.equal(booked.data.booking.deposit_state, 'due');
  assert.equal(booked.data.booking.deposit_amount, 40000);

  // التأكيد ممنوع قبل استلام العربون.
  const earlyConfirm = await call(`/api/bookings/${id}`, { method: 'PATCH', token: owner.token, body: { status: 'confirmed' } });
  assert.equal(earlyConfirm.status, 409, JSON.stringify(earlyConfirm.data));
  assert.match(earlyConfirm.data.error, /العربون/);

  // العميل لا يسجّل paid، والمالك لا يرسل sent.
  const customerPaid = await call(`/api/bookings/${id}/deposit`, { method: 'POST', token: a.token, body: { action: 'paid' } });
  assert.equal(customerPaid.status, 403, JSON.stringify(customerPaid.data));
  const ownerSent = await call(`/api/bookings/${id}/deposit`, { method: 'POST', token: owner.token, body: { action: 'sent' } });
  assert.equal(ownerSent.status, 403, JSON.stringify(ownerSent.data));

  // الرجيع من due غير مسموح.
  const refundFromDue = await call(`/api/bookings/${id}/deposit`, { method: 'POST', token: owner.token, body: { action: 'refunded' } });
  assert.equal(refundFromDue.status, 409, JSON.stringify(refundFromDue.data));

  // العميل يرسل إشعار التحويل بمرجع.
  const sent = await call(`/api/bookings/${id}/deposit`, { method: 'POST', token: a.token, body: { action: 'sent', ref: 'JAIB-9911' } });
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  assert.equal(sent.data.booking.deposit_state, 'sent');
  assert.equal(sent.data.booking.deposit_ref, 'JAIB-9911');

  // لا paid قبل … ما فيه قيد — المالك يسجّل الاستلام.
  const paid = await call(`/api/bookings/${id}/deposit`, { method: 'POST', token: owner.token, body: { action: 'paid' } });
  assert.equal(paid.status, 200, JSON.stringify(paid.data));
  assert.equal(paid.data.booking.deposit_state, 'paid');

  // paid مرة ثانية مرفوض.
  const paidAgain = await call(`/api/bookings/${id}/deposit`, { method: 'POST', token: owner.token, body: { action: 'paid' } });
  assert.equal(paidAgain.status, 409, JSON.stringify(paidAgain.data));

  // التأكيد بعد الاستلام مسموح.
  const confirmed = await call(`/api/bookings/${id}`, { method: 'PATCH', token: owner.token, body: { status: 'confirmed' } });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.data));
  assert.equal(confirmed.data.booking.status, 'confirmed');

  const afterConfirm = await dayStates(hallId, date);
  assert.equal(afterConfirm.morning, 'booked');
  assert.equal(afterConfirm.evening, 'available');

  // الرجيع بعد paid يلغي الحجز ويفك فترة الصباح فقط.
  const refunded = await call(`/api/bookings/${id}/deposit`, { method: 'POST', token: owner.token, body: { action: 'refunded' } });
  assert.equal(refunded.status, 200, JSON.stringify(refunded.data));
  assert.equal(refunded.data.booking.deposit_state, 'refunded');
  assert.equal(refunded.data.booking.status, 'cancelled');

  const afterRefund = await dayStates(hallId, date);
  assert.equal(afterRefund.morning, 'available');
  assert.equal(afterRefund.evening, 'available');

  await call(`/api/halls/${hallId}`, { method: 'PATCH', token: owner.token, body: { status: 'draft' } });
});

test('مقدم الخدمة: رسوم حجز بنفس آلة الحالات', async (t) => {
  const owner = await login(OWNER);
  const a = await login(CUSTOMER_A);

  const list = await call('/api/services?mine=1', { token: owner.token });
  if (list.status !== 200 || !list.data.services.length) {
    t.skip('ما فيه خدمة مربوطة بحساب المالك');
    return;
  }
  const service = list.data.services.find((s) => Number(s.deposit_amount) > 0) || list.data.services[0];
  assert.ok(service.id);
  assert.ok(Number(service.deposit_amount) > 0, 'رسوم الحجز لازم تكون أكبر من صفر');

  const date = futureDate(300);
  const created = await call('/api/service-requests', {
    method: 'POST', token: a.token,
    body: { service_id: service.id, date, slot: 'morning', guests: 120, note: 'اختبار' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const id = created.data.request.id;
  assert.equal(created.data.request.deposit_state, 'due');
  assert.equal(created.data.request.slot, 'morning');

  const dup = await call('/api/service-requests', {
    method: 'POST', token: a.token,
    body: { service_id: service.id, date, slot: 'morning' },
  });
  assert.equal(dup.status, 409, JSON.stringify(dup.data));

  const otherSlot = await call('/api/service-requests', {
    method: 'POST', token: a.token,
    body: { service_id: service.id, date: date, slot: 'evening' },
  });
  assert.equal(otherSlot.status, 201, JSON.stringify(otherSlot.data));

  const early = await call(`/api/service-requests/${id}`, { method: 'PATCH', token: owner.token, body: { status: 'confirmed' } });
  assert.equal(early.status, 409, JSON.stringify(early.data));

  const sent = await call(`/api/service-requests/${id}/deposit`, { method: 'POST', token: a.token, body: { action: 'sent', ref: 'ONE-3321' } });
  assert.equal(sent.status, 200, JSON.stringify(sent.data));
  const paid = await call(`/api/service-requests/${id}/deposit`, { method: 'POST', token: owner.token, body: { action: 'paid' } });
  assert.equal(paid.status, 200, JSON.stringify(paid.data));
  const confirmed = await call(`/api/service-requests/${id}`, { method: 'PATCH', token: owner.token, body: { status: 'confirmed' } });
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.data));
  assert.equal(confirmed.data.request.status, 'confirmed');

  // تنظيف: إلغاء الطلبين (العميل يقدر يلغي).
  await call(`/api/service-requests/${id}`, { method: 'PATCH', token: a.token, body: { status: 'cancelled' } });
  await call(`/api/service-requests/${otherSlot.data.request.id}`, { method: 'PATCH', token: a.token, body: { status: 'cancelled' } });
});
