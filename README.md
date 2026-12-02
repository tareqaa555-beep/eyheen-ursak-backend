# ايحين عرسك؟ — الخادم

خادم Node/Express + Postgres لتطبيق **ايحين عرسك؟** (صالات الأعراس وخدمات المناسبات).
الواجهة على مستودع آخر (`eyheen-ursak`) وتتصل به عبر `api.js`.

## التشغيل محلياً

```bash
cp .env.example .env      # ثم عدّل DATABASE_URL و JWT_SECRET
npm install
npm run migrate           # ينشئ الجداول
npm run seed              # يزرع 20 صالة و12 خدمة وحسابات العرض
npm start
```

`npm start` يطبّق الترحيلات تلقائياً ثم يشغّل الخادم — وهكذا يعمل على Render بلا خطوة يدوية.

## متغيّرات البيئة

| المتغيّر | إلزامي | الوصف |
| --- | --- | --- |
| `DATABASE_URL` | نعم | رابط Postgres. على Render يُربط تلقائياً عند ربط القاعدة. |
| `JWT_SECRET` | نعم | سر توقيع الجلسات، 32 حرفاً عشوائياً على الأقل. تغييره يبطل كل الجلسات. |
| `PORT` | لا | يستخدمه Render تلقائياً. |
| `BCRYPT_ROUNDS` | لا | افتراضي 10. |
| `LOGIN_RATE_LIMIT` | لا | محاولات الدخول لكل رقم/جهاز في 15 دقيقة (افتراضي 8). |
| `REGISTER_RATE_LIMIT` | لا | تسجيلات لكل جهاز في الساعة (افتراضي 10). |
| `API_RATE_LIMIT` | لا | سقف عام لكل الطلبات في 15 دقيقة (افتراضي 900). |

## جدول قواعد البيانات

| الجدول | الأعمدة المهمة |
| --- | --- |
| `users` | `phone` (فريد)، `name`، `pin_hash` (bcrypt)، `role` (customer/owner/admin) |
| `halls` | `owner_id`، `name`، `city`، `area`، `capacity`، `price_from`، `cover_url`، `gallery_json`، `description`، `services_json`، `status` (draft/published)، `tag`، `type`، `rating`، `phone`، `visible` |
| `hall_dates` | `hall_id`، `date`، `state` (available/booked/hold) — فريد لكل (صالة، يوم) |
| `bookings` | `hall_id`، `customer_id`، `date`، `guests`، `note`، `status` (requested/confirmed/rejected/cancelled)، `pack`، `event_type`، `price`، `payment_status`، `notice` |
| `services` | `category`، `title`، `price`، `phone`، `city`، `description`، `image_url`، `unit` |
| `ratings` | `hall_id`، `user_id`، `stars` (1-5)، `comment` — تقييم واحد لكل مستخدم لكل صالة |

فهرس فريد جزئي `bookings_active_date_unique` يمنع حجزين فعّالين لنفس الصالة في نفس اليوم، حتى لو وصلا في اللحظة ذاتها.

## المسارات

| الطريقة | المسار | من |
| --- | --- | --- |
| POST | `/api/auth/register` | أي زائر — `{phone, name, pin, role?}` (role: customer أو owner) |
| POST | `/api/auth/login` | أي زائر — `{phone, pin}` (محدود المحاولات) |
| GET | `/api/auth/me` | مسجّل |
| GET | `/api/halls` | منشور فقط — فلاتر: `city`, `area`, `q`, `capacity`, `price`, `minPrice`, `maxPrice`, `date` · `mine=1` لصالاتي |
| GET | `/api/halls/:id` | منشور (أو صاحب الصالة/المدير) — مع التقييمات |
| POST | `/api/halls` | owner/admin — تُنشأ بحالة draft |
| PATCH | `/api/halls/:id` | مالك الصالة أو المدير |
| GET | `/api/halls/:id/dates` | عام — حالات المواعيد (الحجوزات الفعّالة + الحظر اليدوي) |
| POST | `/api/halls/:id/dates` | مالك الصالة — `{dates:[], state}` |
| POST | `/api/bookings` | مسجّل — `{hall_id, date, guests, note, pack, event_type}` → status requested |
| GET | `/api/bookings/mine` | مسجّل — `?as=owner` لحجوزات صالاتي |
| PATCH | `/api/bookings/:id` | المالك يؤكد/يرفض، العميل يلغي |
| POST | `/api/halls/:id/ratings` | مسجّل — `{stars, comment}` |
| GET | `/api/services` | عام — `category`, `city`, `q` |
| GET | `/api/offers` | عام — أفضل 8 صالات منشورة |
| GET | `/api/admin/summary` | admin |
| PATCH | `/api/admin/halls/:id` | admin — `{status, visible}` |
| PATCH | `/api/admin/users/:id` | admin — `{role}` |
| GET | `/api/admin/users` | admin — `q` |
| GET | `/api/health` | عام |

كل الأخطاء ترجع `{ "error": "نص عربي مفهوم" }` مع رمز HTTP مناسب (`401` للحاجة لتسجيل الدخول، `403` للصلاحية، `409` للتعارض، `429` للمحاولات الكثيرة).

## المصادقة

- رمز سري من 4 إلى 6 أرقام، مشفّر بـ bcrypt.
- جلسة JWT صالحة 7 أيام: `Authorization: Bearer <token>`.
- **لا رسائل SMS في هذه المرحلة**: ما فيه تحقق برسالة، والواجهة تقول هذا بصراحة.

## حسابات العرض بعد `npm run seed`

| الرقم | الدور | الرمز |
| --- | --- | --- |
| `777000000` | مدير المنصة | `1234` |
| `777000111` | مالك الصالات التجريبية | `1234` |
| `777000222` | عميل تجريبي | `1234` |

الرمز موحّد للمعاينة فقط ومكتوب في `scripts/seed.js`، ولا يظهر في واجهة التطبيق.

## تذاكر الدخول (QR) — `src/tickets.js`

للمناسبات التي عليها تحقق عند الباب (مؤتمر، معرض، تخرج… واختيارية للعرس).
صاحب المناسبة يفعّل التذاكر لدفتره، فيصير لكل ضيف تذكرة على رابطها العام،
ورموزها موقّعة من الخادم — بلا رقم هاتف ولا اسم داخل الرمز.

| الطريقة | المسار | من |
| --- | --- | --- |
| GET | `/api/tickets` | مسجّل — لوحة التذاكر لدفتره، أو `?notebook_id=` لمن يحق له المسح |
| GET | `/api/tickets/occasions` | صاحب صالة/مدير — مناسبات عليها تذاكر (لبوابة الشريك) |
| PATCH | `/api/tickets/settings` | صاحب المناسبة — `{enabled, notebook_id?}` (التفعيل يحتاج تاريخ مناسبة) |
| POST | `/api/tickets/scan` | مسجّل + صلاحية — `{token, notebook_id?}` |
| GET | `/api/tickets/attended.txt` | مسجّل + صلاحية — قائمة الحضور نصاً |
| GET | `/api/tickets/preview/:token` | عام — معاينة تذكرة للتشخيص |
| GET | `/t/:token` | عام — صفحة التذكرة (QR + تنزيل PNG)، تعمل بلا تسجيل دخول |
| GET | `/t/qr.js` | عام — مُرمِّز QR نفسه المستخدم في التطبيق |

**الرمز:** `MTK1.<base64url(payload)>.<base64url(hmac-sha256(payload حرف 16)>`،
و`payload = v1.<guest_id>.<notebook_id>.<exp>`. مفتاح التوقيع من `TICKET_SECRET`
وإلا `JWT_SECRET`. **الانتهاء:** آخر لحظة من اليوم التالي لتاريخ المناسبة بتوقيت
صنعاء (+03:00).

**قواعد المسح:** الرمز يتحقق محلياً (توقيع + انتهاء) ثم في القاعدة (الضيف داخل
نفس المناسبة، والتذاكر مفعّلة). التسجيل مرة واحدة عبر
`UPDATE guests SET attended_at = now() WHERE id = $1 AND attended_at IS NULL`،
فالمسح الثاني يرجع `409 {code:"repeat"}`. رمز مناسبة أخرى يرجع
`403 {code:"foreign"}`، وحساب بلا صلاحية `403 {code:"forbidden"}`. الصلاحية:
صاحب المناسبة، أو صاحب الصالة التي فيها المناسبة، أو المدير. كل محاولة — ناجحة
أو مرفوضة — تُسجَّل في `ticket_scans`.

**متغيّرات اختيارية:** `TICKET_SECRET`، `TICKET_SCAN_RATE_LIMIT` (افتراضي 600/15د)،
`TICKET_PAGE_RATE_LIMIT` (افتراضي 600/15د).
