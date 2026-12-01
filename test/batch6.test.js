/**
 * الدفعة السادسة: فترتان في اليوم، حجز اليوم الكامل، والعربون حسب الصالة.
 * BASE=https://... node --test test/batch6.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const BASE = (process.env.BASE || 'http://localhost:3000').replace(/\/+$/, '');
const OWNER = { phone: '777000111', pin: '1234' };
const ADMIN = { phone: '777000000', pin: '1234' };
const CUST = { phone: '777333001', pin: '4321' };
const CUST2 = { phone: '777333002', pin: '1357' };

async function call(path, { method = 'GET', token, body } = {}) {
  const headers = { Accept: 'application/json' };
  const init = { method, headers };
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, init);
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text }; }
  return { status: res.status, data };
}

async function login(who) {
  const r = await call('/api/auth/login', { method: 'POST', body: who });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return r.data.token;
}

function day(n) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

test('فترتان في اليوم والعربون حسب الصالة', async (t) => {
  const owner = await login(OWNER);
  const admin = await login(ADMIN);
  const c1 = await login(CUST);
  const c2 = await login(CUST2);

  const created = await call('/api/halls', {
    method: 'POST', token: owner,
    body: { name: `صالة فترات ${Date.now() % 10000}`, city: 'صنعاء', area: 'الحصبة', capacity: 200, price_from: 180000, deposit_amount: 45000, status: 'published' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const hallId = created.data.hall.id;
  t.after(async () => {
    await call(`/api/admin/halls/${hallId}`, { method: 'DELETE', token: admin });
  });

  const d = day(200);
  let morningId = null;

  await t.test('حجز الفترة الصباحية ثم المسائية في نفس اليوم', async () => {
    const m = await call('/api/bookings', { method: 'POST', token: c1, body: { hall_id: hallId, date: d, slot: 'morning', guests: 120 } });
    assert.equal(m.status, 201, JSON.stringify(m.data));
    assert.equal(m.data.booking.slot, 'morning');
    assert.equal(m.data.booking.deposit_amount, 45000, 'العربون اللي حدده صاحب الصالة');
    morningId = m.data.booking.id;

    const e = await call('/api/bookings', { method: 'POST', token: c2, body: { hall_id: hallId, date: d, slot: 'evening', guests: 90 } });
    assert.equal(e.status, 201, JSON.stringify(e.data));
    assert.equal(e.data.booking.slot, 'evening');
  });

  await t.test('طلب اليوم الكامل ينرفض برسالة عربية واضحة', async () => {
    const full = await call('/api/bookings', { method: 'POST', token: c1, body: { hall_id: hallId, date: d, slot: 'full', guests: 150 } });
    assert.equal(full.status, 409);
    assert.match(full.data.error, /يوم كامل|الفترة/, JSON.stringify(full.data));
  });

  await t.test('التقويم يعرض حالتين لكل يوم', async () => {
    const dates = await call(`/api/halls/${hallId}/dates?from=${d}&to=${d}`);
    assert.equal(dates.status, 200);
    const slots = dates.data.dates.map((x) => x.slot).sort();
    assert.deepEqual(slots, ['evening', 'morning']);
    const m = dates.data.dates.find((x) => x.slot === 'morning');
    const e = dates.data.dates.find((x) => x.slot === 'evening');
    assert.equal(m.state, 'hold');
    assert.equal(e.state, 'hold');
    assert.equal(dates.data.free_count, 0, 'ما فيه يوم كامل فاضي');
    const dayRow = dates.data.days.find((x) => x.date === d);
    assert.equal(dayRow.state, 'hold');
  });

  await t.test('التأكيد يقفل الفترة ويبقي الثانية على حالها', async () => {
    // النظام يمنع التأكيد قبل تسجيل استلام العربون.
    const depr = await call(`/api/bookings/${morningId}/deposit`, { method: 'POST', token: owner, body: { action: 'paid' } });
    assert.equal(depr.status, 200, JSON.stringify(depr.data));
    const ok = await call(`/api/bookings/${morningId}`, { method: 'PATCH', token: owner, body: { status: 'confirmed' } });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    const dates = await call(`/api/halls/${hallId}/dates?from=${d}&to=${d}`);
    assert.equal(dates.data.dates.find((x) => x.slot === 'morning').state, 'booked');
    assert.equal(dates.data.dates.find((x) => x.slot === 'evening').state, 'hold');

    const noM = await call('/api/bookings', { method: 'POST', token: c1, body: { hall_id: hallId, date: d, slot: 'morning', guests: 50 } });
    assert.equal(noM.status, 409, 'الصباح مقفول');
    assert.match(noM.data.error, /الفترة/);
  });

  await t.test('المالك يقفل فترة واحدة والثانية تبقى مفتوحة', async () => {
    const d2 = day(201);
    let r = await call(`/api/halls/${hallId}/dates`, { method: 'POST', token: owner, body: { date: d2, slot: 'evening', state: 'booked' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    let dates = await call(`/api/halls/${hallId}/dates?from=${d2}&to=${d2}`);
    assert.equal(dates.data.dates.find((x) => x.slot === 'evening').state, 'booked');
    assert.equal(dates.data.dates.find((x) => x.slot === 'morning').state, 'available');
    assert.equal(dates.data.free_count, 0);

    // الصباح يبقى قابل للحجز
    const m = await call('/api/bookings', { method: 'POST', token: c1, body: { hall_id: hallId, date: d2, slot: 'morning', guests: 100 } });
    assert.equal(m.status, 201, JSON.stringify(m.data));

    // فتح المساء مرة ثانية
    r = await call(`/api/halls/${hallId}/dates`, { method: 'POST', token: owner, body: { date: d2, slot: 'evening', state: 'available' } });
    assert.equal(r.status, 200);
    dates = await call(`/api/halls/${hallId}/dates?from=${d2}&to=${d2}`);
    assert.equal(dates.data.dates.find((x) => x.slot === 'evening').state, 'available');
  });

  await t.test('ما نفتح فترة فيها حجز مؤكد', async () => {
    const r = await call(`/api/halls/${hallId}/dates`, { method: 'POST', token: owner, body: { date: d, slot: 'morning', state: 'available' } });
    assert.equal(r.status, 200);
    assert.equal(r.data.skipped, 1, 'الفترة المؤكدة انترفضت');
    const dates = await call(`/api/halls/${hallId}/dates?from=${d}&to=${d}`);
    assert.equal(dates.data.dates.find((x) => x.slot === 'morning').state, 'booked');
  });

  await t.test('السعر والعربون ظاهرين للزوار', async () => {
    const pub = await call(`/api/halls/${hallId}`);
    assert.equal(pub.status, 200);
    assert.equal(pub.data.hall.price_from, 180000);
    assert.equal(pub.data.hall.deposit_amount, 45000);
  });
});
