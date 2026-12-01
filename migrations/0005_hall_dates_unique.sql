-- 0005: قيد فريد (hall_id, date) مضمون لجدول التواريخ حتى يعمل ON CONFLICT
DELETE FROM hall_dates a
      USING hall_dates b
      WHERE a.id > b.id AND a.hall_id = b.hall_id AND a.date = b.date;

CREATE UNIQUE INDEX IF NOT EXISTS hall_dates_hall_date_uniq ON hall_dates (hall_id, date);
