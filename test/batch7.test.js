/**
 * الدفعة السابعة: نفس قواعد الفترات لمقدم الخدمة، والعربون اللي يحدده، والطلب المشترك مع صالة.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const BASE = (process.env.BASE || 'http://localhost:3000').replace(/\/+$/, '');
const OWNER = { phone: '777000111', pin: '1234' };
const ADMIN = { phone: '777000000', pin: '1234' };
const PROVIDER = { phone: '777444111', pin: '1234' };
const C1 = { phone: '777333001', pin: '4321' };
const C2 = { phone: '777333002', pin: '1357' };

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
const day = (n) => { const d = new Date(); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

test('فترات المزود والعربون والطلب المشترك', async (t) => {
  const owner = await login(OWNER);
  const admin = await login(ADMIN);
  const prov = await login(PROVIDER);
  const c1 = await login(C1);
  const c2 = await login(C2);

  const me = await call('/api/provider/me', { token: prov });
  const sid = me.data.provider.id;

  await t.test('المزوّد يحدد العربون وأسعاره علنية', async () => {
    const upd = await call('/api/provider/me', { method: 'PATCH', token: prov, body: { deposit_amount: 25000 } });
    assert.equal(upd.status, 200, JSON.stringify(upd.data));
    const pub = await call(`/api/providers/${sid}`);
    assert.equal(pub.status, 200);
    const provider = pub.data.provider || pub.data.service;
    assert.equal(provider.deposit_amount, 25000);
    assert.ok((provider.prices || []).length >= 1, 'الأسعار تظهر للزوار');
  });

  const d = day(210);
  await t.test('فترتان للمزود: صباح ومساء في نفس اليوم', async () => {
    const m = await call(`/api/providers/${sid}/requests`, { method: 'POST', token: c1, body: { date: d, slot: 'morning', guests: 80 } });
    assert.equal(m.status, 201, JSON.stringify(m.data));
    assert.equal(m.data.request.slot, 'morning');
    assert.equal(m.data.request.deposit_amount, 25000, 'عربون المزود');

    const e = await call(`/api/providers/${sid}/requests`, { method: 'POST', token: c2, body: { date: d, slot: 'evening', guests: 60 } });
    assert.equal(e.status, 201, JSON.stringify(e.data));

    const full = await call(`/api/providers/${sid}/requests`, { method: 'POST', token: c1, body: { date: d, slot: 'full' } });
    assert.equal(full.status, 409);
    assert.match(full.data.error, /يوم كامل|الفترة/);

    const again = await call(`/api/providers/${sid}/requests`, { method: 'POST', token: c2, body: { date: d, slot: 'morning' } });
    assert.equal(again.status, 409);
    assert.match(again.data.error, /الفترة/);
  });

  await t.test('تقويم المزود يعرض حالتين ويقفل الفترة بعد التأكيد', async () => {
    const cal = await call(`/api/provider/dates?from=${d}&to=${d}`, { token: prov });
    assert.equal(cal.status, 200);
    const dayRow = (cal.data.days || []).find((x) => x.date === d);
    assert.equal(dayRow.morning, 'hold');
    assert.equal(dayRow.evening, 'hold');

    const mine = await call(`/api/provider/requests`, { token: prov });
    const req = mine.data.requests.find((r) => r.date === d && r.slot === 'morning');
    const pay = await call(`/api/requests/${req.id}/deposit`, { method: 'POST', token: prov, body: { action: 'paid' } });
    assert.equal(pay.status, 200, JSON.stringify(pay.data));
    const conf = await call(`/api/provider/requests/${req.id}`, { method: 'PATCH', token: prov, body: { action: 'confirm' } });
    assert.equal(conf.status, 200, JSON.stringify(conf.data));

    const cal2 = await call(`/api/provider/dates?from=${d}&to=${d}`, { token: prov });
    const row2 = (cal2.data.days || []).find((x) => x.date === d);
    assert.equal(row2.morning, 'booked');
    assert.equal(row2.evening, 'hold', 'المساء ما زال عليه طلب قيد المراجعة');
  });

  await t.test('طلب واحد: صالة + مقدم خدمة بنفس التاريخ والفترة', async () => {
    const hall = await call('/api/halls', {
      method: 'POST', token: owner,
      body: { name: `صالة مشتركة ${Date.now() % 10000}`, city: 'صنعاء', area: 'حدة', capacity: 150, price_from: 150000, deposit_amount: 20000, status: 'published' },
    });
    assert.equal(hall.status, 201, JSON.stringify(hall.data));
    const hallId = hall.data.hall.id;
    t.after(async () => { await call(`/api/admin/halls/${hallId}`, { method: 'DELETE', token: admin }); });

    const d2 = day(215);
    const combo = await call('/api/bookings/multi', {
      method: 'POST', token: c1,
      body: { hall_ids: [hallId], service_ids: [sid], date: d2, slot: 'evening', guests: 100 },
    });
    assert.equal(combo.status, 201, JSON.stringify(combo.data));
    assert.equal(combo.data.count, 1, 'الصالة انحجزت');
    assert.equal(combo.data.services_count, 1, 'الخدمة انطلبت');
    assert.equal(combo.data.services[0].service_id, sid);

    const hallCal = await call(`/api/halls/${hallId}/dates?from=${d2}&to=${d2}`);
    const hrow = hallCal.data.days.find((x) => x.date === d2);
    assert.equal(hrow.evening, 'hold');
    assert.equal(hrow.morning, 'available', 'الصباح يبقى حر');

    const provCal = await call(`/api/provider/dates?from=${d2}&to=${d2}`, { token: prov });
    const prow = provCal.data.days.find((x) => x.date === d2);
    assert.equal(prow.evening, 'hold');
  });
});
