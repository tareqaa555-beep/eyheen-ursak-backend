#!/usr/bin/env node
'use strict';
/**
 * زرع البيانات التجريبية — نفس الصالات التي كانت الواجهة تعرضها محلياً،
 * حتى لا يفتح التطبيق فارغاً على أول تحميل.
 *
 *   npm run seed
 *
 * حسابات العرض (كلها برمز 1234):
 *   777000000  إدارة المنصة        (admin)
 *   777000111  صاحب الصالات        (owner) — يملك كل الصالات المزروعة
 *   777000222  عميل تجريبي         (customer)
 * لا رسائل SMS في هذه المرحلة؛ الرمز يُغيّر لاحقاً من لوحة الإدارة.
 */
const db = require('../src/db');
const auth = require('../src/auth');

const IMG_IDS = [
  'photo-1519167758481-83f550bb49b3',
  'photo-1464366400600-7168b8af9bc3',
  'photo-1519741497674-611481863552',
  'photo-1511795409834-ef04bbd61622',
  'photo-1507504031003-b417219a0fde',
];
const img = (i) => `https://images.unsplash.com/${IMG_IDS[i % IMG_IDS.length]}?auto=format&fit=crop&w=1000&q=85`;

// [الاسم، المنطقة، السعة، السعر، التقييم، النوع]
const HALLS = [
  ['قاعة النخبة', 'الحصبة', 400, 150000, 4.9, 'أعراس'],
  ['صالة الفرحة', 'حدة', 500, 180000, 4.8, 'أعراس'],
  ['قاعة التاج', 'الستين', 300, 130000, 4.7, 'أعراس'],
  ['قصر الياسمين', 'شميلة', 600, 220000, 4.9, 'أعراس'],
  ['قاعة ليالي', 'الزبيري', 250, 110000, 4.6, 'عائلية'],
  ['مركز ألوان للمناسبات', 'الحصبة', 180, 90000, 4.5, 'اجتماعات'],
  ['قاعة ليان', 'حدة', 220, 95000, 4.6, 'أعراس'],
  ['قصر الماسة', 'الستين', 450, 190000, 4.8, 'أعراس'],
  ['قاعة روز', 'الحصبة', 280, 125000, 4.7, 'أعراس'],
  ['ليالي صنعاء', 'شميلة', 350, 145000, 4.6, 'أعراس'],
  ['قاعة السعادة', 'حدة', 300, 120000, 4.5, 'عائلية'],
  ['قصر الشموخ', 'الزبيري', 550, 210000, 4.9, 'أعراس'],
  ['قاعة اللؤلؤة', 'الجراف', 260, 115000, 4.4, 'أعراس'],
  ['قاعة المودة', 'التحرير', 200, 100000, 4.5, 'عائلية'],
  ['قصر الريان', 'شعوب', 500, 200000, 4.8, 'أعراس'],
  ['قاعة النور', 'بيت بوس', 320, 140000, 4.6, 'أعراس'],
  ['قاعة الفردوس', 'حدة', 400, 165000, 4.7, 'أعراس'],
  ['قاعة الأحلام', 'الحصبة', 240, 105000, 4.5, 'عائلية'],
  ['قصر السلطانة', 'الستين', 600, 230000, 4.9, 'أعراس'],
  ['قاعة الود', 'شميلة', 210, 98000, 4.4, 'عائلية'],
];

const SERVICES = [
  ['وجبات وضيافة', 'مذاق الضيافة للمناسبات', 4500, 'للفرد', 'حدة', 'photo-1555244162-803834f70033', 'وجبات وبوفيهات للمناسبات وخيارات متنوعة حسب عدد الضيوف.'],
  ['وجبات وضيافة', 'مطابخ الوليمة', 3500, 'للفرد', 'الحصبة', 'photo-1555939594-58d7cb561ad1', 'تجهيز وجبات الأعراس والولائم والذبائح حسب الطلب.'],
  ['مصورون', 'عدسة فرح للتصوير', 80000, 'للباقة', 'الستين', 'photo-1516035069371-29a1b244cc32', 'تصوير فوتوغرافي وفيديو وتوثيق أجمل لحظات المناسبة.'],
  ['مصورون', 'استوديو ليلة العمر', 120000, 'للباقة', 'حدة', 'photo-1492691527719-9d1e07e534b4', 'تغطية كاملة للمناسبات مع تسليم رقمي للأعمال.'],
  ['فنانون ومنشدون', 'فرقة البهجة الإنشادية', 150000, 'للمناسبة', 'الحصبة', 'photo-1501386761578-eac5c94b800a', 'فقرات إنشادية وترحيبية للمناسبات العائلية والأعراس.'],
  ['فنانون ومنشدون', 'منشد المناسبات', 90000, 'للمناسبة', 'الستين', 'photo-1516280440614-37939bbacd81', 'أناشيد وفقرات صوتية للمناسبات وفق طلب العميل.'],
  ['مياه ومشروبات', 'مياه النقاء للتوريد', 250, 'للكرتون', 'شميلة', 'photo-1523362628745-0c100150b504', 'توفير مياه الشرب للمناسبات مع خدمة التوصيل.'],
  ['مياه ومشروبات', 'مياه الصفاء', 300, 'للكرتون', 'الحصبة', 'photo-1548839140-29a749e1cf4d', 'توريد مياه ومشروبات باردة للمناسبات والفعاليات.'],
  ['تأجير سيارات', 'أسطول الزفاف للسيارات', 70000, 'لليوم', 'حدة', 'photo-1503376780353-7e6692767b70', 'تأجير سيارات للمناسبات مع سائق وخيارات متعددة.'],
  ['تأجير سيارات', 'سيارات النخبة', 95000, 'لليوم', 'الستين', 'photo-1492144534655-ae79c964c9d7', 'سيارات حديثة وفاخرة للتنقل في يوم المناسبة.'],
  ['دي جي وصوتيات', 'دي جي ليلة فرح', 85000, 'للمناسبة', 'حدة', 'photo-1470229722913-7c0e2dbbafd3', 'تجهيز صوتيات ودي جي للأعراس مع قوائم موسيقية متنوعة.'],
  ['دي جي وصوتيات', 'صوت الفرح للصوتيات', 110000, 'للمناسبة', 'الحصبة', 'photo-1506157786151-b8491531f063', 'أنظمة صوت وإضاءة وتجهيز منصة للمناسبات بمختلف أحجامها.'],
];

const FEATURES = {
  'الحصبة': ['مواقف سيارات', 'تكييف مركزي', 'خدمات ضيافة', 'منصة عرسان', 'نظام صوت وإضاءة'],
  'حدة': ['مواقف سيارات', 'تكييف', 'ديكور', 'غرفة تجهيز', 'نظام صوت'],
  'الستين': ['تكييف', 'ديكور', 'صوتيات', 'مواقف قريبة'],
  'شميلة': ['مواقف واسعة', 'تكييف مركزي', 'ضيافة', 'منصة', 'إضاءة احترافية'],
  'الزبيري': ['تكييف', 'ضيافة', 'ديكور بسيط'],
  'اجتماعات': ['شاشة عرض', 'تكييف', 'صوتيات', 'ضيافة'],
};

async function upsertUser(phone, name, role) {
  const existing = await db.get('SELECT id, role FROM users WHERE phone = $1', [phone]);
  if (existing) return { id: existing.id, created: false };
  const pinHash = await auth.hashPin('1234');
  const row = await db.get(
    `INSERT INTO users (phone, name, pin_hash, role) VALUES ($1,$2,$3,$4)
     ON CONFLICT (phone) DO NOTHING RETURNING id`,
    [phone, name, pinHash, role]
  );
  return { id: row ? row.id : existing ? existing.id : null, created: Boolean(row) };
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('[زرع] DATABASE_URL غير مضبوط.');
    process.exit(1);
  }
  await db.waitForDatabase();

  const admin = await upsertUser('777000000', 'إدارة منصة ايحين عرسك', 'admin');
  const owner = await upsertUser('777000111', 'أبو محمد – صاحب الصالات', 'owner');
  const customer = await upsertUser('777000222', 'عميل تجريبي', 'customer');
  console.log(`[زرع] الحسابات: admin=${admin.id} owner=${owner.id} customer=${customer.id}`);

  const { count: hallCount } = await db.get('SELECT COUNT(*)::int AS count FROM halls');
  if (hallCount === 0) {
    for (let i = 0; i < HALLS.length; i += 1) {
      const [name, area, capacity, price, rating, type] = HALLS[i];
      const features = FEATURES[type === 'اجتماعات' ? 'اجتماعات' : area] || ['تكييف', 'ضيافة', 'ديكور'];
      const tag = i === 0 ? 'الأكثر طلباً' : i % 3 === 0 ? 'عرض خاص' : 'متاحة للحجز';
      await db.query(
        `INSERT INTO halls (owner_id, name, city, area, capacity, price_from, cover_url, gallery_json,
                            description, services_json, status, tag, type, rating, phone, visible)
         VALUES ($1,$2,'صنعاء',$3,$4,$5,$6,$7,$8,$9,'published',$10,$11,$12,$13,true)`,
        [
          owner.id, name, area, capacity, price, img(i),
          JSON.stringify([img(i), img(i + 1), img(i + 2)]),
          i === 0
            ? 'قاعة أنيقة بتصميم راقٍ ومساحة مناسبة للمناسبات الكبيرة، مع تجهيزات وخدمات تساعد على إقامة ليلة مميزة.'
            : `صالة ${name} في ${area}، مساحة مناسبة للمناسبات مع تجهيزات وخدمات تساعدك على ترتيب ليلتك.`,
          JSON.stringify(features),
          tag, type, rating, '777000111',
        ]
      );
    }
    console.log(`[زرع] تمت إضافة ${HALLS.length} صالة منشورة باسم المالك ${owner.id}.`);
  } else {
    console.log(`[زرع] الصالات موجودة من قبل (${hallCount}) — ما لم نضف شيئاً.`);
  }

  const { count: serviceCount } = await db.get('SELECT COUNT(*)::int AS count FROM services');
  if (serviceCount === 0) {
    for (const [category, title, price, unit, city, photo, description] of SERVICES) {
      await db.query(
        `INSERT INTO services (category, title, price, phone, city, description, image_url, unit, owner_id, deposit_amount)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          category, title, price, '777000333', city, description,
          `https://images.unsplash.com/${photo}?auto=format&fit=crop&w=900&q=80`, unit,
          owner.id,
          Math.min(25000, Math.max(5000, Math.round(price / 10))),
        ]
      );
    }
    console.log(`[زرع] تمت إضافة ${SERVICES.length} خدمة (city = صنعاء).`);
  } else {
    console.log(`[زرع] الخدمات موجودة من قبل (${serviceCount}).`);
  }

  const summary = await db.get(`
    SELECT (SELECT COUNT(*)::int FROM users) AS users,
           (SELECT COUNT(*)::int FROM halls) AS halls,
           (SELECT COUNT(*)::int FROM services) AS services
  `);
  console.log('[زرع] النتيجة:', JSON.stringify(summary));
  console.log('[زرع] حسابات العرض: 777000000 (مدير) · 777000111 (مالك) · 777000222 (عميل) — الرمز 1234');
  await db.pool.end();
}

main().catch((err) => {
  console.error('[زرع] فشل:', err.message);
  process.exit(1);
});
