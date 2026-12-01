-- ايحين عرسك؟ — المخطط الأول
-- Postgres 14+ | كل الجداول idempotent حتى يعاد الترحيل بأمان.

CREATE TABLE IF NOT EXISTS users (
  id         SERIAL PRIMARY KEY,
  phone      TEXT UNIQUE NOT NULL,
  name       TEXT NOT NULL,
  pin_hash   TEXT NOT NULL,
  role       TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'owner', 'admin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS halls (
  id            SERIAL PRIMARY KEY,
  owner_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  name          TEXT NOT NULL,
  city          TEXT NOT NULL DEFAULT 'صنعاء',
  area          TEXT NOT NULL,
  capacity      INTEGER NOT NULL DEFAULT 150,
  price_from    INTEGER NOT NULL DEFAULT 100000,
  cover_url     TEXT,
  gallery_json  TEXT NOT NULL DEFAULT '[]',
  description   TEXT,
  services_json TEXT NOT NULL DEFAULT '[]',
  status        TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  tag           TEXT,
  type          TEXT NOT NULL DEFAULT 'أعراس',
  rating        NUMERIC(2, 1) NOT NULL DEFAULT 4.5,
  phone         TEXT,
  video_url     TEXT,
  visible       BOOLEAN NOT NULL DEFAULT true,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS halls_status_idx ON halls (status, visible);
CREATE INDEX IF NOT EXISTS halls_owner_idx ON halls (owner_id);
CREATE INDEX IF NOT EXISTS halls_area_idx ON halls (area);

CREATE TABLE IF NOT EXISTS hall_dates (
  id      SERIAL PRIMARY KEY,
  hall_id INTEGER NOT NULL REFERENCES halls(id) ON DELETE CASCADE,
  date    DATE NOT NULL,
  state   TEXT NOT NULL CHECK (state IN ('available', 'booked', 'hold')),
  UNIQUE (hall_id, date)
);

CREATE TABLE IF NOT EXISTS bookings (
  id             SERIAL PRIMARY KEY,
  hall_id        INTEGER NOT NULL REFERENCES halls(id) ON DELETE CASCADE,
  customer_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date           DATE NOT NULL,
  guests         INTEGER,
  note           TEXT,
  status         TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'confirmed', 'rejected', 'cancelled')),
  pack           TEXT,
  event_type     TEXT,
  price          INTEGER,
  payment_status TEXT,
  notice         TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS bookings_hall_date_idx ON bookings (hall_id, date);
CREATE INDEX IF NOT EXISTS bookings_customer_idx ON bookings (customer_id, created_at DESC);

-- حجز واحد فعّال لكل صالة في اليوم نفسه: يمنع الحجز المزدوج حتى لو وصل طلبان في اللحظة ذاتها.
CREATE UNIQUE INDEX IF NOT EXISTS bookings_active_date_unique
  ON bookings (hall_id, date)
  WHERE status IN ('requested', 'confirmed');

CREATE TABLE IF NOT EXISTS services (
  id          SERIAL PRIMARY KEY,
  category    TEXT NOT NULL,
  title       TEXT NOT NULL,
  price       INTEGER NOT NULL DEFAULT 0,
  phone       TEXT,
  city        TEXT NOT NULL DEFAULT 'صنعاء',
  description TEXT,
  image_url   TEXT,
  unit        TEXT,
  status      TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'hidden')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS services_category_idx ON services (category, status);

CREATE TABLE IF NOT EXISTS ratings (
  id         SERIAL PRIMARY KEY,
  hall_id    INTEGER NOT NULL REFERENCES halls(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  stars      INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
  comment    TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (hall_id, user_id)
);

CREATE INDEX IF NOT EXISTS ratings_hall_idx ON ratings (hall_id);
