-- 0022: صورة الآية بخط الثلث (PNG شفاف) — تظهر أعلى الكرت بدل الآية المكتوبة.
BEGIN;

CREATE TABLE IF NOT EXISTS invite_verse_image (
  notebook_id integer PRIMARY KEY REFERENCES notebooks(id) ON DELETE CASCADE,
  mime        text NOT NULL DEFAULT 'image/png',
  bytes       bytea NOT NULL,
  width       integer NOT NULL DEFAULT 0,
  height      integer NOT NULL DEFAULT 0,
  updated_at  timestamptz NOT NULL DEFAULT now()
);

COMMIT;
