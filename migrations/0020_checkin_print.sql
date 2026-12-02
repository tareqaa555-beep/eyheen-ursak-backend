-- 0020: حضور بالاسم + سطر إحالة + قائمة مطابع شريكة (بلا دفع).
BEGIN;

ALTER TABLE guests
  ADD COLUMN IF NOT EXISTS attended_at  timestamptz,
  ADD COLUMN IF NOT EXISTS referred_by  text NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS guests_attended_idx ON guests (notebook_id, attended_at);

-- مطابع شريكة: تُضاف بموافقتها، والهاتف يبقى فاضي حتى توافق.
CREATE TABLE IF NOT EXISTS print_shop (
  id         serial PRIMARY KEY,
  name       text NOT NULL,
  area       text NOT NULL DEFAULT '',
  phone      text NOT NULL DEFAULT '',
  note       text NOT NULL DEFAULT '',
  active     boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMIT;
