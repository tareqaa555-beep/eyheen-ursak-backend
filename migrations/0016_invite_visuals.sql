-- 0016: لوحة ألوان يختارها العميل + الآية + صورة الدعوة.
BEGIN;

ALTER TABLE invite_design
  ADD COLUMN IF NOT EXISTS palette text NOT NULL DEFAULT 'original',
  ADD COLUMN IF NOT EXISTS verse text NOT NULL DEFAULT 'auto';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'invite_design_verse_chk') THEN
    ALTER TABLE invite_design
      ADD CONSTRAINT invite_design_verse_chk CHECK (verse IN ('auto', 'full', 'short', 'none'));
  END IF;
END $$;

-- صورة الدعوة: صف واحد لكل دفتر، مقيّدة الحجم من الخادم.
CREATE TABLE IF NOT EXISTS invite_photo (
  notebook_id integer PRIMARY KEY REFERENCES notebooks(id) ON DELETE CASCADE,
  mime        text NOT NULL DEFAULT 'image/jpeg',
  bytes       bytea NOT NULL,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

COMMIT;
