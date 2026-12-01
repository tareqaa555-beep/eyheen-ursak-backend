-- فترتان في اليوم (صباحي/مسائي) + إحصاءات المشاهدات + رسوم حجز مقدمي الخدمات
-- 2026-12-01 — الدفعة الرابعة

-- ───────────────────────── 1) فترتا اليوم ─────────────────────────
-- slot: morning | evening | full
-- «full» يحجب الفترتين، والصباحي لا يمنع المسائي.

ALTER TABLE hall_dates ADD COLUMN IF NOT EXISTS slot text NOT NULL DEFAULT 'full';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'hall_dates_slot_check') THEN
    ALTER TABLE hall_dates ADD CONSTRAINT hall_dates_slot_check
      CHECK (slot IN ('morning', 'evening', 'full'));
  END IF;
END $$;

-- القيد القديم كان يوماً واحداً لكل صالة؛ صار لكل (صالة، يوم، فترة).
ALTER TABLE hall_dates DROP CONSTRAINT IF EXISTS hall_dates_hall_id_date_key;
CREATE UNIQUE INDEX IF NOT EXISTS hall_dates_hall_date_slot_unique
  ON hall_dates (hall_id, date, slot);

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS slot text NOT NULL DEFAULT 'full';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'bookings_slot_check') THEN
    ALTER TABLE bookings ADD CONSTRAINT bookings_slot_check
      CHECK (slot IN ('morning', 'evening', 'full'));
  END IF;
END $$;

-- الحجوزات القائمة تصير «يوم كامل» صراحةً.
UPDATE bookings SET slot = 'full' WHERE slot IS NULL;

-- حجز فعّال واحد لكل (صالة، يوم، فترة) بدل اليوم كله.
DROP INDEX IF EXISTS bookings_active_date_unique;
CREATE UNIQUE INDEX IF NOT EXISTS bookings_active_slot_unique
  ON bookings (hall_id, date, slot)
  WHERE status IN ('requested', 'confirmed');

CREATE INDEX IF NOT EXISTS bookings_slot_idx ON bookings (slot);

-- ───────────────────────── 2) مشاهدات الصالات ─────────────────────────

CREATE TABLE IF NOT EXISTS hall_views (
  id         serial PRIMARY KEY,
  hall_id    integer NOT NULL REFERENCES halls(id) ON DELETE CASCADE,
  day        date    NOT NULL,
  visitor    text    NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (hall_id, day, visitor)
);

CREATE INDEX IF NOT EXISTS hall_views_hall_day_idx ON hall_views (hall_id, day);

-- ───────────────────────── 3) مقدم الخدمات: رسوم حجز ─────────────────────────

ALTER TABLE services ADD COLUMN IF NOT EXISTS owner_id integer REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE services ADD COLUMN IF NOT EXISTS deposit_amount integer NOT NULL DEFAULT 0;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'services_deposit_amount_check') THEN
    ALTER TABLE services ADD CONSTRAINT services_deposit_amount_check CHECK (deposit_amount >= 0);
  END IF;
END $$;

-- ربط الخدمات التجريبية بصاحب الحساب المالك (رقم 777000111) حتى تظهر لوحة مقدم الخدمة.
UPDATE services
   SET owner_id = (SELECT id FROM users WHERE role = 'owner' ORDER BY id LIMIT 1)
 WHERE owner_id IS NULL;

-- رسوم حجز افتراضية = 10% من السعر بحد أدنى 5,000 وأقصى 25,000 ريال.
UPDATE services
   SET deposit_amount = LEAST(25000, GREATEST(5000, ROUND(price / 10.0)::int))
 WHERE deposit_amount = 0 AND price > 0;

CREATE TABLE IF NOT EXISTS service_requests (
  id             serial PRIMARY KEY,
  service_id     integer NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  customer_id    integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date           date NOT NULL,
  slot           text NOT NULL DEFAULT 'full',
  guests         integer,
  note           text,
  status         text NOT NULL DEFAULT 'requested'
                 CHECK (status IN ('requested', 'confirmed', 'rejected', 'cancelled')),
  price          integer,
  deposit_state  text NOT NULL DEFAULT 'none'
                 CHECK (deposit_state IN ('none', 'due', 'sent', 'paid', 'refunded')),
  deposit_amount integer NOT NULL DEFAULT 0,
  deposit_ref    text,
  deposit_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT service_requests_slot_check CHECK (slot IN ('morning', 'evening', 'full')),
  CONSTRAINT service_requests_deposit_check CHECK (deposit_amount >= 0)
);

CREATE INDEX IF NOT EXISTS service_requests_service_idx ON service_requests (service_id, date);
CREATE INDEX IF NOT EXISTS service_requests_customer_idx ON service_requests (customer_id, created_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS service_requests_active_slot_unique
  ON service_requests (service_id, date, slot)
  WHERE status IN ('requested', 'confirmed');

-- مشاهدات مقدمي الخدمات (نفس فكرة الصالات) — تُحسب عند فتح صفحة الخدمة.
CREATE TABLE IF NOT EXISTS service_views (
  id         serial PRIMARY KEY,
  service_id integer NOT NULL REFERENCES services(id) ON DELETE CASCADE,
  day        date    NOT NULL,
  visitor    text    NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (service_id, day, visitor)
);
