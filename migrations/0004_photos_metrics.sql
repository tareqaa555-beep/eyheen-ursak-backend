-- 0004: صور حقيقية للصالات (data URL في Postgres) + عدّاد مشاهدات
ALTER TABLE halls ADD COLUMN IF NOT EXISTS views integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS hall_photos (
  id serial PRIMARY KEY,
  hall_id integer NOT NULL REFERENCES halls(id) ON DELETE CASCADE,
  data_url text NOT NULL,
  position integer NOT NULL DEFAULT 0,
  is_cover boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS hall_photos_hall_idx ON hall_photos (hall_id, position, id);
CREATE UNIQUE INDEX IF NOT EXISTS hall_photos_cover_once ON hall_photos (hall_id) WHERE is_cover;
