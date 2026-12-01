-- الدفعة 1c — ثلاثة أدوار وثلاث لوحات، طلبات الانضمام، الصور في Postgres، رسائل الدعم
-- 2026-12-01

-- ───────────────────────── 1) الأدوار: مزوّد خدمة ─────────────────────────
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
  CHECK (role IN ('customer', 'owner', 'provider', 'admin'));

-- ───────────────────────── 2) مقدم الخدمة = صفّ في services ─────────────────────────
ALTER TABLE services ADD COLUMN IF NOT EXISTS area text;
ALTER TABLE services ADD COLUMN IF NOT EXISTS rating numeric(2,1) NOT NULL DEFAULT 0;
ALTER TABLE services ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE services ADD COLUMN IF NOT EXISTS gallery_count integer NOT NULL DEFAULT 0;

-- مزوّد جديد يبقى «قيد المراجعة» حتى يقبله المدير.
ALTER TABLE services DROP CONSTRAINT IF EXISTS services_status_check;
ALTER TABLE services ADD CONSTRAINT services_status_check
  CHECK (status IN ('pending', 'published', 'hidden', 'rejected'));

CREATE INDEX IF NOT EXISTS services_owner_idx ON services (owner_id);
CREATE INDEX IF NOT EXISTS services_status_city_idx ON services (status, city);

-- قائمة الأسعار (بنود يضيفها المزوّد).
CREATE TABLE IF NOT EXISTS provider_prices (
  id         serial PRIMARY KEY,
  service_id integer NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  title      text    NOT NULL,
  price      integer NOT NULL DEFAULT 0 CHECK (price >= 0),
  unit       text,
  position   integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS provider_prices_service_idx ON provider_prices (service_id, position, id);

-- تقويم التوفر بنفس فترات الصالة: morning | evening | full
CREATE TABLE IF NOT EXISTS provider_dates (
  id         serial PRIMARY KEY,
  service_id integer NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  date       date    NOT NULL,
  slot       text    NOT NULL DEFAULT 'full' CHECK (slot IN ('morning', 'evening', 'full')),
  state      text    NOT NULL DEFAULT 'available' CHECK (state IN ('available', 'hold', 'booked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (service_id, date, slot)
);

CREATE INDEX IF NOT EXISTS provider_dates_service_idx ON provider_dates (service_id, date);

-- تقييمات المزوّد + ردّ صاحب الخدمة.
CREATE TABLE IF NOT EXISTS service_ratings (
  id         serial PRIMARY KEY,
  service_id integer NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  user_id    integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  stars      integer NOT NULL CHECK (stars BETWEEN 1 AND 5),
  comment    text,
  reply      text,
  replied_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (service_id, user_id)
);

CREATE INDEX IF NOT EXISTS service_ratings_service_idx ON service_ratings (service_id);

-- ───────────────────────── 3) طلبات الانضمام داخل التطبيق ─────────────────────────
CREATE TABLE IF NOT EXISTS applications (
  id          serial PRIMARY KEY,
  kind        text NOT NULL CHECK (kind IN ('hall', 'provider')),
  ref         text NOT NULL UNIQUE,
  name        text NOT NULL,
  phone       text NOT NULL,
  city        text NOT NULL DEFAULT 'صنعاء',
  area        text,
  category    text,
  description text,
  photo_url   text,
  status      text NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending', 'info', 'approved', 'rejected')),
  admin_note  text,
  user_id     integer REFERENCES users(id) ON DELETE SET NULL,
  hall_id     integer REFERENCES halls(id) ON DELETE SET NULL,
  service_id  integer REFERENCES services(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS applications_status_idx ON applications (status, created_at DESC);
CREATE INDEX IF NOT EXISTS applications_phone_idx ON applications (phone);

-- ───────────────────────── 4) الصور: bytea في Postgres ─────────────────────────
CREATE TABLE IF NOT EXISTS photos (
  id         serial PRIMARY KEY,
  kind       text NOT NULL CHECK (kind IN ('hall', 'provider', 'application')),
  ref_id     integer,
  mime       text NOT NULL DEFAULT 'image/jpeg',
  bytes      bytea NOT NULL,
  position   integer NOT NULL DEFAULT 0,
  is_cover   boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS photos_ref_idx ON photos (kind, ref_id, position, id);
CREATE UNIQUE INDEX IF NOT EXISTS photos_cover_once ON photos (kind, ref_id) WHERE is_cover;

-- ترحيل صور الصالات القديمة (data URL) إلى الجدول الجديد حتى لا تضيع.
INSERT INTO photos (kind, ref_id, mime, bytes, position, is_cover, created_at)
SELECT 'hall',
       hall_id,
       COALESCE(substring(data_url from 'data:(image/[a-zA-Z0-9+.-]+);base64'), 'image/jpeg'),
       decode(split_part(data_url, ',', 2), 'base64'),
       position,
       is_cover,
       created_at
  FROM hall_photos
 WHERE data_url LIKE 'data:image/%'
   AND split_part(data_url, ',', 1) LIKE '%base64%'
   AND NOT EXISTS (
     SELECT 1 FROM photos p WHERE p.kind = 'hall' AND p.ref_id = hall_photos.hall_id
   );

-- ───────────────────────── 5) تذكيرات طلبات الخدمات ─────────────────────────
ALTER TABLE notifications ALTER COLUMN booking_id DROP NOT NULL;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS service_request_id integer
  REFERENCES service_requests(id) ON DELETE CASCADE;

CREATE UNIQUE INDEX IF NOT EXISTS notifications_service_request_unique
  ON notifications (kind, service_request_id, role)
  WHERE service_request_id IS NOT NULL;

-- ───────────────────────── 6) رسائل الدعم ─────────────────────────
CREATE TABLE IF NOT EXISTS support_messages (
  id         serial PRIMARY KEY,
  user_id    integer REFERENCES users(id) ON DELETE SET NULL,
  name       text,
  phone      text,
  message    text NOT NULL,
  status     text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'read', 'replied')),
  reply      text,
  created_at timestamptz NOT NULL DEFAULT now(),
  replied_at timestamptz
);

CREATE INDEX IF NOT EXISTS support_messages_status_idx ON support_messages (status, created_at DESC);
