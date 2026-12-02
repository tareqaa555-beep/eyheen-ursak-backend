-- «مناسباتك» — تذاكر الدخول (QR) للمناسبات التي عليها تحقق عند الباب
--   مؤتمر، معرض، تخرج… واختيارية للعرس.
-- كل شيء idempotent حتى يعاد الترحيل بأمان.

-- ١) مفتاح تشغيل التذاكر لكل دفتر (مناسبة) على حدة.
ALTER TABLE notebooks ADD COLUMN IF NOT EXISTS tickets_enabled boolean NOT NULL DEFAULT false;

-- وقت الحضور: NULL يعني ما وصل، وأي قيمة تعني مسح ناجح واحد فقط.
ALTER TABLE guests ADD COLUMN IF NOT EXISTS attended_at timestamptz;
ALTER TABLE guests ADD COLUMN IF NOT EXISTS attended_by integer REFERENCES users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS guests_attended_idx ON guests (notebook_id, attended_at);

-- ٢) سجل المسح: كل محاولة تُسجَّل بنتيجتها، حتى تظهر «آخر عمليات المسح»
--    ويعرف صاحب المناسبة من حاول مسح تذكرة ليست له.
CREATE TABLE IF NOT EXISTS ticket_scans (
  id          serial PRIMARY KEY,
  notebook_id integer NOT NULL REFERENCES notebooks(id) ON DELETE CASCADE,
  guest_id    integer REFERENCES guests(id) ON DELETE SET NULL,
  scanner_id  integer REFERENCES users(id) ON DELETE SET NULL,
  result      text NOT NULL,
  token_hint  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ticket_scans_result_check CHECK (result IN ('ok', 'repeat', 'expired', 'invalid', 'foreign', 'forbidden', 'disabled'))
);

CREATE INDEX IF NOT EXISTS ticket_scans_notebook_idx ON ticket_scans (notebook_id, created_at DESC);
CREATE INDEX IF NOT EXISTS ticket_scans_ok_idx ON ticket_scans (notebook_id, created_at DESC) WHERE result = 'ok';
