#!/bin/bash
# يعيد قاعدة الاختبار لحالة نظيفة ويعيد تشغيل الخادم بالكود الحالي
set -e
kill "$(cat /tmp/be.pid 2>/dev/null)" 2>/dev/null || true
sleep 2
(cd /tmp && su postgres -c "dropdb --if-exists eyheen; createdb eyheen")
export DATABASE_URL="postgres://postgres:eyhtest@127.0.0.1:5432/eyheen"
export JWT_SECRET="test_secret_0123456789abcdef"
export JOB_TOKEN="d1c56c3a4301497f0a0319f14e0dc3100bceb37a"
export PORT=3000
node scripts/migrate.js >/dev/null
node scripts/seed.js >/dev/null
nohup node server.js > /tmp/be.log 2>&1 &
echo $! > /tmp/be.pid
sleep 6
T=$(curl -s -X POST localhost:3000/api/auth/login -H 'Content-Type: application/json' -d '{"phone":"777000000","pin":"1234"}' | jq -r .token)
for b in '{"phone":"777333001","name":"عميل أ","role":"customer","pin":"4321"}' '{"phone":"777333002","name":"عميل ب","role":"customer","pin":"1357"}' '{"phone":"777444111","name":"مزود تجريبي","role":"provider","pin":"1234","service_id":1}'; do
  curl -s -X POST localhost:3000/api/admin/accounts -H "Authorization: Bearer $T" -H 'Content-Type: application/json' -d "$b" > /dev/null
done
echo "reset done: $(curl -s localhost:3000/api/health)"
