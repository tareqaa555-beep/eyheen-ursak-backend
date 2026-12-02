-- 0018: رسالة صوتية اختيارية من صاحب المناسبة (≤30 ثانية) تظهر في صفحة الضيف بلا تشغيل تلقائي.
BEGIN;

CREATE TABLE IF NOT EXISTS invite_voice (
  notebook_id integer PRIMARY KEY REFERENCES notebooks(id) ON DELETE CASCADE,
  mime        text NOT NULL DEFAULT 'audio/webm',
  bytes       bytea NOT NULL,
  secs        integer NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

COMMIT;
