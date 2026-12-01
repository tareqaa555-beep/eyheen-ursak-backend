/**
 * الدفعة الخامسة: حدود الأدوار، طلبات الانضمام، وقبولها مرة واحدة.
 * BASE=https://... node --test test/batch5.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const BASE = (process.env.BASE || 'http://localhost:3000').replace(/\/+$/, '');
const ADMIN = { phone: '777000000', pin: '1234' };
const OWNER = { phone: '777000111', pin: '1234' };
const PROVIDER = { phone: '777444111', pin: '1234' };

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

test('حدود الأدوار وطلبات الانضمام', async (t) => {
  const admin = await login(ADMIN);
  const owner = await login(OWNER);
  const provider = await login(PROVIDER);

  const stamp = String(Date.now()).slice(-6);
  const applicantPhone = '777' + stamp;

  await t.test('صاحب صالة أو مزوّد ما ينشئ حسابات', async () => {
    const a = await call('/api/admin/accounts', { method: 'POST', token: owner, body: { name: 'محاولة', phone: '777999' + stamp, role: 'owner' } });
    assert.equal(a.status, 403);
    const b = await call('/api/admin/accounts', { method: 'POST', token: provider, body: { name: 'محاولة', phone: '777998' + stamp, role: 'provider' } });
    assert.equal(b.status, 403);
  });

  await t.test('المزوّد ما يلمس الصالات ولا يعتمد الطلبات', async () => {
    const hallPatch = await call('/api/halls/1', { method: 'PATCH', token: provider, body: { name: 'اسم مزوّر' } });
    assert.equal(hallPatch.status, 403);
    const approve = await call('/api/admin/applications/1', { method: 'PATCH', token: provider, body: { action: 'approve' } });
    assert.equal(approve.status, 403);
    const accounts = await call('/api/admin/accounts', { token: provider });
    assert.equal(accounts.status, 403);
  });

  let appId = null;
  await t.test('تقديم طلب صالة علني بدون حساب', async () => {
    const submitted = await call('/api/applications', {
      method: 'POST',
      body: { kind: 'hall', name: 'قاعة الاختبار ' + stamp, phone: applicantPhone, city: 'صنعاء', area: 'شملان', category: 'أعراس', description: 'قاعة للاختبار الآلي' },
    });
    assert.equal(submitted.status, 201, JSON.stringify(submitted.data));
    assert.ok(submitted.data.application.ref, 'رقم متابعة');
    appId = submitted.data.application.id;

    const status = await call('/api/applications/status?phone=' + applicantPhone);
    assert.equal(status.status, 200, JSON.stringify(status.data));
    assert.equal(status.data.applications[0].status, 'pending', 'الطلب قيد المراجعة');
  });

  await t.test('الاعتماد ينشئ صالة واحدة بالضبط وحساباً يعمل', async () => {
    const before = await call('/api/admin/halls', { token: admin });
    const beforeCount = before.data.count;

    const approved = await call('/api/admin/applications/' + appId, { method: 'PATCH', token: admin, body: { action: 'approve' } });
    assert.equal(approved.status, 200, JSON.stringify(approved.data));
    assert.ok(approved.data.password, 'كلمة مرور تُعرض مرة واحدة');
    assert.ok(approved.data.hall_id, 'أُنشئت صالة');
    assert.equal(approved.data.application.status, 'approved');

    const after = await call('/api/admin/halls', { token: admin });
    assert.equal(after.data.count, beforeCount + 1, 'صالة واحدة فقط');

    const creds = { phone: approved.data.username, pin: approved.data.password };
    const login2 = await call('/api/auth/login', { method: 'POST', body: creds });
    assert.equal(login2.status, 200, 'الحساب الجديد يقدر يدخل');
    assert.equal(login2.data.user.role, 'owner');

    const mine = await call('/api/halls?mine=1', { token: login2.data.token });
    assert.equal(mine.data.count, 1, 'صالة واحدة مرتبطة بالحساب');

    const again = await call('/api/admin/applications/' + appId, { method: 'PATCH', token: admin, body: { action: 'approve' } });
    assert.equal(again.status, 409, 'ما يتعتمد مرتين');

    const track = await call('/api/applications/status?phone=' + applicantPhone);
    assert.equal(track.data.applications[0].status, 'approved');
  });

  await t.test('رفض بسبب يظهر للمتقدم', async () => {
    const p = '777997' + stamp;
    const submitted = await call('/api/applications', {
      method: 'POST',
      body: { kind: 'provider', name: 'مزود اختبار ' + stamp, phone: p, city: 'صنعاء', area: 'حدة', category: 'تصوير', description: 'اختبار رفض' },
    });
    assert.equal(submitted.status, 201);
    const rejected = await call('/api/admin/applications/' + submitted.data.application.id, {
      method: 'PATCH', token: admin, body: { action: 'reject', reason: 'الصور غير واضحة' },
    });
    assert.equal(rejected.status, 200);
    const track = await call('/api/applications/status?phone=' + p);
    assert.equal(track.data.applications[0].status, 'rejected');
    assert.match(track.data.applications[0].admin_note, /الصور غير واضحة/);
  });
});
