const test = require('node:test');
const assert = require('node:assert');
const { validEventDate } = require('../src/event-date');

test('يقبل التواريخ الصحيحة داخل المدى', () => {
  assert.strictEqual(validEventDate('2026-12-20'), '2026-12-20');
  assert.strictEqual(validEventDate('2020-01-01'), '2020-01-01');
  assert.strictEqual(validEventDate('2035-12-31'), '2035-12-31');
  assert.strictEqual(validEventDate('2024-02-29'), '2024-02-29');
});

test('يرفض الأيام غير الموجودة', () => {
  assert.strictEqual(validEventDate('2026-13-99'), null);
  assert.strictEqual(validEventDate('2026-02-30'), null);
  assert.strictEqual(validEventDate('2025-02-29'), null);
  assert.strictEqual(validEventDate('2026-04-31'), null);
  assert.strictEqual(validEventDate('2026-00-10'), null);
});

test('يرفض ما خارج المدى 2020-01-01 … 2035-12-31', () => {
  assert.strictEqual(validEventDate('2019-12-31'), null);
  assert.strictEqual(validEventDate('2036-01-01'), null);
});

test('يرفض الصيغ غير الصحيحة', () => {
  assert.strictEqual(validEventDate(''), null);
  assert.strictEqual(validEventDate(null), null);
  assert.strictEqual(validEventDate('20-12-2026'), null);
  assert.strictEqual(validEventDate('2026/12/20'), null);
  assert.strictEqual(validEventDate('غداً'), null);
});
