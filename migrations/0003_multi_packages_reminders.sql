-- طلب متعدد الصالات + الباقات + التذكيرات (2026-12-01)

-- 4) مجموعة طلبات: نفس التاريخ لعدة صالات، وأول تأكيد يلغي الباقي.
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS request_group_id text;
CREATE INDEX IF NOT EXISTS bookings_request_group_idx ON bookings (request_group_id);

-- 5) الباقات: صالة + إضافات بسعر إجمالي واحد.
CREATE TABLE IF NOT EXISTS packages (
  id              serial PRIMARY KEY,
  hall_id         integer NOT NULL REFERENCES halls(id) ON DELETE CASCADE,
  name            text    NOT NULL,
  description     text,
  total_price     integer NOT NULL DEFAULT 0,
  deposit_amount  integer,
  active          boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS package_items (
  id          serial PRIMARY KEY,
  package_id  integer NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  kind        text    NOT NULL,
  title       text    NOT NULL,
  price       integer NOT NULL DEFAULT 0,
  included    boolean NOT NULL DEFAULT true
);

CREATE INDEX IF NOT EXISTS packages_hall_idx ON packages (hall_id);
CREATE INDEX IF NOT EXISTS package_items_package_idx ON package_items (package_id);

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS package_id integer REFERENCES packages(id) ON DELETE SET NULL;

-- 6) التذكيرات: صف لكل (نوع، حجز، دور) — تكرار التشغيل ما يكرر الرسالة.
CREATE TABLE IF NOT EXISTS notifications (
  id          serial PRIMARY KEY,
  booking_id  integer NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  user_id     integer REFERENCES users(id) ON DELETE SET NULL,
  kind        text    NOT NULL,
  role        text    NOT NULL,
  phone       text,
  message     text    NOT NULL,
  wa_link     text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz,
  CONSTRAINT notifications_unique UNIQUE (kind, booking_id, role)
);

CREATE INDEX IF NOT EXISTS notifications_booking_idx ON notifications (booking_id);
