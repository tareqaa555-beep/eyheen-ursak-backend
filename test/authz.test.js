/**
 * مصفوفة الصلاحيات: كل مسار إداري/مالك/مزوّد يجب أن يقفل بوجه الدور الغلط.
 *
 * التشغيل: نسخة الخادم شغّالة أو الرابط الحيّ
 *   BASE=https://eyheen-ursak-backend.onrender.com node --test test/authz.test.js
 *
 * الحسابات التجريبية: عميل 777000222 / مالك صالة 777000111 / مدير 777000000.
 * ما نلمس أي بيانات: كل الطلبات المتوقعة للفشل تُرفض قبل الوصول لقاعدة البيانات،
 * وطلبات النجاح للقراءة فقط.
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const BASE = (process.env.BASE || 'http://localhost:3000').replace(/\/+$/, '');
const CUSTOMER = { phone: process.env.AUTHZ_CUSTOMER || '777000222', pin: process.env.AUTHZ_CUSTOMER_PIN || '1234' };
const OWNER = { phone: process.env.AUTHZ_OWNER || '777000111', pin: process.env.AUTHZ_OWNER_PIN || '1234' };
const ADMIN = { phone: process.env.AUTHZ_ADMIN || '777000000', pin: process.env.AUTHZ_ADMIN_PIN || '1234' };

async function call(path, { method = 'GET', token, body, headers = {} } = {}) {
  const init = { method, headers: { Accept: 'application/json', ...headers } };
  if (body !== undefined) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  if (token) init.headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + path, init);
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { raw: text.slice(0, 120) }; }
  return { status: res.status, data };
}

async function login(who) {
  const { status, data } = await call('/api/auth/login', { method: 'POST', body: who });
  assert.equal(status, 200, `دخول ${who.phone}: ${JSON.stringify(data)}`);
  return data;
}

test('مصفوفة الصلاحيات لكل مسارات الإدارة والمالك والمزوّد', async (t) => {
  const customer = await login(CUSTOMER);
  const owner = await login(OWNER);
  const admin = await login(ADMIN);

  const tokens = { customer: customer.token, owner: owner.token, admin: admin.token };

  // صالات المالك الحقيقي + صالة ليست له
  const ownList = await call('/api/halls?mine=1', { token: tokens.owner });
  assert.equal(ownList.status, 200, JSON.stringify(ownList.data));
  const ownHallIds = (ownList.data.halls || []).map((h) => Number(h.id));
  assert.ok(ownHallIds.length > 0, 'حساب المالك التجريبي لازم يكون مرتبط بصالة على الأقل');

  const publicList = await call('/api/halls');
  const publicIds = (publicList.data.halls || []).map((h) => Number(h.id));

  // نجهّز صالتين باسم حساب الإدارة: ملكهما ليس للمالك التجريبي (A و A+1).
  // المعرّف B = A+1 يعطينا اختبار «id+1» بشكل حقيقي، وما نلمس أي صالة للتجار.
  const stamp = Date.now().toString().slice(-6);
  const scratchA = await call('/api/halls', {
    method: 'POST', token: tokens.admin,
    body: { name: `صالة اختبار صلاحيات ${stamp}`, city: 'صنعاء', area: 'بيت بوس', capacity: 120, price_from: 80000, status: 'draft' },
  });
  const scratchB = await call('/api/halls', {
    method: 'POST', token: tokens.admin,
    body: { name: `صالة اختبار صلاحيات ${stamp} ب`, city: 'صنعاء', area: 'حدة', capacity: 130, price_from: 90000, status: 'draft' },
  });
  assert.equal(scratchA.status, 201, JSON.stringify(scratchA.data));
  assert.equal(scratchB.status, 201, JSON.stringify(scratchB.data));
  const foreignHallId = Number(scratchA.data.hall.id);
  const adjacentHallId = Number(scratchB.data.hall.id);
  const ownHallId = ownHallIds[0];
  const randomHallId = 987654;

  t.after(async () => {
    for (const id of [foreignHallId, adjacentHallId]) {
      await call(`/api/admin/halls/${id}`, { method: 'DELETE', token: tokens.admin });
    }
  });

  const customerBooking = (await call('/api/bookings/mine', { token: tokens.customer })).data.bookings || [];
  const foreignBookingId = customerBooking.length ? Number(customerBooking[0].id) : 424242;

  const results = [];
  const run = async (name, expect, fn) => {
    let status = 0;
    let body = {};
    try {
      const out = await fn();
      status = out.status;
      body = out.data;
    } catch (err) {
      status = -1;
      body = { error: String(err && err.message) };
    }
    const wanted = Array.isArray(expect) ? expect : [expect];
    const pass = wanted.includes(status);
    results.push({ name, expect: wanted.join('/'), status, pass, error: body && body.error });
    return { status, body };
  };

  const deny = (name, expect, method, path, tokenName, body) =>
    run(name, expect, () => call(path, { method, token: tokenName ? tokens[tokenName] : undefined, body, headers: tokenName === 'job' ? { 'X-Job-Token': 'wrong' } : {} }));

  /* ─── ١) مسارات الإدارة: عميل ─── */
  await deny('عميل: GET /api/admin/overview', 403, 'GET', '/api/admin/overview', 'customer');
  await deny('عميل: GET /api/admin/summary', 403, 'GET', '/api/admin/summary', 'customer');
  await deny('عميل: GET /api/admin/accounts', 403, 'GET', '/api/admin/accounts', 'customer');
  await deny('عميل: POST /api/admin/accounts', 403, 'POST', '/api/admin/accounts', 'customer', { name: 'x', phone: '777999111', role: 'admin', pin: '1234' });
  await deny('عميل: PATCH /api/admin/accounts/1', 403, 'PATCH', '/api/admin/accounts/1', 'customer', { role: 'admin' });
  await deny('عميل: DELETE /api/admin/accounts/1', 403, 'DELETE', '/api/admin/accounts/1', 'customer');
  await deny('عميل: GET /api/admin/halls', 403, 'GET', '/api/admin/halls', 'customer');
  await deny('عميل: PATCH /api/admin/halls/1', 403, 'PATCH', '/api/admin/halls/1', 'customer', { status: 'published' });
  await deny('عميل: DELETE /api/admin/halls/1', 403, 'DELETE', '/api/admin/halls/1', 'customer');
  await deny('عميل: GET /api/admin/providers', 403, 'GET', '/api/admin/providers', 'customer');
  await deny('عميل: PATCH /api/admin/providers/1', 403, 'PATCH', '/api/admin/providers/1', 'customer', { status: 'published' });
  await deny('عميل: DELETE /api/admin/providers/1', 403, 'DELETE', '/api/admin/providers/1', 'customer');
  await deny('عميل: GET /api/admin/bookings', 403, 'GET', '/api/admin/bookings', 'customer');
  await deny('عميل: GET /api/admin/packages', 403, 'GET', '/api/admin/packages', 'customer');
  await deny('عميل: GET /api/admin/support', 403, 'GET', '/api/admin/support', 'customer');
  await deny('عميل: PATCH /api/admin/support/1', 403, 'PATCH', '/api/admin/support/1', 'customer', { status: 'read' });
  await deny('عميل: GET /api/admin/applications', 403, 'GET', '/api/admin/applications', 'customer');
  await deny('عميل: PATCH /api/admin/applications/1', 403, 'PATCH', '/api/admin/applications/1', 'customer', { action: 'approve' });
  await deny('عميل: GET /api/admin/users', 403, 'GET', '/api/admin/users', 'customer');
  await deny('عميل: PATCH /api/admin/users/1', 403, 'PATCH', '/api/admin/users/1', 'customer', { role: 'admin' });

  /* ─── ٢) مسارات الإدارة: مالك صالة (دور غلط) ─── */
  await deny('مالك: GET /api/admin/accounts', 403, 'GET', '/api/admin/accounts', 'owner');
  await deny('مالك: GET /api/admin/halls', 403, 'GET', '/api/admin/halls', 'owner');
  await deny('مالك: POST /api/admin/accounts', 403, 'POST', '/api/admin/accounts', 'owner', { name: 'x', phone: '777999222', role: 'admin', pin: '1234' });
  await deny('مالك: PATCH /api/admin/halls/1', 403, 'PATCH', '/api/admin/halls/1', 'owner', { status: 'draft' });

  /* ─── ٣) لوحة المالك: عميل ─── */
  await deny('عميل: GET /api/owner/metrics', 403, 'GET', '/api/owner/metrics', 'customer');
  await deny('عميل: POST /api/halls (إنشاء صالة)', 403, 'POST', '/api/halls', 'customer', { name: 'صالة اختبار', area: 'حدة' });
  await deny('عميل: PATCH /api/halls/own (صالة غيره)', 403, 'PATCH', `/api/halls/${foreignHallId}`, 'customer', { name: 'hack' });
  await deny('عميل: GET /api/halls/:id/metrics (صالة غيره)', 403, 'GET', `/api/halls/${foreignHallId}/metrics`, 'customer');
  await deny('عميل: POST /api/halls/:id/dates (صالة غيره)', 403, 'POST', `/api/halls/${foreignHallId}/dates`, 'customer', { dates: ['2027-02-10'], state: 'booked' });
  await deny('عميل: POST /api/halls/:id/photos', 403, 'POST', `/api/halls/${foreignHallId}/photos`, 'customer', { data_url: 'data:image/png;base64,iVBORw0KGgo=' });
  await deny('عميل: DELETE /api/halls/:id/photos/1', 403, 'DELETE', `/api/halls/${foreignHallId}/photos/1`, 'customer');
  await deny('عميل: POST /api/packages', 403, 'POST', '/api/packages', 'customer', { hall_id: foreignHallId, name: 'باقة' });
  if (customerBooking.length) {
    await deny('عميل: PATCH /api/bookings/:id يريد تأكيد حجزه بنفسه', 403, 'PATCH', `/api/bookings/${foreignBookingId}`, 'customer', { status: 'confirmed' });
  }

  /* ─── ٤) لوحة المالك: مالك صالة أخرى (id ومعرّف مجاور وعشوائي) ─── */
  for (const id of [foreignHallId, adjacentHallId]) {
    await deny(`مالك: GET /api/halls/${id}/metrics (ليست له)`, 403, 'GET', `/api/halls/${id}/metrics`, 'owner');
    await deny(`مالك: PATCH /api/halls/${id} (ليست له)`, 403, 'PATCH', `/api/halls/${id}`, 'owner', { name: 'hack' });
    await deny(`مالك: POST /api/halls/${id}/dates (ليست له)`, 403, 'POST', `/api/halls/${id}/dates`, 'owner', { dates: ['2027-02-11'], state: 'booked' });
    await deny(`مالك: POST /api/halls/${id}/photos (ليست له)`, 403, 'POST', `/api/halls/${id}/photos`, 'owner', { data_url: 'data:image/png;base64,iVBORw0KGgo=' });
    await deny(`مالك: DELETE /api/halls/${id}/photos/1 (ليست له)`, 403, 'DELETE', `/api/halls/${id}/photos/1`, 'owner');
  }
  await deny('مالك: GET /api/halls/987654/metrics (معرّف عشوائي)', [403, 404], 'GET', `/api/halls/${randomHallId}/metrics`, 'owner');
  await deny('مالك: PATCH /api/halls/987654 (معرّف عشوائي)', [403, 404], 'PATCH', `/api/halls/${randomHallId}`, 'owner', { name: 'hack' });
  await deny('مالك: POST /api/halls/987654/dates (معرّف عشوائي)', [403, 404], 'POST', `/api/halls/${randomHallId}/dates`, 'owner', { dates: ['2027-02-11'], state: 'booked' });
  await deny('عميل: POST /api/providers/:id/photos (دور غلط)', 403, 'POST', '/api/providers/1/photos', 'customer', { data_url: 'data:image/png;base64,iVBORw0KGgo=' });
  await deny('عميل: DELETE /api/providers/:id/photos/1 (دور غلط)', 403, 'DELETE', '/api/providers/1/photos/1', 'customer');

  /* ─── ٥) لوحة المزوّد: عميل ثم مالك ─── */
  const providerPaths = [
    ['GET', '/api/provider/me', undefined],
    ['PATCH', '/api/provider/me', { title: 'hack' }],
    ['GET', '/api/provider/prices', undefined],
    ['POST', '/api/provider/prices', { title: 'بند', price: 1000 }],
    ['PATCH', '/api/provider/prices/1', { price: 1 }],
    ['DELETE', '/api/provider/prices/1', undefined],
    ['GET', '/api/provider/dates', undefined],
    ['POST', '/api/provider/dates', { dates: ['2027-02-12'], state: 'booked' }],
    ['GET', '/api/provider/requests', undefined],
    ['PATCH', '/api/provider/requests/1', { action: 'confirm' }],
    ['GET', '/api/provider/ratings', undefined],
    ['POST', '/api/provider/ratings/1/reply', { reply: 'hack' }],
    ['GET', '/api/provider/metrics', undefined],
  ];
  for (const [method, path, body] of providerPaths) {
    await deny(`عميل: ${method} ${path}`, 403, method, path, 'customer', body);
    await deny(`مالك: ${method} ${path}`, 403, method, path, 'owner', body);
  }
  await deny('عميل: POST /api/provider/me?service_id=1 (توسيع بالمعرّف)', 403, 'PATCH', '/api/provider/me?service_id=1', 'customer', { title: 'hack' });

  /* ─── ٦) بلا جلسة ─── */
  await deny('زائر: GET /api/admin/accounts', 401, 'GET', '/api/admin/accounts');
  await deny('زائر: GET /api/owner/metrics', 401, 'GET', '/api/owner/metrics');
  await deny('زائر: GET /api/provider/me', 401, 'GET', '/api/provider/me');
  await deny('زائر: PATCH /api/halls/1', 401, 'PATCH', '/api/halls/1', null, { name: 'hack' });
  await deny('زائر: POST /api/bookings', 401, 'POST', '/api/bookings', null, { hall_id: 1, date: '2027-02-14' });

  /* ─── ٧) مسارات المهام: مفتاح X-Job-Token ─── */
  await deny('زائر: POST /api/jobs/reminders (بلا مفتاح)', 401, 'POST', '/api/jobs/reminders');
  await deny('عميل: POST /api/jobs/reminders (مفتاح غلط)', 401, 'POST', '/api/jobs/reminders', 'customer');
  await deny('مفتاح غلط في الرابط: POST /api/jobs/reminders?token=x', 401, 'POST', '/api/jobs/reminders?token=x');

  /* ─── ٨) لا تتوسّع الهوية من الجسم ─── */
  const me = await call('/api/me', { method: 'PATCH', token: tokens.customer, body: { name: customer.user.name, role: 'admin', id: 1 } });
  await run('عميل: PATCH /api/me لا يغيّر الدور', 200, async () => me);
  assert.equal(me.data.user.role, 'customer', 'تعديل الاسم ما يجب أن يغيّر الدور');

  /* ─── ٩) الحالات المسموحة (لا نكسر الشغل الصحيح) ─── */
  await run('مالك: GET /api/owner/metrics (دوره)', 200, () => call('/api/owner/metrics', { token: tokens.owner }));
  await run('مالك: GET /api/halls/:own/metrics', 200, () => call(`/api/halls/${ownHallId}/metrics`, { token: tokens.owner }));
  await run('مالك: GET /api/halls/:own/photos', 200, () => call(`/api/halls/${ownHallId}/photos`, { token: tokens.owner }));
  await run('مالك: GET /api/halls?mine=1', 200, () => call('/api/halls?mine=1', { token: tokens.owner }));
  await run('عميل: GET /api/bookings/mine', 200, () => call('/api/bookings/mine', { token: tokens.customer }));
  await run('زائر: GET /api/halls', 200, () => call('/api/halls'));
  await run('زائر: GET /api/providers', 200, () => call('/api/providers'));
  await run('زائر: مسار مجهول /admin', 404, () => call('/admin'));
  await run('زائر: مسار مجهول /api/nope', 404, () => call('/api/nope'));

  /* ─── التقرير ─── */
  const failed = results.filter((r) => !r.pass);
  const pad = (s, n) => String(s).padEnd(n);
  console.log(`\nمصفوفة الصلاحيات على ${BASE}`);
  console.log(`${pad('#', 4)}${pad('الحالة', 8)}${pad('متوقع', 8)}الطلب`);
  results.forEach((r, i) => {
    console.log(`${pad(i + 1, 4)}${pad(r.status, 8)}${pad(r.expect, 8)}${r.name}${r.pass ? '' : '   ← فشل'}`);
  });
  console.log(`\nالمجموع: ${results.length} · نجح: ${results.length - failed.length} · فشل: ${failed.length}`);
  if (failed.length) {
    console.log('\nالحالات الفاشلة:');
    failed.forEach((r) => console.log(`- ${r.name}: رجع ${r.status} بدل ${r.expect} (${r.error || ''})`));
  }

  assert.equal(failed.length, 0, `فشلت ${failed.length} حالة من ${results.length}`);
  t.diagnostic(`مصفوفة الصلاحيات: ${results.length - failed.length}/${results.length} نجحت`);
});
