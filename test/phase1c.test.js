'use strict';
/**
 * اختبارات الدفعة 1c على الخادم الحقيقي:
 *   BASE=https://eyheen-ursak-backend.onrender.com node --test test/phase1c.test.js
 *
 * تغطي: حدود الأدوار (admin/owner/provider/customer)، طلبات الانضمام وقراراتها،
 * صور bytea مع الضغط (base64 و multipart)، آلة حالة عربون مقدم الخدمة، والتذكيرات.
 */
const test = require('node:test');
const assert = require('node:assert');

const BASE = (process.env.BASE || 'https://eyheen-ursak-backend.onrender.com').replace(/\/+$/, '');
const JOB_TOKEN = process.env.JOB_TOKEN || 'd1c56c3a4301497f0a0319f14e0dc3100bceb37a';
const STAMP = String(Date.now()).slice(-6);

async function call(method, path, { token, body, raw, headers = {} } = {}) {
  const opts = { method, headers: { ...headers } };
  if (token) opts.headers.authorization = `Bearer ${token}`;
  if (raw) {
    opts.body = raw;
  } else if (body !== undefined) {
    opts.headers['content-type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  const res = await fetch(BASE + path, opts);
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch (_) { json = null; }
  return { status: res.status, json, text, headers: res.headers };
}

async function login(phone, pin) {
  const r = await call('POST', '/api/auth/login', { body: { phone, pin } });
  assert.equal(r.status, 200, `دخول ${phone}: ${r.text.slice(0, 160)}`);
  return r.json.token;
}

/** صورة JPEG صغيرة (1×1) لاختبار الرفع. */
const TINY_JPEG =
  '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCABAAEADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAT/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAAf/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCQAUEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB//Z';

test('الدفعة 1c — أدوار ولوحات وطلبات وصور وتذكيرات', async (t) => {
  const admin = await login('777000000', '1234');
  const owner = await login('777000111', '1234');
  const customer = await login('777333001', '4321');

  const created = { accounts: [], providers: [], applications: [], halls: [], bookings: [] };

  await t.test('حدود الأدوار على مسارات الإدارة', async () => {
    for (const [name, token] of [['owner', owner], ['customer', customer]]) {
      const overview = await call('GET', '/api/admin/overview', { token });
      assert.equal(overview.status, 403, `${name} ما يشوف مقاييس المنصة`);
      const accounts = await call('GET', '/api/admin/accounts', { token });
      assert.equal(accounts.status, 403, `${name} ما ينشئ/يقرأ حسابات`);
      const providers = await call('GET', '/api/admin/providers', { token });
      assert.equal(providers.status, 403, `${name} ما يشوف مقدمي الخدمات`);
      const apps = await call('GET', '/api/admin/applications', { token });
      assert.equal(apps.status, 403, `${name} ما يشوف طلبات الانضمام`);
    }
    const noAuth = await call('GET', '/api/admin/overview');
    assert.equal(noAuth.status, 401, 'بلا جلسة → 401');
  });

  let providerToken = '';
  let providerId = null;
  let providerPassword = '';
  let otherProviderToken = '';
  let otherProviderId = null;

  await t.test('المدير ينشئ حساب مزوّد ويعيد كلمة المرور مرة واحدة', async () => {
    const phone = '7779' + STAMP.slice(-5) + '1';
    const r = await call('POST', '/api/admin/accounts', {
      token: admin,
      body: { name: 'مزوّد اختبار 1c', phone, role: 'provider', category: 'تصوير', city: 'صنعاء', area: 'حدة' },
    });
    assert.equal(r.status, 201, r.text.slice(0, 200));
    assert.ok(r.json.password && r.json.password.length >= 6, 'كلمة المرور ظاهرة مرة واحدة');
    assert.equal(r.json.account.role, 'provider');
    assert.ok(r.json.service_id, 'انشأ خدمة للمزوّد');
    providerId = r.json.service_id;
    providerPassword = r.json.password;
    created.accounts.push(r.json.account.id);
    created.providers.push(providerId);

    const dup = await call('POST', '/api/admin/accounts', {
      token: admin, body: { name: 'مكرر', phone, role: 'provider' },
    });
    assert.equal(dup.status, 409, 'نفس الرقم ما يتكرر');

    providerToken = await login(phone, providerPassword);
    const me = await call('GET', '/api/provider/me', { token: providerToken });
    assert.equal(me.status, 200);
    assert.equal(me.json.provider.id, providerId);
    assert.equal(me.json.provider.status, 'pending', 'المزوّد الجديد قيد المراجعة حتى يقبله المدير');

    const hidden = await call('GET', `/api/providers/${providerId}`);
    assert.equal(hidden.status, 404, 'المزوّد غير المعتمد ما يظهر للعامة');

    const approve = await call('PATCH', `/api/admin/providers/${providerId}`, {
      token: admin, body: { status: 'published' },
    });
    assert.equal(approve.status, 200);
    const shown = await call('GET', `/api/providers/${providerId}`);
    assert.equal(shown.status, 200, 'بعد القبول يظهر للعامة');
  });

  await t.test('مزوّد ثانٍ — لا يرى بيانات الأول ولا يعدّلها', async () => {
    const phone = '7779' + STAMP.slice(-5) + '2';
    const r = await call('POST', '/api/admin/accounts', {
      token: admin,
      body: { name: 'مزوّد اختبار 1c ب', phone, role: 'provider', category: 'ضيافة' },
    });
    assert.equal(r.status, 201, r.text.slice(0, 200));
    otherProviderId = r.json.service_id;
    created.accounts.push(r.json.account.id);
    created.providers.push(otherProviderId);
    otherProviderToken = await login(phone, r.json.password);
    await call('PATCH', `/api/admin/providers/${otherProviderId}`, { token: admin, body: { status: 'published' } });

    // قراءة/تعديل خدمة الآخر
    const patchOther = await call('PATCH', `/api/provider/me`, {
      token: providerToken, body: { service_id: otherProviderId, title: 'محاولة تعديل' },
    });
    assert.equal(patchOther.status, 403, 'مزوّد ما يعدل بيانات مزوّد ثاني');
    const pricesOther = await call('GET', `/api/provider/prices?service_id=${otherProviderId}`, { token: providerToken });
    assert.equal(pricesOther.status, 403, 'ما يقرأ قائمة أسعار غيره');

    // provider لا يدخل لوحة الإدارة
    const adminAsProvider = await call('GET', '/api/admin/accounts', { token: providerToken });
    assert.equal(adminAsProvider.status, 403, 'المزوّد ما يدخل مسارات الإدارة');

    // customer لا يدخل لوحة المزوّد
    const providerAsCustomer = await call('GET', '/api/provider/me', { token: customer });
    assert.equal(providerAsCustomer.status, 403, 'العميل ما يدخل لوحة المزوّد');

    // owner ما يدخل لوحة المزوّد
    const providerAsOwner = await call('GET', '/api/provider/me', { token: owner });
    assert.equal(providerAsOwner.status, 403, 'صاحب الصالة ما يدخل لوحة المزوّد');
  });

  await t.test('ملف المزوّد وقائمة الأسعار', async () => {
    const upd = await call('PATCH', '/api/provider/me', {
      token: providerToken,
      body: { title: 'استوديو اختبار 1c', city: 'صنعاء', area: 'حدة', description: 'تصوير مناسبات', deposit_amount: 7000 },
    });
    assert.equal(upd.status, 200, upd.text.slice(0, 200));
    assert.equal(upd.json.provider.title, 'استوديو اختبار 1c');
    assert.equal(upd.json.provider.deposit_amount, 7000);

    // المزوّد ما يغيّر حالته بنفسه
    const selfStatus = await call('PATCH', '/api/provider/me', { token: providerToken, body: { status: 'hidden' } });
    assert.equal(selfStatus.status, 400, 'المزوّد ما يغيّر حالته — الطلب مرفوض');
    const still = await call('GET', '/api/provider/me', { token: providerToken });
    assert.equal(still.json.provider.status, 'published', 'حالة المزوّد بيد المدير فقط');

    const add = await call('POST', '/api/provider/prices', {
      token: providerToken, body: { title: 'باقة تصوير كاملة', price: 90000, unit: 'للباقة' },
    });
    assert.equal(add.status, 201);
    const add2 = await call('POST', '/api/provider/prices', {
      token: providerToken, body: { title: 'تصوير فوتوغرافي', price: 40000, unit: 'لليوم' },
    });
    assert.equal(add2.status, 201);
    const list = await call('GET', '/api/provider/prices', { token: providerToken });
    assert.equal(list.json.count, 2);
    const del = await call('DELETE', `/api/provider/prices/${add2.json.price.id}`, { token: providerToken });
    assert.equal(del.status, 200);
    const otherDel = await call('DELETE', `/api/provider/prices/${add.json.price.id}`, { token: otherProviderToken });
    assert.equal(otherDel.status, 403, 'مزوّد ثانٍ ما يحذف بند غيره');
  });

  await t.test('تقويم التوفر وطلبات الخدمة وآلة العربون', async () => {
    const date = new Date(Date.now() + 86400000 * 40).toISOString().slice(0, 10);
    const free = await call('GET', `/api/provider/dates?from=${date}&to=${date}`, { token: providerToken });
    assert.equal(free.status, 200);
    assert.equal(free.json.dates.length, 2, 'فترتان في اليوم');

    const block = await call('POST', '/api/provider/dates', {
      token: providerToken, body: { dates: [date], state: 'hold', slot: 'full' },
    });
    assert.equal(block.status, 200);

    const blocked = await call('POST', `/api/providers/${providerId}/requests`, {
      token: customer, body: { date, slot: 'evening', guests: 30 },
    });
    assert.equal(blocked.status, 409, 'يوم محظور → 409');

    const open = await call('POST', '/api/provider/dates', {
      token: providerToken, body: { dates: [date], state: 'available', slot: 'full' },
    });
    assert.equal(open.status, 200);

    const req = await call('POST', `/api/providers/${providerId}/requests`, {
      token: customer, body: { date, slot: 'evening', guests: 30, note: 'عرس عائلي' },
    });
    assert.equal(req.status, 201, req.text.slice(0, 200));
    const requestId = req.json.request.id;
    assert.equal(req.json.request.deposit_state, 'due', 'عربون مستحق عند الطلب');

    const dup = await call('POST', `/api/providers/${providerId}/requests`, {
      token: customer, body: { date, slot: 'evening' },
    });
    assert.equal(dup.status, 409, 'طلب مزدوج على نفس الفترة مرفوض');

    const confirmEarly = await call('PATCH', `/api/provider/requests/${requestId}`, {
      token: providerToken, body: { action: 'confirm' },
    });
    assert.equal(confirmEarly.status, 409, 'ما يتأكد قبل استلام العربون');

    const sent = await call('POST', `/api/requests/${requestId}/deposit`, {
      token: customer, body: { action: 'sent', ref: 'ONE-1C' },
    });
    assert.equal(sent.status, 200, sent.text.slice(0, 200));
    assert.equal(sent.json.request.deposit_state, 'sent');

    const customerPaid = await call('POST', `/api/requests/${requestId}/deposit`, {
      token: customer, body: { action: 'paid' },
    });
    assert.equal(customerPaid.status, 403, 'العميل ما يعتمد استلام العربون');

    const paid = await call('PATCH', `/api/provider/requests/${requestId}`, {
      token: providerToken, body: { action: 'deposit', deposit_state: 'paid' },
    });
    assert.equal(paid.status, 200);
    assert.equal(paid.json.request.deposit_state, 'paid');

    const confirm = await call('PATCH', `/api/provider/requests/${requestId}`, {
      token: providerToken, body: { action: 'confirm' },
    });
    assert.equal(confirm.status, 200, confirm.text.slice(0, 200));
    assert.equal(confirm.json.request.status, 'confirmed');

    const mine = await call('GET', '/api/provider/requests', { token: providerToken });
    assert.ok(mine.json.requests.some((r) => r.id === requestId), 'الطلب يظهر عند صاحبه');

    const otherView = await call('GET', '/api/provider/requests', { token: otherProviderToken });
    assert.equal(otherView.json.count, 0, 'مزوّد ثانٍ ما يشوف طلبات غيره');

    const otherAct = await call('PATCH', `/api/provider/requests/${requestId}`, {
      token: otherProviderToken, body: { action: 'reject', reason: 'محاولة' },
    });
    assert.equal(otherAct.status, 403, 'ما يتحكم بطلب غيره');

    // تذكير 7 أيام ويوم لطلب خدمة مؤكد
    const seven = new Date(new Date(date + 'T00:00:00Z').getTime() - 86400000 * 6).toISOString().slice(0, 10);
    const job = await call('POST', `/api/jobs/reminders?today=${seven}`, { headers: { 'x-job-token': JOB_TOKEN } });
    assert.equal(job.status, 200, job.text.slice(0, 200));
    const again = await call('POST', `/api/jobs/reminders?today=${seven}`, { headers: { 'x-job-token': JOB_TOKEN } });
    assert.equal(again.status, 200);
    assert.equal(again.json.created, 0, 'التذكير idempotent — ما يتكرر نفس اليوم');

    const noToken = await call('POST', '/api/jobs/reminders');
    assert.equal(noToken.status, 401, 'التذكيرات محمية بمفتاح');
  });

  await t.test('صور الصالات: base64 ومضغوطة ≤400KB، ومحمية بالملكية', async () => {
    const hall = await call('GET', '/api/halls?mine=1', { token: owner });
    assert.equal(hall.status, 200);
    const hallId = hall.json.halls[0].id;

    const upload = await call('POST', `/api/halls/${hallId}/photos`, {
      token: owner, body: { data_url: `data:image/jpeg;base64,${TINY_JPEG}` },
    });
    assert.equal(upload.status, 201, upload.text.slice(0, 200));
    const photoId = upload.json.photo.id;
    assert.ok(upload.json.photo.url.includes('/api/photos/'), 'الرابط من نقطة الصور');

    const img = await fetch(`${BASE}/api/photos/${photoId}`);
    assert.equal(img.status, 200);
    assert.match(img.headers.get('content-type'), /^image\//);
    assert.match(img.headers.get('cache-control') || '', /max-age=31536000/);
    const buf = Buffer.from(await img.arrayBuffer());
    assert.ok(buf.length > 0 && buf.length <= 400 * 1024, 'الصورة المخزّنة داخل الحد');

    // صورة كبيرة حقيقية (بكسل عشوائي) — لازم تنزل تحت 400KB أو تُرفض برسالة عربية واضحة
    let big = null;
    try {
      const sharp = require('sharp');
      big = await sharp({
        create: { width: 2400, height: 2400, channels: 3, noise: { type: 'gaussian', mean: 128, sigma: 45 } },
      }).jpeg({ quality: 100 }).toBuffer();
    } catch (_) { big = null; }
    if (big && big.length > 400 * 1024) {
      const bigRes = await call('POST', `/api/halls/${hallId}/photos`, {
        token: owner, body: { data_url: `data:image/jpeg;base64,${big.toString('base64')}` },
      });
      assert.ok([201, 413].includes(bigRes.status), `صورة ${Math.round(big.length / 1024)}KB: ${bigRes.status}`);
      if (bigRes.status === 201) {
        const stored = await fetch(bigRes.json.photo.url);
        const storedBuf = Buffer.from(await stored.arrayBuffer());
        assert.ok(storedBuf.length <= 400 * 1024, `بعد الضغط ≤ 400KB (صار ${Math.round(storedBuf.length / 1024)}KB)`);
        await call('DELETE', `/api/halls/${hallId}/photos/${bigRes.json.photo.id}`, { token: owner });
      } else {
        assert.match(bigRes.json.error, /400/, 'رسالة عربية تذكر الحد');
      }
    }

    // multipart
    const form = new FormData();
    form.append('photo', new Blob([Buffer.from(TINY_JPEG, 'base64')], { type: 'image/jpeg' }), 'p.jpg');
    const multi = await call('POST', `/api/halls/${hallId}/photos`, { token: owner, raw: form });
    assert.equal(multi.status, 201, `multipart: ${multi.text.slice(0, 200)}`);
    const multiId = multi.json.photo.id;

    // مزوّد ما يرفع على صالة ليست له
    const foreign = await call('POST', `/api/halls/${hallId}/photos`, {
      token: providerToken, body: { data_url: `data:image/jpeg;base64,${TINY_JPEG}` },
    });
    assert.equal(foreign.status, 403);
    const foreignDel = await call('DELETE', `/api/halls/${hallId}/photos/${photoId}`, { token: providerToken });
    assert.equal(foreignDel.status, 403);

    const cover = await call('PATCH', `/api/halls/${hallId}/photos/${multiId}/cover`, { token: owner });
    assert.equal(cover.status, 200);
    const order = await call('PATCH', `/api/halls/${hallId}/photos/reorder`, {
      token: owner, body: { order: [multiId, photoId] },
    });
    assert.equal(order.status, 200);
    assert.equal(order.json.photos[0].id, multiId, 'الترتيب محفوظ');

    const detail = await call('GET', `/api/halls/${hallId}`);
    assert.ok(detail.json.hall.gallery.length >= 2, 'معرض الصالة من جدول الصور');

    const del = await call('DELETE', `/api/halls/${hallId}/photos/${multiId}`, { token: owner });
    assert.equal(del.status, 200);
    await call('DELETE', `/api/halls/${hallId}/photos/${photoId}`, { token: owner });

    // صور المزوّد
    const pUpload = await call('POST', `/api/providers/${providerId}/photos`, {
      token: providerToken, body: { data_url: `data:image/jpeg;base64,${TINY_JPEG}` },
    });
    assert.equal(pUpload.status, 201, pUpload.text.slice(0, 200));
    const pDel = await call('DELETE', `/api/providers/${providerId}/photos/${pUpload.json.photo.id}`, { token: providerToken });
    assert.equal(pDel.status, 200);
  });

  await t.test('طلبات الانضمام: تقديم، متابعة، معلومات إضافية، قبول ورفض', async () => {
    const phone = '7774' + STAMP.slice(-5) + '1';
    const sub = await call('POST', '/api/applications', {
      body: {
        kind: 'hall', name: 'قاعة اختبار 1c', phone, city: 'صنعاء', area: 'حدة',
        category: 'أعراس', description: 'قاعة تجريبية للاختبار', photo: `data:image/jpeg;base64,${TINY_JPEG}`,
      },
    });
    assert.equal(sub.status, 201, sub.text.slice(0, 240));
    const ref = sub.json.application.ref;
    assert.ok(/^SH-[A-Z0-9]{6}$/.test(ref), `رقم متابعة واضح: ${ref}`);
    assert.ok(sub.json.application.photo_url, 'صورة الطلب محفوظة');

    const track = await call('GET', `/api/applications/status?phone=${phone}`);
    assert.equal(track.status, 200);
    assert.equal(track.json.count, 1);
    assert.equal(track.json.applications[0].status_text, 'قيد المراجعة');

    const listed = await call('GET', '/api/admin/applications?status=pending', { token: admin });
    assert.equal(listed.status, 200);
    const mine = listed.json.applications.find((a) => a.ref === ref);
    assert.ok(mine, 'الطلب يظهر في لوحة الإدارة');

    const info = await call('PATCH', `/api/admin/applications/${mine.id}`, {
      token: admin, body: { action: 'info', note: 'أرسل صور القاعة ورقم السجل' },
    });
    assert.equal(info.status, 200);
    const tracked = await call('GET', `/api/applications/status?phone=${phone}&ref=${ref}`);
    assert.equal(tracked.json.applications[0].status, 'info');
    assert.equal(tracked.json.applications[0].admin_note, 'أرسل صور القاعة ورقم السجل', 'ملاحظة الإدارة تظهر للمتقدم');

    const approve = await call('PATCH', `/api/admin/applications/${mine.id}`, { token: admin, body: { action: 'approve' } });
    assert.equal(approve.status, 200, approve.text.slice(0, 240));
    assert.ok(approve.json.password, 'كلمة المرور تُعرض مرة واحدة');
    assert.ok(approve.json.username, 'اسم المستخدم = الرقم');
    assert.ok(approve.json.hall_id, 'انشأت صالة باسم المالك الجديد');
    created.applications.push(mine.id);
    created.halls.push(approve.json.hall_id);
    created.accounts.push(approve.json.account.id);

    const newOwnerToken = await login(approve.json.username, approve.json.password);
    const myHalls = await call('GET', '/api/halls?mine=1', { token: newOwnerToken });
    assert.ok(myHalls.json.halls.some((h) => h.id === approve.json.hall_id), 'المالك الجديد يشوف صالته');
    const asOwnerAdmin = await call('GET', '/api/admin/providers', { token: newOwnerToken });
    assert.equal(asOwnerAdmin.status, 403, 'المالك الجديد ما يشوف مقدمي الخدمات');

    const again = await call('PATCH', `/api/admin/applications/${mine.id}`, { token: admin, body: { action: 'approve' } });
    assert.equal(again.status, 409, 'ما ينقبل مرتين');

    // رفض بسبب
    const phone2 = '7774' + STAMP.slice(-5) + '2';
    const sub2 = await call('POST', '/api/applications', {
      body: { kind: 'provider', name: 'مزوّد مرفوض', phone: phone2, city: 'صنعاء', area: 'حدة', category: 'ضيافة' },
    });
    assert.equal(sub2.status, 201);
    const list2 = await call('GET', '/api/admin/applications?status=pending', { token: admin });
    const mine2 = list2.json.applications.find((a) => a.ref === sub2.json.application.ref);
    const rejectNoReason = await call('PATCH', `/api/admin/applications/${mine2.id}`, { token: admin, body: { action: 'reject' } });
    assert.equal(rejectNoReason.status, 400, 'الرفض يحتاج سبباً');
    const reject = await call('PATCH', `/api/admin/applications/${mine2.id}`, {
      token: admin, body: { action: 'reject', reason: 'بيانات التواصل غير صحيحة' },
    });
    assert.equal(reject.status, 200);
    const track2 = await call('GET', `/api/applications/status?phone=${phone2}`);
    assert.equal(track2.json.applications[0].status, 'rejected');
    assert.equal(track2.json.applications[0].admin_note, 'بيانات التواصل غير صحيحة');
    created.applications.push(mine2.id);
  });

  await t.test('رسائل الدعم والملخص الإداري', async () => {
    const msg = await call('POST', '/api/support', {
      token: customer, body: { message: 'عندي سؤال عن الحجز' },
    });
    assert.equal(msg.status, 201);
    const list = await call('GET', '/api/admin/support', { token: admin });
    assert.equal(list.status, 200);
    assert.ok(list.json.messages.length >= 1);
    const reply = await call('PATCH', `/api/admin/support/${msg.json.message.id}`, {
      token: admin, body: { reply: 'حاضر، بنتواصل معك', status: 'replied' },
    });
    assert.equal(reply.status, 200);
    assert.equal(reply.json.message.status, 'replied');

    const overview = await call('GET', '/api/admin/overview', { token: admin });
    assert.equal(overview.status, 200);
    for (const key of ['halls_total', 'providers_total', 'customers', 'bookings_total', 'applications_total', 'packages_active', 'support_total']) {
      assert.equal(typeof overview.json.metrics[key], 'number', `المقياس ${key} موجود`);
    }
  });

  await t.test('تنظيف: حذف الحسابات والطلبات المؤقتة', async () => {
    for (const id of created.halls) {
      await call('DELETE', `/api/admin/halls/${id}`, { token: admin });
    }
    for (const id of created.providers) {
      await call('DELETE', `/api/admin/providers/${id}`, { token: admin });
    }
    for (const id of created.accounts) {
      const r = await call('DELETE', `/api/admin/accounts/${id}`, { token: admin });
      assert.ok([200, 400, 404].includes(r.status), `حذف حساب ${id}`);
    }
  });
});
