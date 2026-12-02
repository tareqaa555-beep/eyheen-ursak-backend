-- تذاكر الدخول لكل المناسبات، ومفعّلة افتراضياً للمؤتمر والمعرض والتخرج.
-- الصفوف القديمة اللي ما حدّد لها صاحبها شيئاً (NULL) تاخذ الافتراضي حسب نوعها،
-- والصفوف اللي مفعّلة/موقوفة صراحةً (true/false) ما تتغيّر.
ALTER TABLE notebooks ALTER COLUMN tickets_enabled SET DEFAULT false;

UPDATE notebooks
   SET tickets_enabled = (occasion IN ('مؤتمر', 'معرض', 'تخرج'))
 WHERE tickets_enabled IS NULL;
