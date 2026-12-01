#!/usr/bin/env node
'use strict';
/**
 * تطبيق ملفات migrations/*.sql بالترتيب، مرة واحدة لكل ملف (جدول schema_migrations).
 * يُشغَّل تلقائياً مع npm start.
 */
const fs = require('node:fs');
const path = require('node:path');

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('[ترحيل] DATABASE_URL غير مضبوط.');
    process.exit(1);
  }
  const db = require('../src/db');
  await db.waitForDatabase();

  const dir = path.join(__dirname, '..', 'migrations');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();

  await db.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version TEXT PRIMARY KEY,
    applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`);

  const done = new Set((await db.all('SELECT version FROM schema_migrations')).map((r) => r.version));
  for (const file of files) {
    if (done.has(file)) {
      console.log(`[ترحيل] مطبّق سابقاً: ${file}`);
      continue;
    }
    const sql = fs.readFileSync(path.join(dir, file), 'utf8');
    await db.tx(async (client) => {
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
    });
    console.log(`[ترحيل] تم: ${file}`);
  }

  const tables = await db.all(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`
  );
  console.log(`[ترحيل] الجداول: ${tables.map((t) => t.table_name).join(', ')}`);
  await db.pool.end();
}

main().catch((err) => {
  console.error('[ترحيل] فشل:', err.message);
  process.exit(1);
});
