/**
 * قواعد التوفر الواحدة — تُستخدم للصالات ومقدمي الخدمة معاً حتى لا تختلف الدلالة بينهما.
 *
 * اليوم فيه فترتان: morning و evening. «full» يعني اليوم كامل.
 * القواعد:
 *   - حجز full يمنع الفترتين.
 *   - حجز morning أو evening يمنع نفس الفترة واليوم الكامل، ويترك الفترة الثانية حرّة.
 *   - الحالة «مؤكد» تقفل الفترة، و«قيد المراجعة» تحجزها مؤقتاً.
 */

const SLOTS = ['morning', 'evening', 'full'];
const BLOCKING_STATES = ['booked', 'hold'];

const MSG = {
  BUSY: 'هذا اليوم محجوز أو عليه طلب قيد المراجعة، اختر يوماً آخر',
  FULL: 'هذا اليوم فيه حجز في إحدى الفترتين، فما ينفع تحجزه يوم كامل — اختر يوماً آخر أو احجز الفترة الفاضية',
  SLOT: 'هذه الفترة محجوزة، جرّب الفترة الثانية في نفس اليوم أو يوم ثاني',
  SLOT_PARTIAL: 'هذا اليوم غير متاح في هذه الفترة، اختر يوماً آخر',
};

const SLOT_AR = { morning: 'الفترة الصباحية', evening: 'الفترة المسائية', full: 'اليوم كامل' };

/** حجز بفترة معينة يمنع ما يغطيه أو ما يغطيه هو. */
function covers(existingSlot, wantedSlot) {
  return wantedSlot === 'full' || existingSlot === 'full' || existingSlot === wantedSlot;
}

function normalizeSlot(slot) {
  const s = String(slot || '');
  return SLOTS.includes(s) ? s : 'full';
}

/** رسالة التعارض المناسبة للفترة المطلوبة. */
function conflictMessage(wantedSlot) {
  return normalizeSlot(wantedSlot) === 'full' ? MSG.FULL : MSG.SLOT;
}

/** يحدّد حالة فترة واحدة من صفوف hall_dates/provider_dates أو الحجوزات. */
function slotState(rows, slot) {
  const hit = (rows || []).find((r) => covers(r.slot || 'full', slot));
  if (!hit) return 'available';
  return hit.state || hit.status || 'hold';
}

/** ملخّص اليوم: available | hold | booked | partial. */
function dayState(morning, evening) {
  if (morning === 'booked' && evening === 'booked') return 'booked';
  if (morning === 'available' && evening === 'available') return 'available';
  if (morning === 'booked' || evening === 'booked') return 'partial';
  if (morning === 'hold' || evening === 'hold') return 'hold';
  return 'partial';
}

/**
 * يبني خريطة الفترات لفترة زمنية من صفوف الحظر والحجوزات.
 * rows: [{date, slot, state}] — الحجوزات بحقل status تُحوّل إلى hold/booked.
 */
function buildSlotMap(blockRows, bookingRows) {
  const map = new Map();
  const put = (date, slot, state) => {
    const list = normalizeSlot(slot) === 'full' ? ['morning', 'evening'] : [normalizeSlot(slot)];
    for (const sl of list) map.set(date + '|' + sl, state);
  };
  for (const row of bookingRows || []) put(row.date, row.slot || 'full', row.status === 'confirmed' ? 'booked' : 'hold');
  for (const row of blockRows || []) {
    if (row.state === 'available') {
      const list = normalizeSlot(row.slot) === 'full' ? ['morning', 'evening'] : [normalizeSlot(row.slot)];
      for (const sl of list) map.delete(row.date + '|' + sl);
    } else {
      put(row.date, row.slot || 'full', row.state);
    }
  }
  return map;
}

/** يوسّع الخريطة إلى مصفوفة أيام/فترات + الأيام الحرّة. */
function expandDates(map, from, to) {
  const dates = [];
  const free = [];
  const days = [];
  for (let cursor = new Date(from + 'T00:00:00Z'); cursor <= new Date(to + 'T00:00:00Z'); cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    const day = cursor.toISOString().slice(0, 10);
    const morning = map.get(day + '|morning') || 'available';
    const evening = map.get(day + '|evening') || 'available';
    dates.push({ date: day, slot: 'morning', state: morning });
    dates.push({ date: day, slot: 'evening', state: evening });
    days.push({ date: day, morning, evening, state: dayState(morning, evening) });
    if (morning === 'available' && evening === 'available') free.push(day);
  }
  return { dates, days, free, free_count: free.length };
}

/**
 * فحص إمكانية الحجز بوحدة تحكّم قواعد البيانات.
 * opts: { datesTable, idColumn, id, bookingsTable, bookingIdColumn, date, slot }
 * returns { conflict } أو null.
 */
async function checkAvailability(client, opts) {
  const wanted = normalizeSlot(opts.slot);
  const blocks = await client.query(
    `SELECT slot, state FROM ${opts.datesTable} WHERE ${opts.idColumn} = $1 AND date = $2 AND state IN ('booked','hold')`,
    [opts.id, opts.date]
  );
  if (blocks.rows.some((r) => covers(r.slot || 'full', wanted))) {
    return { conflict: wanted === 'full' ? MSG.FULL : MSG.SLOT, code: wanted === 'full' ? 'BUSY_FULL' : 'BUSY_SLOT' };
  }
  const active = await client.query(
    `SELECT slot FROM ${opts.bookingsTable} WHERE ${opts.bookingIdColumn} = $1 AND date = $2 AND status IN ('requested','confirmed')`,
    [opts.id, opts.date]
  );
  if (active.rows.some((r) => covers(r.slot || 'full', wanted))) {
    return { conflict: wanted === 'full' ? MSG.FULL : MSG.SLOT, code: wanted === 'full' ? 'BUSY_FULL' : 'BUSY_SLOT' };
  }
  return null;
}

/** يقفل الفترة (أو اليوم) بعد تأكيد الحجز. */
async function lockSlot(client, opts) {
  const slot = normalizeSlot(opts.slot);
  await client.query(
    `INSERT INTO ${opts.datesTable} (${opts.idColumn}, date, slot, state) VALUES ($1,$2,$3,'booked')
     ON CONFLICT (${opts.idColumn}, date, slot) DO UPDATE SET state = 'booked'`,
    [opts.id, opts.date, slot]
  );
}

module.exports = {
  SLOTS, BLOCKING_STATES, MSG, SLOT_AR,
  covers, normalizeSlot, conflictMessage, slotState, dayState,
  buildSlotMap, expandDates, checkAvailability, lockSlot,
};
