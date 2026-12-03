-- صورة صفحة الشكر: صورة واحدة لكل دفتر تظهر بعد يوم المناسبة
CREATE TABLE IF NOT EXISTS invite_thanks_photo (
  notebook_id BIGINT PRIMARY KEY REFERENCES notebooks(id) ON DELETE CASCADE,
  mime TEXT NOT NULL,
  bytes BYTEA NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
