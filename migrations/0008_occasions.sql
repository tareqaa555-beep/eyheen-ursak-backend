-- «مناسباتك» — نوع المناسبة للصالات والحجوزات
-- القيم المسموحة: عرس، خطوبة، تخرج، عيد ميلاد، مؤتمر، معرض (ولا شيء غيرها).
-- الافتراضي «عرس» حتى تبقى كل الصفوف القديمة صالحة ولا ينكسر أي عميل قديم.

ALTER TABLE halls ADD COLUMN IF NOT EXISTS occasion text NOT NULL DEFAULT 'عرس';
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS occasion text NOT NULL DEFAULT 'عرس';

ALTER TABLE halls DROP CONSTRAINT IF EXISTS halls_occasion_check;
ALTER TABLE halls ADD CONSTRAINT halls_occasion_check
  CHECK (occasion IN ('عرس', 'خطوبة', 'تخرج', 'عيد ميلاد', 'مؤتمر', 'معرض'));

ALTER TABLE bookings DROP CONSTRAINT IF EXISTS bookings_occasion_check;
ALTER TABLE bookings ADD CONSTRAINT bookings_occasion_check
  CHECK (occasion IN ('عرس', 'خطوبة', 'تخرج', 'عيد ميلاد', 'مؤتمر', 'معرض'));

-- ترحيل لطيف: الحجوزات القديمة التي كان نوعها مكتوباً في event_type تأخذ نفس النوع،
-- وما عداها يبقى على الافتراضي «عرس».
UPDATE bookings SET occasion = event_type
  WHERE occasion = 'عرس' AND event_type IN ('خطوبة', 'تخرج', 'عيد ميلاد', 'مؤتمر', 'معرض');

CREATE INDEX IF NOT EXISTS halls_occasion_idx ON halls (occasion);
CREATE INDEX IF NOT EXISTS bookings_occasion_idx ON bookings (occasion);
