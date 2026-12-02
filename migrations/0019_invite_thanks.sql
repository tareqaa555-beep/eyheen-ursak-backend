-- 0019: «الدعوة تنقلب شكراً» — صفحة شكر بعد يوم المناسبة، مع عدّاد فتحات.
BEGIN;

ALTER TABLE invite_design
  ADD COLUMN IF NOT EXISTS thanks_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS thanks_text    text NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS thanks_views   integer NOT NULL DEFAULT 0;

COMMIT;
