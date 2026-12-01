-- «مناسباتك» — أرقام دخول محفوظة لأصحاب صالات بلا رقم حقيقي منشور.
-- هذه الأرقام (77709xxxxx) تُستخدم للدخول فقط، ولا تُعرض للعملاء ولا تفتح اتصال/واتساب.
-- أي رقم حقيقي يضعه الأدمن لاحقاً يمسح العلامة تلقائياً (الكود يضبطها حسب بادئة الرقم).

ALTER TABLE halls ADD COLUMN IF NOT EXISTS phone_is_reserved boolean NOT NULL DEFAULT false;

UPDATE halls SET phone_is_reserved = true
 WHERE phone LIKE '77709%'
   AND id IN (111, 113, 118, 119, 120, 121, 122, 127, 130);

CREATE INDEX IF NOT EXISTS halls_phone_reserved_idx ON halls (phone_is_reserved);
