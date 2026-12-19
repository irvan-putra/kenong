import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addDays, addMinutes, formatWib, minutesBetween, nextSlotAfter, parseWib, toWibStamp, wibParts } from '../src/time.js';

test('parseWib reads Jakarta wall-clock time and stores it as UTC', () => {
  assert.equal(parseWib('2026-12-20T13:00').toISOString(), '2026-12-20T06:00:00.000Z');
  assert.equal(parseWib('2026-12-20 13:00').toISOString(), '2026-12-20T06:00:00.000Z');
  assert.equal(parseWib('2026-12-20T13:00:30').toISOString(), '2026-12-20T06:00:30.000Z');
  assert.equal(parseWib('2026-12-20').toISOString(), '2026-12-19T17:00:00.000Z');
});

test('parseWib rejects impossible dates and times', () => {
  assert.throws(() => parseWib('2026-02-30T10:00'), /not a real date/);
  assert.throws(() => parseWib('2026-13-01T10:00'), /not a real date/);
  assert.throws(() => parseWib('2026-12-20T24:00'), /not a real date/);
  assert.throws(() => parseWib('19:30'), /cannot read the time/);
  assert.throws(() => parseWib(42), /has to be a string/);
});

test('formatWib names the weekday, the date and the zone', () => {
  assert.equal(formatWib(parseWib('2026-12-20T13:00')), 'Sun 20 Dec 2026, 13:00 WIB');
  assert.equal(formatWib(parseWib('2026-12-12T18:00')), 'Sat 12 Dec 2026, 18:00 WIB');
  assert.equal(formatWib(parseWib('2027-02-20T09:05')), 'Sat 20 Feb 2027, 09:05 WIB');
});

test('toWibStamp round trips what he typed', () => {
  for (const stamp of ['2026-12-20T13:00', '2026-01-01T00:00', '2027-02-20T23:59']) {
    assert.equal(toWibStamp(parseWib(stamp)), stamp);
  }
});

test('wibParts reads the Jakarta clock off the instant', () => {
  const parts = wibParts(new Date('2026-12-20T17:30:00.000Z'));
  assert.deepEqual({ year: parts.year, month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute }, { year: 2026, month: 12, day: 21, hour: 0, minute: 30 });
});

test('nextSlotAfter finds the next slot, never the current minute', () => {
  assert.equal(nextSlotAfter(parseWib('2026-12-20T12:00'), ['19:30']).toISOString(), parseWib('2026-12-20T19:30').toISOString());
  assert.equal(nextSlotAfter(parseWib('2026-12-20T19:30'), ['19:30']).toISOString(), parseWib('2026-12-21T19:30').toISOString());
  assert.equal(nextSlotAfter(parseWib('2026-12-20T20:00'), ['09:00', '19:30']).toISOString(), parseWib('2026-12-21T09:00').toISOString());
  assert.throws(() => nextSlotAfter(parseWib('2026-12-20T12:00'), []), /no posting slots/);
});

test('addMinutes and minutesBetween agree', () => {
  const start = parseWib('2026-12-20T13:00');
  assert.equal(minutesBetween(start, addMinutes(start, 90)), 90);
});

test('a date can be moved by whole Jakarta days', () => {
  assert.equal(addDays(new Date('2026-12-12T03:00:00.000Z'), 2).toISOString(), '2026-12-14T03:00:00.000Z');
});
