-- «مناسباتك» — متطلبات المناسبة المحفوظة مع الحجز
-- مصفوفة نصية من الحقول التي تخص نوع المناسبة (كوشة، شاشة، مسرح...)،
-- الافتراضي مصفوفة فارغة حتى تبقى كل الحجوزات القديمة صالحة.

ALTER TABLE bookings ADD COLUMN IF NOT EXISTS requirements_json TEXT NOT NULL DEFAULT '[]';
