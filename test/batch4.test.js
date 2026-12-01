/**
 * الدفعة الرابعة: صور الصالات، المقاييس، تقويم التوفر، وحدود المالك.
 * التشغيل: BASE=https://... node --test test/batch4.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const BASE = (process.env.BASE || 'http://localhost:3000').replace(/\/+$/, '');
const ADMIN = { phone: '777000000', pin: '1234' };
const OWNER = { phone: '777000111', pin: '1234' };
const CUSTOMER = { phone: '777333001', pin: '4321' };

// صورة PNG شفافة 1×1
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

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
  assert.equal(status, 200, JSON.stringify(data));
  return data.token;
}

function dayShift(days) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

test('لوحة المالك: صور ومقاييس وتقويم', async (t) => {
  const ownerToken = await login(OWNER);
  const adminToken = await login(ADMIN);
  const customerToken = await login(CUSTOMER);

  const created = await call('/api/halls', {
    method: 'POST', token: ownerToken,
    body: { name: `صالة صور ${Date.now() % 10000}`, city: 'صنعاء', area: 'بيت بوس', capacity: 250, price_from: 200000, deposit_amount: 30000, phone: '777000111', status: 'published' },
  });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const hallId = created.data.hall.id;

  t.after(async () => {
    await call(`/api/admin/halls/${hallId}`, { method: 'PATCH', token: adminToken, body: { visible: false, status: 'draft' } });
  });

  await t.test('حفظ صورة والغلاف والأولوية', async () => {
    const first = await call(`/api/halls/${hallId}/photos`, { method: 'POST', token: ownerToken, body: { data_url: PNG } });
    assert.equal(first.status, 201, JSON.stringify(first.data));
    assert.equal(first.data.count, 1);
    assert.equal(first.data.photos[0].is_cover, true, 'أول صورة تصير الغلاف');

    const second = await call(`/api/halls/${hallId}/photos`, { method: 'POST', token: ownerToken, body: { data_url: PNG } });
    assert.equal(second.data.count, 2);

    const detail = await call(`/api/halls/${hallId}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.data.hall.photos.length, 2, 'الصور ترجع مع تفاصيل الصالة');
    assert.ok(detail.data.hall.gallery.length === 2);
    assert.ok(String(detail.data.hall.cover_url).includes('/api/photos/'), 'الغلاف يُخدم من /api/photos');
  });

  await t.test('ترتيب الصور وتغيير الغلاف', async () => {
    const list = await call(`/api/halls/${hallId}/photos`);
    const ids = list.data.photos.map((p) => p.id);
    const reordered = await call(`/api/halls/${hallId}/photos/reorder`, {
      method: 'PATCH', token: ownerToken, body: { order: [ids[1], ids[0]] },
    });
    assert.equal(reordered.status, 200, JSON.stringify(reordered.data));
    assert.equal(reordered.data.photos[0].id, ids[1], 'الترتيب تغيّر');

    const cover = await call(`/api/halls/${hallId}/photos/${ids[0]}/cover`, { method: 'PATCH', token: ownerToken });
    assert.equal(cover.status, 200);
    const after = await call(`/api/halls/${hallId}/photos`);
    const coverPhoto = after.data.photos.filter((p) => p.is_cover);
    assert.equal(coverPhoto.length, 1);
    assert.equal(coverPhoto[0].id, ids[0]);
  });

  await t.test('حدود الرفع: صورة كبيرة وحد 12 صورة', async () => {
    const big = 'data:image/png;base64,' + Buffer.alloc(320 * 1024, 1).toString('base64'); // غير صورة صالحة
    const rejected = await call(`/api/halls/${hallId}/photos`, { method: 'POST', token: ownerToken, body: { data_url: big } });
    assert.ok([413, 415].includes(rejected.status), `الصورة غير المقروءة مرفوضة برسالة عربية (${rejected.status})`);
    assert.ok(String(rejected.data.error || '').length > 5, 'رسالة عربية واضحة');

    for (let i = 0; i < 10; i += 1) {
      const r = await call(`/api/halls/${hallId}/photos`, { method: 'POST', token: ownerToken, body: { data_url: PNG } });
      assert.equal(r.status, 201, JSON.stringify(r.data));
    }
    const overflow = await call(`/api/halls/${hallId}/photos`, { method: 'POST', token: ownerToken, body: { data_url: PNG } });
    assert.equal(overflow.status, 409, 'ما يزيد عن 12 صورة');
  });

  await t.test('حذف الغلاف يرشّح صورة تانية', async () => {
    const before = await call(`/api/halls/${hallId}/photos`);
    const cover = before.data.photos.find((p) => p.is_cover);
    const del = await call(`/api/halls/${hallId}/photos/${cover.id}`, { method: 'DELETE', token: ownerToken });
    assert.equal(del.status, 200, JSON.stringify(del.data));
    assert.equal(del.data.count, 11);
    const newCover = del.data.photos.filter((p) => p.is_cover);
    assert.equal(newCover.length, 1, 'غلاف جديد بعد الحذف');
  });

  await t.test('المشاهدات تزيد للزوار فقط والمقاييس ترجع صح', async () => {
    const m0 = await call(`/api/halls/${hallId}/metrics`, { token: ownerToken });
    assert.equal(m0.status, 200, JSON.stringify(m0.data));
    const views0 = m0.data.metrics.views;

    await call(`/api/halls/${hallId}`);
    await call(`/api/halls/${hallId}`);
    await call(`/api/halls/${hallId}`, { token: ownerToken }); // زيارة المالك ما تزيد

    const m1 = await call(`/api/halls/${hallId}/metrics`, { token: ownerToken });
    assert.equal(m1.data.metrics.views, views0 + 2, 'زيارتان فقط من الزوار');

    const owner = await call('/api/owner/metrics', { token: ownerToken });
    assert.equal(owner.status, 200, JSON.stringify(owner.data));
    assert.ok(owner.data.halls >= 3, 'مالك متعدد الصالات');
    assert.ok(owner.data.totals.views >= views0 + 2);
    assert.equal(typeof owner.data.totals.confirm_ratio, 'number');
    assert.ok(owner.data.per_hall.every((h) => typeof h.avg_price === 'number'));
  });

  await t.test('تقويم المالك: تبديل الحالة وفتح نطاق', async () => {
    const d1 = dayShift(120);
    const d2 = dayShift(121);
    const d3 = dayShift(122);

    let r = await call(`/api/halls/${hallId}/dates`, { method: 'POST', token: ownerToken, body: { date: d1, state: 'booked' } });
    assert.equal(r.status, 200);
    let dates = await call(`/api/halls/${hallId}/dates?from=${d1}&to=${d3}`);
    assert.equal(dates.data.dates.find((x) => x.date === d1 && x.slot === 'morning').state, 'booked');
    assert.equal(dates.data.dates.find((x) => x.date === d1 && x.slot === 'evening').state, 'booked');

    r = await call(`/api/halls/${hallId}/dates`, { method: 'POST', token: ownerToken, body: { date: d1, state: 'hold' } });
    assert.equal(r.status, 200);
    dates = await call(`/api/halls/${hallId}/dates?from=${d1}&to=${d3}`);
    assert.equal(dates.data.dates.find((x) => x.date === d1 && x.slot === 'morning').state, 'hold');

    r = await call(`/api/halls/${hallId}/dates`, { method: 'POST', token: ownerToken, body: { dates: [d1, d2, d3], state: 'available' } });
    assert.equal(r.status, 200);
    assert.equal(r.data.count, 3);
    dates = await call(`/api/halls/${hallId}/dates?from=${d1}&to=${d3}`);
    assert.equal(dates.data.dates.filter((x) => ['booked', 'hold'].includes(x.state)).length, 0, 'الأيام رجعت حرّة');
    assert.equal(dates.data.free_count, 3);
  });

  await t.test('كل شيء محدود بالمالك', async () => {
    const custPhoto = await call(`/api/halls/${hallId}/photos`, { method: 'POST', token: customerToken, body: { data_url: PNG } });
    assert.equal(custPhoto.status, 403);

    const custMetrics = await call(`/api/halls/${hallId}/metrics`, { token: customerToken });
    assert.equal(custMetrics.status, 403);

    const anonPhoto = await call(`/api/halls/${hallId}/photos`, { method: 'POST', body: { data_url: PNG } });
    assert.equal(anonPhoto.status, 401);
  });
});
