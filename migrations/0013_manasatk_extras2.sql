-- «مناسباتك» — الدفعة الثانية من قائمة الميزات:
--   ٥) دفتر مناسبتك · ٦) حاسبة مناسبتك · ٧) دعوة الضيوف · ٨) بطاقة مناسبتي
--   ٩) إعلان مناسبتك · ١٠) مناسبات الخير
-- كل جدول idempotent حتى يعاد الترحيل بأمان.

-- ───────────────────────── ٥) دفتر مناسبتك ─────────────────────────
-- «الدفتر» هو سجل المناسبة نفسه: عنوان، نوع، تاريخ، مكان، ميزانية.
-- بقية الميزات (الدعوة، البطاقة، الإعلان) تتعلّق به، فيبقى لصاحبه فقط.
CREATE TABLE IF NOT EXISTS notebooks (
  id               serial PRIMARY KEY,
  customer_id      integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title            text NOT NULL DEFAULT 'مناسبتي',
  occasion         text NOT NULL DEFAULT 'عرس',
  event_date       date,
  slot             text NOT NULL DEFAULT 'full',
  hall_id          integer REFERENCES halls(id) ON DELETE SET NULL,
  venue_name       text,
  budget           integer NOT NULL DEFAULT 0,
  card_slug        text UNIQUE,
  card_enabled     boolean NOT NULL DEFAULT false,
  card_time_text   text,
  card_message     text,
  card_show_place  boolean NOT NULL DEFAULT true,
  is_active        boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notebooks_slot_check CHECK (slot IN ('morning', 'evening', 'full')),
  CONSTRAINT notebooks_budget_check CHECK (budget >= 0 AND budget <= 500000000)
);

CREATE INDEX IF NOT EXISTS notebooks_customer_idx ON notebooks (customer_id, created_at DESC);
-- دفتر واحد فعّال لكل عميل: يمنع تكرار الدفاتر لو تكرر النداء من جهازين.
CREATE UNIQUE INDEX IF NOT EXISTS notebooks_one_active ON notebooks (customer_id) WHERE is_active;

-- بنود الدفتر: يدوي، أو حجز مؤكد، أو عرض سعر محوَّل/معروض (يُربط تلقائياً).
CREATE TABLE IF NOT EXISTS notebook_items (
  id          serial PRIMARY KEY,
  notebook_id integer NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
  category    text NOT NULL DEFAULT 'أخرى',
  label       text NOT NULL,
  amount_est  integer NOT NULL DEFAULT 0,
  amount_paid integer NOT NULL DEFAULT 0,
  state       text NOT NULL DEFAULT 'planned',
  source      text NOT NULL DEFAULT 'manual',
  booking_id  integer REFERENCES bookings(id) ON DELETE CASCADE,
  quote_id    integer REFERENCES quotes(id) ON DELETE SET NULL,
  note        text,
  position    integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT notebook_items_amounts_check CHECK (amount_est >= 0 AND amount_paid >= 0),
  CONSTRAINT notebook_items_state_check CHECK (state IN ('planned', 'reserved', 'done', 'cancelled')),
  CONSTRAINT notebook_items_source_check CHECK (source IN ('manual', 'booking', 'quote'))
);

CREATE INDEX IF NOT EXISTS notebook_items_notebook_idx ON notebook_items (notebook_id, position, id);
CREATE UNIQUE INDEX IF NOT EXISTS notebook_items_one_booking ON notebook_items (notebook_id, booking_id) WHERE booking_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS notebook_items_one_quote ON notebook_items (notebook_id, quote_id) WHERE quote_id IS NOT NULL;

-- ───────────────────────── ٧) دعوة الضيوف ─────────────────────────
-- كل ضيف له رمز خاص: يفتح صفحته هو فقط، ويشوفها هو فقط — بلا أسماء أو ردود لغيره.
CREATE TABLE IF NOT EXISTS guests (
  id           serial PRIMARY KEY,
  notebook_id  integer NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
  name         text NOT NULL,
  phone        text NOT NULL,
  token        text NOT NULL UNIQUE,
  status       text NOT NULL DEFAULT 'pending',
  headcount    integer NOT NULL DEFAULT 1,
  note         text,
  replied_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT guests_status_check CHECK (status IN ('pending', 'confirmed', 'declined')),
  CONSTRAINT guests_headcount_check CHECK (headcount >= 0 AND headcount <= 50),
  UNIQUE (notebook_id, phone)
);

CREATE INDEX IF NOT EXISTS guests_notebook_idx ON guests (notebook_id, status);

-- ───────────────────────── ٩) إعلان مناسبتك ─────────────────────────
CREATE TABLE IF NOT EXISTS announcements (
  id          serial PRIMARY KEY,
  customer_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notebook_id integer REFERENCES notebooks(id) ON DELETE SET NULL,
  slug        text NOT NULL UNIQUE,
  headline    text NOT NULL,
  message     text,
  occasion    text NOT NULL DEFAULT 'عرس',
  event_date  date NOT NULL,
  venue_text  text,
  city        text,
  image       bytea,
  image_mime  text,
  status      text NOT NULL DEFAULT 'published',
  baraks      integer NOT NULL DEFAULT 0,
  views       integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT announcements_status_check CHECK (status IN ('published', 'hidden', 'expired'))
);

CREATE INDEX IF NOT EXISTS announcements_week_idx ON announcements (status, created_at DESC);
CREATE INDEX IF NOT EXISTS announcements_event_idx ON announcements (event_date);

-- «بارك» واحد لكل حساب لكل إعلان (ما يتضاعف بالتحديث).
CREATE TABLE IF NOT EXISTS announcement_baraks (
  id              serial PRIMARY KEY,
  announcement_id integer NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  user_id         integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (announcement_id, user_id)
);

-- ───────────────────────── ١٠) مناسبات الخير ─────────────────────────
-- الطلب يحمل بيانات مقدّم الطلب (زيارة ميدانية بموافقته)، والنشر العام مجهول الهوية تماماً:
-- لا اسم، لا رقم، لا صورة — مدينة ونوع مناسبة ونسبة تغطية فقط.
CREATE TABLE IF NOT EXISTS charity_cases (
  id             serial PRIMARY KEY,
  ref            text NOT NULL UNIQUE,
  applicant_id   integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  occasion       text NOT NULL DEFAULT 'عرس',
  title          text NOT NULL,
  public_title   text,
  story          text NOT NULL,
  city           text NOT NULL DEFAULT 'صنعاء',
  area           text,
  event_date     date,
  guests         integer,
  target_amount  integer NOT NULL,
  consent_visit  boolean NOT NULL DEFAULT false,
  status         text NOT NULL DEFAULT 'submitted',
  verifier_id    integer REFERENCES users(id) ON DELETE SET NULL,
  verify_notes   text,
  verified_at    timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT charity_cases_status_check CHECK (status IN ('submitted', 'verifying', 'approved', 'rejected', 'covered', 'closed')),
  CONSTRAINT charity_cases_target_check CHECK (target_amount > 0 AND target_amount <= 100000000),
  CONSTRAINT charity_cases_guests_check CHECK (guests IS NULL OR (guests > 0 AND guests <= 5000))
);

CREATE INDEX IF NOT EXISTS charity_cases_status_idx ON charity_cases (status, created_at DESC);
CREATE INDEX IF NOT EXISTS charity_cases_applicant_idx ON charity_cases (applicant_id, created_at DESC);

-- عرض مساعدة من صالة أو مزوّد: جزء من التكلفة أو كلها، ويُحسب في التغطية بعد قبول الإدارة.
CREATE TABLE IF NOT EXISTS charity_offers (
  id         serial PRIMARY KEY,
  case_id    integer NOT NULL REFERENCES charity_cases(id) ON DELETE CASCADE,
  owner_id   integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       text NOT NULL DEFAULT 'hall',
  hall_id    integer REFERENCES halls(id) ON DELETE SET NULL,
  service_id integer REFERENCES services(id) ON DELETE SET NULL,
  scope      text NOT NULL DEFAULT 'part',
  amount     integer NOT NULL DEFAULT 0,
  message    text,
  status     text NOT NULL DEFAULT 'offered',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT charity_offers_kind_check CHECK (kind IN ('hall', 'provider')),
  CONSTRAINT charity_offers_scope_check CHECK (scope IN ('part', 'full')),
  CONSTRAINT charity_offers_status_check CHECK (status IN ('offered', 'accepted', 'declined', 'withdrawn')),
  CONSTRAINT charity_offers_amount_check CHECK (amount >= 0),
  UNIQUE (case_id, owner_id)
);

CREATE INDEX IF NOT EXISTS charity_offers_case_idx ON charity_offers (case_id, status);

-- سجل التبرعات اليدوي (جيب / ون كاش / واتساب): يُسجّله المدير فقط بعد وصول المبلغ.
CREATE TABLE IF NOT EXISTS charity_donations (
  id          serial PRIMARY KEY,
  case_id     integer NOT NULL REFERENCES charity_cases(id) ON DELETE CASCADE,
  amount      integer NOT NULL,
  method      text NOT NULL DEFAULT 'jaib',
  reference   text,
  note        text,
  recorded_by integer REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT charity_donations_amount_check CHECK (amount > 0),
  CONSTRAINT charity_donations_method_check CHECK (method IN ('jaib', 'onecash', 'whatsapp', 'other'))
);

CREATE INDEX IF NOT EXISTS charity_donations_case_idx ON charity_donations (case_id, created_at DESC);

-- ───────────────────────── ٦) حاسبة مناسبتك ─────────────────────────
-- مدخلات مجهولة تماماً: لا حساب ولا رقم ولا IP — ضيوف/ميزانية/مساحة/نوع فقط،
-- لحساب متوسط ما يحتاجه الناس فعلاً وتحسين «تبدأ من».
CREATE TABLE IF NOT EXISTS calculator_events (
  id           serial PRIMARY KEY,
  guests       integer,
  budget       integer,
  area         text,
  occasion     text,
  halls_count  integer,
  estimate_min integer,
  estimate_max integer,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS calculator_events_created_idx ON calculator_events (created_at DESC);
