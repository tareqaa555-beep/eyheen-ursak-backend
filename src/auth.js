'use strict';
/**
 * المصادقة: رقم هاتف + رمز سري (PIN) من 4 إلى 6 أرقام.
 * - الرمز يُخزَّن مشفّراً بـ bcrypt ولا يُعاد أبداً في أي استجابة.
 * - الجلسة رمز JWT صالح 7 أيام (JWT_SECRET من متغيّرات البيئة).
 * - لا رسائل SMS في هذه المرحلة: من ينسى رمزه يتواصل مع الإدارة.
 */
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('node:crypto');

const TOKEN_TTL = '7d';
const BCRYPT_ROUNDS = Number(process.env.BCRYPT_ROUNDS || 10);

function secret() {
  const s = process.env.JWT_SECRET;
  if (!s || s.length < 16) throw new Error('JWT_SECRET غير مضبوط أو أقصر من 16 حرفاً');
  return s;
}

/** توحيد رقم الهاتف: أرقام فقط، بلا صفر بادئ أو مقدمة الدولة 967. */
function normalizePhone(input) {
  let digits = String(input || '').replace(/[^\d]/g, '');
  if (digits.startsWith('00967')) digits = digits.slice(5);
  else if (digits.startsWith('967') && digits.length > 9) digits = digits.slice(3);
  if (digits.startsWith('0')) digits = digits.slice(1);
  return digits;
}

const isValidPhone = (digits) => /^\d{7,15}$/.test(String(digits || ''));
const isValidPin = (pin) => /^\d{4,6}$/.test(String(pin || ''));

const hashPin = (pin) => bcrypt.hash(String(pin), BCRYPT_ROUNDS);
const verifyPin = (pin, hash) => (hash ? bcrypt.compare(String(pin), hash) : Promise.resolve(false));

/**
 * مقارنة الرمز السري بزمن ثابت حتى لو الحساب غير موجود:
 * نضرب دائماً bcrypt مقابل هاش وهمي عندما لا يوجد هاش حقيقي، حتى لا يفرّق
 * المهاجم بين «رقم غير مسجل» و«رقم مسجل بكلمة خطأ» من زمن الاستجابة.
 */
let dummyHashPromise = null;
function dummyHash() {
  if (!dummyHashPromise) dummyHashPromise = bcrypt.hash(`eyh-dummy-${Math.random()}`, BCRYPT_ROUNDS);
  return dummyHashPromise;
}

/** true فقط إذا كان الرمز صحيحاً لهذا الهاش. بلا هاش: يشغّل bcrypt على هاش وهمي ويرجع false. */
async function verifyPinConstantTime(pin, hash) {
  const target = hash || (await dummyHash());
  const ok = await bcrypt.compare(String(pin), target).catch(() => false);
  return Boolean(hash) && ok;
}

/** مقارنة نصية بزمن ثابت (مفتاح المهام والرموز داخل الرأس). */
function safeEqual(a, b) {
  const left = String(a || '');
  const right = String(b || '');
  if (!left || !right) return false;
  const ha = crypto.createHash('sha256').update(left, 'utf8').digest();
  const hb = crypto.createHash('sha256').update(right, 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb);
}

function signToken(user) {
  return jwt.sign({ sub: user.id, phone: user.phone, role: user.role, name: user.name }, secret(), {
    expiresIn: TOKEN_TTL,
  });
}

const verifyToken = (token) => jwt.verify(token, secret());

function publicUser(row) {
  if (!row) return null;
  return { id: row.id, phone: row.phone, name: row.name, role: row.role, created_at: row.created_at };
}

/** يقرأ الرمز من ترويسة Authorization (اختياري) ويعيد المستخدم من قاعدة البيانات. */
function authOptional(req, res, next) {
  const header = req.get('authorization') || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return next();
  let payload;
  try {
    payload = verifyToken(token);
  } catch (_) {
    return res.status(401).json({ error: 'جلستك انتهت، سجّل دخولك من جديد' });
  }
  const db = require('./db');
  db.get('SELECT id, phone, name, role, created_at FROM users WHERE id = $1', [payload.sub])
    .then((user) => {
      if (!user) return res.status(401).json({ error: 'الحساب غير موجود، سجّل دخولك من جديد' });
      req.user = user;
      return next();
    })
    .catch(next);
}

function requireAuth(req, res, next) {
  if (req.user) return next();
  return res.status(401).json({ error: 'سجّل دخولك أول عشان تكمل' });
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'سجّل دخولك أول عشان تكمل' });
    if (!roles.includes(req.user.role)) return res.status(403).json({ error: 'ما عندك صلاحية لهذا الإجراء' });
    return next();
  };
}

module.exports = {
  TOKEN_TTL,
  normalizePhone,
  isValidPhone,
  isValidPin,
  hashPin,
  verifyPin,
  verifyPinConstantTime,
  safeEqual,
  signToken,
  verifyToken,
  publicUser,
  authOptional,
  requireAuth,
  requireRole,
};
