/**
 * الدفعة الثالثة: الطلب المتعدد، الباقات، التذكيرات، والفلاتر.
 * التشغيل: BASE=https://... node --test test/batch3.test.js
 */
const test = require('node:test');
const assert = require('node:assert/strict');

const BASE = (process.env.BASE || 'http://localhost:3000').replace(/\/+$/, '');
const ADMIN = { phone: process.env.ADMIN_PHONE || '777000000', pin: process.env.ADMIN_PIN || '1234' };
const OWNER = { phone: process.env.OWNER_PHONE || '777000111', pin: process.env.OWNER_PIN || '1234' };
const A = { phone: process.env.CUSTOMER_A_PHONE || '777333001', pin: process.env.CUSTOMER_A_PIN || '4321' };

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
  return data.token;
}

function dayShift(days) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

test('الطلب المتعدد والباقات والتذكيرات', async (t) => {
  const ownerToken = await login(OWNER);
  const adminToken = await login(ADMIN);
  const aToken = await login(A);

  const stamp = Date.now() % 100000;
  const halls = [];
  for (const [area, name] of [['حدة', 'حدة'], ['الصافية', 'الصافية'], ['بيت بوس', 'بيت بوس']]) {
    const res = await call('/api/halls', {
      method: 'POST', token: ownerToken,
      body: {
        name: `صالة د٣ ${name} ${stamp}`, city: 'صنعاء', area, capacity: 200,
        price_from: 180000, deposit_amount: 40000, phone: '777000111', status: 'published',
      },
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    halls.push(res.data.hall);
  }

  t.after(async () => {
    for (const hall of halls) {
      await call(`/api/admin/halls/${hall.id}`, { method: 'PATCH', token: adminToken, body: { visible: false, status: 'draft' } });
    }
  });

  let packageId;
  await t.test('إنشاء باقة ببنود وسعر إجمالي', async () => {
    const res = await call('/api/packages', {
      method: 'POST', token: ownerToken,
      body: {
        hall_id: halls[0].id, name: `باقة ذهبية ${stamp}`, deposit_amount: 25000, total_price: 100000,
        items: [
          { kind: 'كوشة', title: 'كوشة مضيئة', price: 40000 },
          { kind: 'ضيافة', title: 'ضيافة 200 شخص', price: 35000 },
          { kind: 'تصوير', title: 'تصوير فوتوغرافي', price: 25000 },
        ],
      },
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    packageId = res.data.package.id;
    assert.equal(res.data.package.total_price, 100000);
    assert.equal(res.data.package.items_total, 100000);
    assert.equal(res.data.package.items.length, 3);
  });

  await t.test('الفلترة بالمنطقة والباقات', async () => {
    const byArea = await call('/api/halls?area=%D8%AD%D8%AF%D8%A9'); // حدة
    assert.equal(byArea.status, 200);
    const names = byArea.data.halls.map((h) => h.id);
    assert.ok(names.includes(halls[0].id), 'صالة حدة لازم تظهر');
    assert.ok(!names.includes(halls[1].id), 'صالة الصافية ما تظهر في فلتر حدة');

    const byPkg = await call('/api/halls?package=1');
    assert.ok(byPkg.data.halls.map((h) => h.id).includes(halls[0].id), 'فلتر الباقات يرجع صالة عليها باقة');
    assert.ok(!byPkg.data.halls.map((h) => h.id).includes(halls[1].id), 'صالة بلا باقة ما تظهر');

    const byCityPkg = await call(`/api/packages?city=%D8%B5%D9%86%D8%B9%D8%A7%D8%A1`);
    assert.ok(byCityPkg.data.packages.some((p) => p.id === packageId), 'باقة صنعاء لازم تظهر');
  });

  let groupId;
  const multiDate = dayShift(30);
  await t.test('طلب واحد على ثلاث صالات بنفس التاريخ', async () => {
    const res = await call('/api/bookings/multi', {
      method: 'POST', token: aToken,
      body: { hall_ids: halls.map((h) => h.id), date: multiDate, guests: 150, note: 'طلب متعدد' },
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    groupId = res.data.group_id;
    assert.ok(groupId, 'لازم يرجع group_id');
    assert.equal(res.data.created.length, 3);
    assert.equal(res.data.skipped.length, 0);
    assert.ok(res.data.created.every((b) => b.status === 'requested'));
  });

  await t.test('أول تأكيد يلغي باقي طلبات المجموعة ويفك مواعيدها', async () => {
    const first = await call('/api/bookings/multi', {
      method: 'POST', token: aToken,
      body: { hall_ids: [halls[0].id], date: dayShift(31), guests: 100 },
    });
    assert.equal(first.status, 201, JSON.stringify(first.data));

    // تأكيد حجز من المجموعة الأولى
    const mine = await call('/api/bookings/mine', { token: aToken });
    const inGroup = mine.data.bookings.filter((b) => b.request_group_id === groupId);
    assert.equal(inGroup.length, 3);

    const target = inGroup.find((b) => b.hall_id === halls[0].id);
    await call(`/api/bookings/${target.id}/deposit`, { method: 'POST', token: aToken, body: { action: 'sent' } });
    const paid = await call(`/api/bookings/${target.id}/deposit`, { method: 'POST', token: ownerToken, body: { action: 'paid' } });
    assert.equal(paid.status, 200, JSON.stringify(paid.data));
    const confirmed = await call(`/api/bookings/${target.id}`, {
      method: 'PATCH', token: ownerToken, body: { status: 'confirmed' },
    });
    assert.equal(confirmed.status, 200, JSON.stringify(confirmed.data));

    const after = await call('/api/bookings/mine', { token: aToken });
    const groupAfter = after.data.bookings.filter((b) => b.request_group_id === groupId);
    const others = groupAfter.filter((b) => b.id !== target.id);
    assert.equal(others.length, 2);
    assert.ok(others.every((b) => b.status === 'cancelled'), 'الباقي لازم ينلغى تلقائياً');
    assert.ok(others.every((b) => /صالة أخرى/.test(b.notice || '')), 'رسالة عربية للعميل');

    // الموعد رجع حرّاً في صالة ثانية
    const otherHall = others[0].hall_id;
    const dates = await call(`/api/halls/${otherHall}/dates?from=${multiDate}&to=${multiDate}`);
    assert.ok(dates.data.free.includes(multiDate), 'الموعد لازم يرجع حرّاً بعد الإلغاء');

    // المالك الثاني ما يقدر يأكد حجز ملغى
    const reopen = await call(`/api/bookings/${others[0].id}`, {
      method: 'PATCH', token: ownerToken, body: { status: 'confirmed' },
    });
    assert.equal(reopen.status, 409);
  });

  await t.test('الحجز بباقة يحسب السعر والعربون من الباقة', async () => {
    const res = await call('/api/bookings', {
      method: 'POST', token: aToken,
      body: { hall_id: halls[0].id, date: dayShift(45), guests: 200, package_id: packageId },
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    assert.equal(res.data.booking.price, 100000, 'السعر من الباقة');
    assert.equal(res.data.booking.deposit_amount, 25000, 'العربون من الباقة');
    assert.equal(res.data.booking.deposit_state, 'due');
  });

  await t.test('التذكيرات: قبل 7 أيام ويوم، ومرة واحدة فقط', async () => {
    const date = dayShift(7);
    const booking = await call('/api/bookings', {
      method: 'POST', token: aToken,
      body: { hall_id: halls[2].id, date, guests: 120 },
    });
    assert.equal(booking.status, 201, JSON.stringify(booking.data));

    // لازم عربون مدفوع قبل التأكيد
    await call(`/api/bookings/${booking.data.booking.id}/deposit`, {
      method: 'POST', token: aToken, body: { action: 'sent', ref: 'TEST-1' },
    });
    const paid = await call(`/api/bookings/${booking.data.booking.id}/deposit`, {
      method: 'POST', token: ownerToken, body: { action: 'paid' },
    });
    assert.equal(paid.status, 200, JSON.stringify(paid.data));
    const conf = await call(`/api/bookings/${booking.data.booking.id}`, {
      method: 'PATCH', token: ownerToken, body: { status: 'confirmed' },
    });
    assert.equal(conf.status, 200, JSON.stringify(conf.data));

    const wrong = await call('/api/jobs/reminders', { method: 'POST' });
    assert.equal(wrong.status, 401, 'المسار محمي');

    const firstRun = await call('/api/jobs/reminders', { method: 'POST', token: adminToken });
    assert.equal(firstRun.status, 200, JSON.stringify(firstRun.data));
    assert.ok(firstRun.data.created >= 2, 'تذكير للعميل وللمالك على الأقل');
    const mine = firstRun.data.items.filter((i) => i.booking_id === booking.data.booking.id);
    assert.equal(mine.length, 2, 'رسالتان لهذا الحجز');
    assert.ok(mine.some((i) => i.role === 'customer'));
    assert.ok(mine.some((i) => i.role === 'owner'));
    assert.ok(mine.every((i) => i.wa_link && i.wa_link.includes('wa.me')), 'رابط واتساب جاهز');

    const secondRun = await call('/api/jobs/reminders', { method: 'POST', token: adminToken });
    assert.equal(secondRun.status, 200);
    const mineAgain = secondRun.data.items.filter((i) => i.booking_id === booking.data.booking.id);
    assert.equal(mineAgain.length, 0, 'التشغيل الثاني ما يكرر الرسائل');
    assert.ok(secondRun.data.skipped >= 2);
  });
});
