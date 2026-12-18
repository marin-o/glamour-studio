import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatDayMonthShort,
  formatPlainDateLong,
  formatSkopjeDateTime,
  formatSkopjeTime,
  formatWeekdayShort,
  plainDateParts,
  skopjeHourOf,
} from '../../src/lib/booking/client/date-format.mjs';
import { skopjeLabel } from '../../src/lib/booking/client/booking-flow.mjs';

test('plain-date labels are deterministic in Macedonian and English (December)', () => {
  assert.equal(formatWeekdayShort('2026-12-18', 'mk'), 'пет.');
  assert.equal(formatDayMonthShort('2026-12-18', 'mk'), '18 дек.');
  assert.equal(formatPlainDateLong('2026-12-18', 'mk'), 'петок, 18 декември');
  assert.equal(formatWeekdayShort('2026-12-18', 'en'), 'Fri');
  assert.equal(formatDayMonthShort('2026-12-18', 'en'), '18 Dec');
  assert.equal(formatPlainDateLong('2026-12-18', 'en'), 'Friday 18 December');
});

test('plain-date labels are deterministic in Macedonian and English (summer)', () => {
  assert.equal(formatWeekdayShort('2026-07-04', 'mk'), 'саб.');
  assert.equal(formatDayMonthShort('2026-07-04', 'mk'), '4 јул.');
  assert.equal(formatDayMonthShort('2026-05-10', 'mk'), '10 мај');
  assert.equal(formatPlainDateLong('2026-07-04', 'mk'), 'сабота, 4 јули');
  assert.equal(formatDayMonthShort('2026-07-04', 'en'), '4 Jul');
  assert.equal(formatPlainDateLong('2026-07-04', 'en'), 'Saturday 4 July');
});

test('Skopje instants use the fixed zone across DST in both languages', () => {
  // Winter (UTC+1) and summer (UTC+2).
  assert.equal(formatSkopjeDateTime('2026-12-18T07:05:00.000Z', 'mk'), 'петок, 18 декември, во 08:05');
  assert.equal(formatSkopjeDateTime('2026-12-18T07:05:00.000Z', 'en'), 'Friday 18 December at 08:05');
  assert.equal(formatSkopjeDateTime('2026-07-04T07:05:00.000Z', 'mk'), 'сабота, 4 јули, во 09:05');
  assert.equal(formatSkopjeDateTime('2026-07-04T07:05:00.000Z', 'en'), 'Saturday 4 July at 09:05');
  assert.equal(formatSkopjeTime('2026-07-04T07:05:00.000Z'), '09:05');
  assert.equal(skopjeHourOf('2026-12-18T22:30:00.000Z'), 23);
  // Crosses midnight in Skopje: 23:30 UTC on 31 Dec is 00:30 on 1 Jan.
  assert.equal(formatSkopjeDateTime('2026-12-31T23:30:00.000Z', 'en'), 'Friday 1 January at 00:30');
  assert.equal(skopjeLabel('2026-12-18T07:05:00.000Z', 'mk'), 'петок, 18 декември, во 08:05');
});

test('invalid inputs yield empty labels', () => {
  assert.equal(plainDateParts('2026-02-30'), null);
  assert.equal(formatDayMonthShort('', 'mk'), '');
  assert.equal(formatPlainDateLong('not-a-date', 'en'), '');
  assert.equal(formatSkopjeTime('nope'), '');
  assert.equal(formatSkopjeDateTime('nope', 'mk'), '');
});

test('tables match this runtime ICU output for every month and weekday (when locale data exists)', () => {
  const hasMk = new Intl.DateTimeFormat('mk-MK').resolvedOptions().locale.startsWith('mk');
  const locales = [['en', 'en-GB'], ...(hasMk ? [['mk', 'mk-MK']] : [])];
  for (const [language, locale] of locales) {
    for (let month = 0; month < 12; month += 1) {
      for (const day of [1, 9, 15, 22, 28]) {
        const date = new Date(Date.UTC(2026, month, day, 12));
        const value = date.toISOString().slice(0, 10);
        const fmt = (options) => new Intl.DateTimeFormat(locale, { timeZone: 'UTC', ...options }).format(date);
        assert.equal(formatWeekdayShort(value, language), fmt({ weekday: 'short' }), `${locale} ${value} weekday`);
        assert.equal(formatDayMonthShort(value, language), fmt({ day: 'numeric', month: 'short' }), `${locale} ${value} dayMonth`);
        assert.equal(formatPlainDateLong(value, language), fmt({ weekday: 'long', day: 'numeric', month: 'long' }), `${locale} ${value} long`);
        const instant = `${value}T07:05:00.000Z`;
        const intl = new Intl.DateTimeFormat(locale, { timeZone: 'Europe/Skopje', weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(new Date(instant));
        assert.equal(formatSkopjeDateTime(instant, language), intl, `${locale} ${instant} datetime`);
      }
    }
  }
});
