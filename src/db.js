'use strict';
/**
 * طبقة قاعدة البيانات: Postgres عبر DATABASE_URL.
 * Render المجاني يوقظ القاعدة عند أول اتصال، فنعيد المحاولة بدل إسقاط الإقلاع.
 */
const { Pool } = require('pg');

const connectionString = process.env.DATABASE_URL || '';
const needSsl = /render\.com|neon\.tech|supabase|sslmode=require/i.test(connectionString);

const pool = new Pool({
  connectionString,
  ssl: needSsl && !/sslmode=disable/i.test(connectionString) ? { rejectUnauthorized: false } : undefined,
  max: Number(process.env.PG_POOL_MAX || 5),
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: Number(process.env.PG_CONNECT_TIMEOUT_MS || 15000),
});

pool.on('error', (err) => console.error('[قاعدة البيانات] خطأ في اتصال خامل:', err.message));

const query = (text, params) => pool.query(text, params);

async function get(text, params) {
  const r = await pool.query(text, params);
  return r.rows[0] || null;
}

async function all(text, params) {
  const r = await pool.query(text, params);
  return r.rows;
}

async function tx(fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const out = await fn(client);
    await client.query('COMMIT');
    return out;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch (_) { /* الاتصال انغلق */ }
    throw err;
  } finally {
    client.release();
  }
}

async function ping() {
  const r = await pool.query('SELECT 1 AS ok');
  return r.rows[0].ok === 1;
}

async function waitForDatabase({ attempts = 8, delayMs = 3000 } = {}) {
  let last = null;
  for (let i = 1; i <= attempts; i += 1) {
    try {
      await ping();
      return true;
    } catch (err) {
      last = err;
      console.warn(`[قاعدة البيانات] محاولة ${i}/${attempts} فشلت (${err.message}) — إعادة بعد ${delayMs}ms`);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw last || new Error('قاعدة البيانات غير جاهزة');
}

module.exports = { pool, query, get, all, tx, ping, waitForDatabase };
