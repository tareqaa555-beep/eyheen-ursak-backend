-- 0007: ربط طلبات الخدمة بطلب الصالة الواحد (نفس المناسبة)
ALTER TABLE service_requests ADD COLUMN IF NOT EXISTS request_group_id text;
CREATE INDEX IF NOT EXISTS service_requests_group_idx ON service_requests (request_group_id);
