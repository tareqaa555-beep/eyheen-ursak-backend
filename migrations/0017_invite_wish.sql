-- 0017: دفتر التهاني — تهنئة من سطر واحد لكل ضيف، لا تظهر لأحد قبل موافقة صاحب المناسبة.
BEGIN;

CREATE TABLE IF NOT EXISTS invite_wish (
  id          serial PRIMARY KEY,
  notebook_id integer NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
  guest_id    integer,
  name        text NOT NULL DEFAULT '',
  text        text NOT NULL,
  hidden      boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS invite_wish_nb_idx ON invite_wish (notebook_id, created_at DESC);

COMMIT;
