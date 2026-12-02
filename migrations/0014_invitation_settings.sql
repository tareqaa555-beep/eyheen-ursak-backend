-- «مناسباتك» — ١١) بيانات الدعوة (سجل واحد لكل مناسبة)
-- شاشة «دعوة الضيوف» فيها بطاقة «بيانات الدعوة»: اسم المناسبة أو الجهة، التاريخ، الوقت،
-- المكان، وسطر ترحيبي حر. تُحفظ مرة لكل مناسبة، وكل نص دعوة (واتساب/رسالة) وصفحة رابط
-- الضيف (/r/<token>) تُبنى من هذه القيم.
-- سجل واحد لكل دفتر (مناسبة): القيد UNIQUE على notebook_id يمنع التكرار، والكتابة upsert.

CREATE TABLE IF NOT EXISTS invitation_settings (
  id            serial PRIMARY KEY,
  notebook_id   integer NOT NULL UNIQUE REFERENCES notebooks(id) ON DELETE CASCADE,
  occasion_name text NOT NULL,
  date_text     text,
  time_text     text,
  place         text,
  welcome       text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
