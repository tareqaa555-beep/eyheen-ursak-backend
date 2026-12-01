'use strict';
/**
 * نقطة تشغيل خادم ايحين عرسك؟.
 *   npm start   → يطبّق الترحيلات ثم يشغّل الخادم (هذا ما يستخدمه Render)
 *   npm run seed → يزرع الصالات التجريبية وحسابات العرض
 */
const { app } = require('./src/app');
const db = require('./src/db');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

process.on('unhandledRejection', (reason) => {
  console.error('[وعد مرفوض غير معالج]', reason instanceof Error ? reason.stack || reason.message : reason);
});

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('[إقلاع] DATABASE_URL غير مضبوط — الخادم يحتاج قاعدة Postgres.');
    process.exit(1);
  }
  await db.waitForDatabase();
  const server = app.listen(PORT, HOST, () => {
    console.log(`[إقلاع] ايحين عرسك؟ يعمل على المنفذ ${PORT}`);
  });

  const shutdown = (signal) => {
    console.log(`[إيقاف] إشارة ${signal}`);
    server.close(async () => {
      try { await db.pool.end(); } catch (_) { /* تجاهل */ }
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 8000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('[إقلاع] فشل تشغيل الخادم:', err.message);
  process.exit(1);
});
