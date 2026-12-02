-- «مناسباتك» — ١٢) دعوة العميل الجاهزة فوق رابط الضيف — ٢٠٢٦-١٢-٠٢
-- أكثر العملاء عندهم دعوة مطبوعة أو تصميم جاهز. صاحب المناسبة يرفعها مرة واحدة فتصير
-- واجهة صفحته: /r/<token> (صفحة الضيف) و/c/<slug> (البطاقة) و/e/<slug> (الإعلان، باختياره).
--
-- الصورة تُخزَّن في جدول photos مثل صور الصالات والمزوّدين، وتُخدم من نفس المسار
-- GET /api/photos/:id (بلا مسار صور جديد). لذلك نحتاج نوعاً جديداً 'invitation' في القيد.
-- صف واحد لكل مناسبة: الفهرس الفريد الجزئي يمنع التكرار لو تكرر الرفع من جهازين،
-- والاستبدال يحذف الصف القديم ويكتب صفاً جديداً (معرّف جديد ⇒ رابط جديد بلا كاش قديم).

-- القيد القديم على النوع: نُسقط كل قيد يذكر kind (اسمه قد يختلف بين نسخ القاعدة) ثم نضع قيدنا.
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'photos'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) ILIKE '%kind%'
  LOOP
    EXECUTE format('ALTER TABLE photos DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE photos DROP CONSTRAINT IF EXISTS photos_kind_check;
ALTER TABLE photos ADD CONSTRAINT photos_kind_check
  CHECK (kind IN ('hall', 'provider', 'application', 'invitation'));

CREATE UNIQUE INDEX IF NOT EXISTS photos_one_invitation ON photos (kind, ref_id) WHERE kind = 'invitation';

-- اختيار صاحب المناسبة: تظهر دعوته في صفحة الإعلان العامة /e/<slug>؟ افتراضياً لا،
-- لأن تصميم الدعوة قد يكون فيه ما يخصّ العائلة أو تفاصيل لا تُنشر للعامة.
ALTER TABLE notebooks ADD COLUMN IF NOT EXISTS art_show_in_announcement boolean NOT NULL DEFAULT false;
