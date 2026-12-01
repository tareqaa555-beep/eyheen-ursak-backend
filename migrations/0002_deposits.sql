-- عربون يدوي لكل صالة + تقويم توفر بنطاق تواريخ
-- 2026-12-01

ALTER TABLE halls ADD COLUMN IF NOT EXISTS deposit_amount integer NOT NULL DEFAULT 0;

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS deposit_state text NOT NULL DEFAULT 'none';
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS deposit_amount integer NOT NULL DEFAULT 0;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS deposit_ref text;
ALTER TABLE bookings ADD COLUMN IF NOT EXISTS deposit_at timestamptz;

-- حراسة على مستوى القاعدة: حالات العربون المعروفة فقط.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'bookings_deposit_state_check'
  ) THEN
    ALTER TABLE bookings ADD CONSTRAINT bookings_deposit_state_check
      CHECK (deposit_state IN ('none', 'due', 'sent', 'paid', 'refunded'));
  END IF;
END $$;

ALTER TABLE halls DROP CONSTRAINT IF EXISTS halls_deposit_amount_check;
ALTER TABLE halls ADD CONSTRAINT halls_deposit_amount_check CHECK (deposit_amount >= 0);

-- الصالات المزروعة: عربون افتراضي = ربع السعر (بحد أدنى 10,000 ريال).
UPDATE halls
   SET deposit_amount = GREATEST(10000, ROUND(price_from / 4.0)::int)
 WHERE deposit_amount = 0;

-- الحجوزات القائمة تورّث عربون صالتها.
UPDATE bookings b
   SET deposit_amount = h.deposit_amount,
       deposit_state = CASE WHEN h.deposit_amount > 0 THEN 'due' ELSE 'none' END,
       payment_status = CASE WHEN h.deposit_amount > 0 THEN 'بانتظار دفع العربون' ELSE 'بدون عربون' END
  FROM halls h
 WHERE h.id = b.hall_id AND b.deposit_amount = 0;

CREATE INDEX IF NOT EXISTS bookings_deposit_state_idx ON bookings (deposit_state);
