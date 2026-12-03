/* تاريخ صحيح فعلاً (لا 2026-13-99) وضمن 2020-01-01 … 2035-12-31 */
const MIN = '2020-01-01';
const MAX = '2035-12-31';

function validEventDate(v) {
  const s = String(v == null ? '' : v).trim().slice(0, 10);
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 2020 || y > 2035) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  if (s < MIN || s > MAX) return null;
  return s;
}

module.exports = { validEventDate, MIN, MAX };
