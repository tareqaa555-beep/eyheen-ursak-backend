-- «مناسباتك» — ١٢) الدعوة الممتازة: قالب مصمّم + تذكيرات تلقائية + تغذية ردود.
--
-- invite_design      : قالب الدعوة المختار، مفتاح التذكيرات، ومفتاح التذاكر (سجل واحد لكل دفتر).
-- guest_reminders    : تذكير مخزَّن لكل (ضيف، نوع) — القيد UNIQUE يمنع تكرار نفس التذكير أبداً.
-- invite_seen        : آخر وقت فتح فيه صاحب المناسبة تغذية الردود (لعدّاد غير المقروء).
--
-- كل النصوص في الدعوة تُرسم وقت العرض من invitation_settings + notebooks؛
-- لا نص داخل صورة، ولا عمود هنا يحمل نصاً ثابتاً من القالب.

CREATE TABLE IF NOT EXISTS invite_design (
  notebook_id       integer PRIMARY KEY REFERENCES notebooks(id) ON DELETE CASCADE,
  template          text NOT NULL DEFAULT 'auto',   -- auto | wedding | engagement | graduation | birthday | conference | expo
  reminders_enabled boolean NOT NULL DEFAULT true,
  tickets           boolean NOT NULL DEFAULT false, -- مناسبة بتذاكر دخول ⇒ تذكير ثانٍ يوم المناسبة
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS guest_reminders (
  id          serial PRIMARY KEY,
  notebook_id integer NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
  guest_id    integer NOT NULL REFERENCES guests(id) ON DELETE CASCADE,
  kind        text    NOT NULL,           -- pending_1d | ticket_4h
  event_date  date,
  message     text    NOT NULL,
  wa_link     text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  sent_at     timestamptz,
  CONSTRAINT guest_reminders_once UNIQUE (guest_id, kind)
);

CREATE INDEX IF NOT EXISTS guest_reminders_notebook_idx ON guest_reminders (notebook_id);

CREATE TABLE IF NOT EXISTS invite_seen (
  notebook_id integer PRIMARY KEY REFERENCES notebooks(id) ON DELETE CASCADE,
  seen_at     timestamptz NOT NULL DEFAULT now()
);
