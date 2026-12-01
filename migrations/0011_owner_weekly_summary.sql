-- «مناسباتك» — ملخص الأسبوع لصاحب كل صالة.
-- النص يُبنى على الخادم مرة كل أسبوع (وظيفة /api/jobs/weekly-summary) ويُخزَّن هنا،
-- فتقدر البوابة تعرضه ككرت جاهز للإرسال، ولما نوصل لواتساب بزنس API ينبعت من نفس السجل.

CREATE TABLE IF NOT EXISTS owner_weekly_summary (
  id          SERIAL PRIMARY KEY,
  hall_id     INTEGER NOT NULL REFERENCES halls(id) ON DELETE CASCADE,
  owner_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  week_start  DATE NOT NULL,
  text        TEXT NOT NULL,
  mode        TEXT NOT NULL DEFAULT 'panel',
  stats       TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (hall_id, week_start)
);

CREATE INDEX IF NOT EXISTS owner_weekly_summary_hall_idx ON owner_weekly_summary (hall_id, week_start DESC);
