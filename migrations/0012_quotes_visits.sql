-- «مناسباتك» — طلب عروض السعر + طلب المعاينة (الدفعة الأولى من قائمة الميزات)
-- كل جدول idempotent حتى يعاد الترحيل بأمان.

-- ─────────────────────── ١) اطلب عرض سعر ───────────────────────
-- طلب واحد = تاريخ/فترة واحدة + قائمة صالات (بلا حد أقصى) يطلب منها العميل سعراً.
-- صلاحية العرض 48 ساعة من الإنشاء، وبعدها ينقضي الطلب ولا يُقبل رد جديد.

CREATE TABLE IF NOT EXISTS quote_requests (
  id          serial PRIMARY KEY,
  code        text NOT NULL UNIQUE,
  customer_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  occasion    text NOT NULL DEFAULT 'عرس',
  event_date  date NOT NULL,
  slot        text NOT NULL DEFAULT 'full',
  guests      integer,
  budget      integer,
  note        text,
  status      text NOT NULL DEFAULT 'open',
  expires_at  timestamptz NOT NULL DEFAULT (now() + interval '48 hours'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT quote_requests_slot_check CHECK (slot IN ('morning', 'evening', 'full')),
  CONSTRAINT quote_requests_status_check CHECK (status IN ('open', 'booked', 'closed', 'expired')),
  CONSTRAINT quote_requests_budget_check CHECK (budget IS NULL OR budget >= 0),
  CONSTRAINT quote_requests_guests_check CHECK (guests IS NULL OR (guests > 0 AND guests <= 5000))
);

CREATE INDEX IF NOT EXISTS quote_requests_customer_idx ON quote_requests (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS quote_requests_expiry_idx ON quote_requests (status, expires_at);

-- سطر واحد لكل صالة في الطلب: يبدأ «بانتظار الرد»، ثم عرض سعر أو اعتذار أو تحويل لحجز.
CREATE TABLE IF NOT EXISTS quotes (
  id            serial PRIMARY KEY,
  request_id    integer NOT NULL REFERENCES quote_requests(id) ON DELETE CASCADE,
  hall_id       integer NOT NULL REFERENCES halls(id) ON DELETE CASCADE,
  owner_id      integer REFERENCES users(id) ON DELETE SET NULL,
  status        text NOT NULL DEFAULT 'pending',
  price         integer,
  message       text,
  booking_id    integer REFERENCES bookings(id) ON DELETE SET NULL,
  responded_at  timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT quotes_status_check CHECK (status IN ('pending', 'offered', 'declined', 'converted', 'expired')),
  CONSTRAINT quotes_price_check CHECK (price IS NULL OR (price >= 0 AND price <= 200000000)),
  UNIQUE (request_id, hall_id)
);

CREATE INDEX IF NOT EXISTS quotes_hall_idx ON quotes (hall_id, created_at DESC);
CREATE INDEX IF NOT EXISTS quotes_request_idx ON quotes (request_id);
CREATE INDEX IF NOT EXISTS quotes_owner_idx ON quotes (owner_id, status);

-- ─────────────────────── ٢) طلب معاينة ───────────────────────
-- حقول محفوظة من أول يوم حتى نقدر لاحقاً نحسب زيارات كل صالة ونسبة تحويلها لحجز.

CREATE TABLE IF NOT EXISTS visits (
  id                  serial PRIMARY KEY,
  code                text NOT NULL UNIQUE,
  hall_id             integer NOT NULL REFERENCES halls(id) ON DELETE CASCADE,
  customer_id         integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  visit_date          date NOT NULL,
  time_text           text,
  note                text,
  status              text NOT NULL DEFAULT 'requested',
  proposed_date       date,
  proposed_time       text,
  owner_reply         text,
  reminder_at         timestamptz,
  reminder_sent       boolean NOT NULL DEFAULT false,
  outcome             text,
  converted_booking_id integer REFERENCES bookings(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT visits_status_check CHECK (status IN ('requested', 'accepted', 'rescheduled', 'declined', 'done', 'cancelled')),
  CONSTRAINT visits_outcome_check CHECK (outcome IS NULL OR outcome IN ('visited', 'converted', 'no_show'))
);

-- سجل التذكيرات قبل المعاينة: صف لكل (زيارة، دور) حتى لا يتكرر التذكير لو تكرر تشغيل الوظيفة.
CREATE TABLE IF NOT EXISTS visit_reminders (
  id         serial PRIMARY KEY,
  visit_id   integer NOT NULL REFERENCES visits(id) ON DELETE CASCADE,
  role       text NOT NULL CHECK (role IN ('customer', 'owner')),
  user_id    integer REFERENCES users(id) ON DELETE SET NULL,
  phone      text,
  message    text NOT NULL,
  wa_link    text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at    timestamptz,
  UNIQUE (visit_id, role)
);

CREATE INDEX IF NOT EXISTS visits_hall_date_idx ON visits (hall_id, visit_date);
CREATE INDEX IF NOT EXISTS visits_customer_idx ON visits (customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS visits_reminder_idx ON visits (reminder_sent, reminder_at);
