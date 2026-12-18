import assert from 'node:assert/strict';
import test from 'node:test';
import { Temporal } from '@js-temporal/polyfill';

import { getBookingClockOffsetMs, getBookingNow, isBookingFakeProvidersMode } from '../../src/lib/booking/clock.mjs';
import { createLocalCoordinationPorts, createLocalCoordinationState } from '../../src/lib/booking/local/coordination.mjs';
import { createFakeCalendar, createFakeCalendarState, createFakeNotifier } from '../../src/lib/booking/local/fake-providers.mjs';
import { createBookingRuntime } from '../../src/lib/booking/runtime.mjs';
import { appointmentDateMax, capDateOptions, isDateWithinMax } from '../../src/lib/booking/client/date-bounds.mjs';

const REAL_CREDENTIALS = Object.freeze({
  GOOGLE_CALENDAR_ID: 'dedicated@example.com',
  GOOGLE_OAUTH_CLIENT_ID: '123456789012-client.apps.googleusercontent.com',
  GOOGLE_OAUTH_CLIENT_SECRET: 'c'.repeat(20),
  GOOGLE_OAUTH_REFRESH_TOKEN: 'd'.repeat(20),
  RESEND_API_KEY: 'e'.repeat(20),
  BOOKING_LOCAL_TEST_MODE: '1',
});

function spyFactories() {
  const calls = { google: 0, resend: 0 };
  return {
    calls,
    factories: {
      createGoogleCalendarAdapter() { calls.google += 1; throw new Error('Google adapter must not be constructed'); },
      createResendNotifier() { calls.resend += 1; throw new Error('Resend notifier must not be constructed'); },
    },
  };
}

function quiet() {
  const original = { info: console.info, warn: console.warn };
  console.info = () => {}; console.warn = () => {};
  return () => { console.info = original.info; console.warn = original.warn; };
}

test('fake providers mode requires NODE_ENV=development and the exact flag', () => {
  assert.equal(isBookingFakeProvidersMode({ BOOKING_FAKE_PROVIDERS: '1' }, 'development'), true);
  assert.equal(isBookingFakeProvidersMode({ BOOKING_FAKE_PROVIDERS: '1' }, 'production'), false);
  assert.equal(isBookingFakeProvidersMode({ BOOKING_FAKE_PROVIDERS: '1' }, 'test'), false);
  assert.equal(isBookingFakeProvidersMode({ BOOKING_FAKE_PROVIDERS: '1' }, undefined), false);
  assert.equal(isBookingFakeProvidersMode({ BOOKING_FAKE_PROVIDERS: 'true' }, 'development'), false);
  assert.equal(isBookingFakeProvidersMode({}, 'development'), false);
});

test('fake mode never constructs Google or Resend, even with real credentials present', async () => {
  const restore = quiet();
  try {
    const { calls, factories } = spyFactories();
    const runtime = createBookingRuntime({
      env: { ...REAL_CREDENTIALS, BOOKING_FAKE_PROVIDERS: '1' },
      nodeEnv: 'development',
      factories,
      calendar: createFakeCalendar({ state: createFakeCalendarState() }),
      ports: createLocalCoordinationPorts({ state: createLocalCoordinationState() }),
      now: () => Temporal.Instant.from('2026-07-23T00:00:00Z'),
    });
    const result = await runtime.availability({ serviceId: 'makeup', date: '2026-07-24' });
    assert.ok(result.starts.length > 0);
    assert.deepEqual(calls, { google: 0, resend: 0 });
  } finally { restore(); }
});

test('fake mode default composition works with provider credentials blanked', async () => {
  const restore = quiet();
  try {
    const { calls, factories } = spyFactories();
    const runtime = createBookingRuntime({
      env: { BOOKING_FAKE_PROVIDERS: '1', GOOGLE_OAUTH_REFRESH_TOKEN: '', RESEND_API_KEY: '', GOOGLE_CALENDAR_ID: '' },
      nodeEnv: 'development',
      factories,
      now: () => Temporal.Instant.from('2026-07-23T00:00:00Z'),
    });
    const result = await runtime.availability({ serviceId: 'makeup', date: '2026-07-24' });
    assert.ok(result.starts.length > 0);
    assert.deepEqual(calls, { google: 0, resend: 0 });
  } finally { restore(); }
});

test('the fake flag is ignored outside development: real providers path, never fakes', async () => {
  const restore = quiet();
  try {
    for (const nodeEnv of ['production', 'test', undefined]) {
      const { calls, factories } = spyFactories();
      const runtime = createBookingRuntime({ env: { ...REAL_CREDENTIALS, BOOKING_FAKE_PROVIDERS: '1' }, nodeEnv, factories });
      // Without production config the runtime stays fail-closed; no fake calendar answers.
      await assert.rejects(runtime.availability({ serviceId: 'makeup', date: '2026-07-24' }), { code: 'BOOKING_NOT_CONFIGURED' });
      assert.equal(calls.resend, 0);
    }
  } finally { restore(); }
});

test('production with the fake flag composes the real Google provider path', () => {
  const restore = quiet();
  try {
    const { calls, factories } = spyFactories();
    const env = {
      ...REAL_CREDENTIALS, BOOKING_FAKE_PROVIDERS: '1', BOOKING_PRODUCTION_ENABLED: '1', VERCEL: '1', UPSTASH_REDIS_REST_URL: 'https://example.upstash.io', UPSTASH_REDIS_REST_TOKEN: 'a'.repeat(20), BOOKING_REQUEST_HMAC_SECRET: 'b'.repeat(20),
      BOOKING_LEAD_TIME_MINUTES: '0', BOOKING_HORIZON_DAYS: '180', BOOKING_IDEMPOTENCY_TTL_SECONDS: '86400', BOOKING_LOCK_TIMEOUT_MS: '5000', BOOKING_LOCK_LEASE_MS: '60000', BOOKING_PROVIDER_OPERATION_BUDGET_MS: '45000', BOOKING_LEASE_SAFETY_MS: '5000',
      BOOKING_RATE_LIMIT_AVAILABILITY_LIMIT: '120', BOOKING_RATE_LIMIT_AVAILABILITY_WINDOW_SECONDS: '60', BOOKING_RATE_LIMIT_BOOKING_LIMIT: '20', BOOKING_RATE_LIMIT_BOOKING_WINDOW_SECONDS: '60',
      BOOKING_RATE_LIMIT_MANAGEMENT_READ_LIMIT: '60', BOOKING_RATE_LIMIT_MANAGEMENT_READ_WINDOW_SECONDS: '60', BOOKING_RATE_LIMIT_MANAGEMENT_AVAILABILITY_LIMIT: '60', BOOKING_RATE_LIMIT_MANAGEMENT_AVAILABILITY_WINDOW_SECONDS: '60', BOOKING_RATE_LIMIT_MANAGEMENT_RESCHEDULE_LIMIT: '12', BOOKING_RATE_LIMIT_MANAGEMENT_RESCHEDULE_WINDOW_SECONDS: '60', BOOKING_RATE_LIMIT_MANAGEMENT_CANCEL_LIMIT: '12', BOOKING_RATE_LIMIT_MANAGEMENT_CANCEL_WINDOW_SECONDS: '60',
    };
    createBookingRuntime({ env, nodeEnv: 'production', factories });
    assert.equal(calls.google, 1, 'production must reach the real Google adapter factory, not the fake calendar');
  } finally { restore(); }
});

test('local test mode without the fake flag still builds the Google adapter', () => {
  const { calls, factories } = spyFactories();
  assert.throws(() => createBookingRuntime({ env: REAL_CREDENTIALS, nodeEnv: 'development', factories }), /must not be constructed/);
  assert.equal(calls.google, 1);
});

test('fake booking end to end: booked slot disappears from availability on its work track only', async () => {
  const logs = [];
  const runtime = createBookingRuntime({
    env: { BOOKING_FAKE_PROVIDERS: '1' },
    nodeEnv: 'development',
    factories: spyFactories().factories,
    calendar: createFakeCalendar({ state: createFakeCalendarState() }),
    ports: createLocalCoordinationPorts({ state: createLocalCoordinationState() }),
    notifier: createFakeNotifier({ log: (line) => logs.push(line) }),
    now: () => Temporal.Instant.from('2026-07-23T00:00:00Z'),
  });
  const before = await runtime.availability({ serviceId: 'makeup', date: '2026-07-24' });
  const start = before.starts[0];
  const outcome = await runtime.book({ serviceId: 'makeup', start, name: 'Test Person', phone: '070000000', email: 'person@example.com' }, 'fake-key-0001');
  assert.equal(outcome.status, 'confirmed');
  assert.equal(outcome.notification, 'requested');
  const after = await runtime.availability({ serviceId: 'makeup', date: '2026-07-24' });
  assert.ok(!after.starts.includes(start));
  const hair = await runtime.availability({ serviceId: 'short-hair-haircut', date: '2026-07-24' });
  assert.ok(hair.starts.includes(start), 'makeup-track booking must not block the hair track');
  // Replay is idempotent.
  assert.deepEqual(await runtime.book({ serviceId: 'makeup', start, name: 'Test Person', phone: '070000000', email: 'person@example.com' }, 'fake-key-0001'), outcome);
  assert.equal(logs.length, 1);
  assert.match(logs[0], /kind=confirmed service=makeup start=/);
  assert.doesNotMatch(logs[0], /person@example\.com|Test Person|070000000/);
  const secret = logs[0].match(/manage=\/booking\/manage#([A-Za-z0-9_-]{43})/)?.[1];
  assert.ok(secret, 'confirmation log carries the local management path');
  const managed = await runtime.managementRead(secret);
  assert.equal(managed.status, 'confirmed');
  await runtime.managementCancel(secret);
  const restored = await runtime.availability({ serviceId: 'makeup', date: '2026-07-24' });
  assert.ok(restored.starts.includes(start), 'cancelled fake event frees the slot');
});

test('fake calendar treats unmarked events as blocking every track', async () => {
  const state = createFakeCalendarState();
  state.events.set('manual1', { id: 'manual1', status: 'confirmed', visibility: 'default', start: '2026-07-24T08:00:00Z', end: '2026-07-24T09:00:00Z', attendees: [] });
  const blockers = await createFakeCalendar({ state }).listBlockingEvents({ timeMin: '2026-07-24T00:00:00Z', timeMax: '2026-07-25T00:00:00Z' });
  assert.equal(blockers.length, 1);
  assert.equal(blockers[0].track, 'unknown');
});

test('fake clock offsets BOOKING_FAKE_NOW by real elapsed time, only in fake mode', () => {
  const state = { startedAtMs: 1_000_000, warned: new Set() };
  const env = { BOOKING_FAKE_PROVIDERS: '1', BOOKING_FAKE_NOW: '2027-02-28T09:00:00+01:00' };
  const fakeStart = Date.parse('2027-02-28T08:00:00Z');
  assert.equal(getBookingNow({ env, nodeEnv: 'development', state, realNow: () => 1_000_000 }).getTime(), fakeStart);
  assert.equal(getBookingNow({ env, nodeEnv: 'development', state, realNow: () => 1_065_000 }).getTime(), fakeStart + 65_000);
  assert.equal(getBookingClockOffsetMs({ env, nodeEnv: 'development', state, realNow: () => 1_065_000 }), fakeStart + 65_000 - 1_065_000);
  assert.equal(getBookingNow({ env, nodeEnv: 'production', state, realNow: () => 1_065_000 }).getTime(), 1_065_000);
  assert.equal(getBookingNow({ env: { BOOKING_FAKE_NOW: env.BOOKING_FAKE_NOW }, nodeEnv: 'development', state, realNow: () => 5 }).getTime(), 5);
  assert.equal(getBookingClockOffsetMs({ env, nodeEnv: 'production', state }), 0);
});

test('invalid BOOKING_FAKE_NOW is ignored with a single warning', () => {
  const state = { startedAtMs: 0, warned: new Set() };
  const warnings = [];
  const options = { env: { BOOKING_FAKE_PROVIDERS: '1', BOOKING_FAKE_NOW: '2027-02-28' }, nodeEnv: 'development', state, realNow: () => 42, warn: (line) => warnings.push(line) };
  assert.equal(getBookingNow(options).getTime(), 42);
  assert.equal(getBookingNow(options).getTime(), 42);
  assert.equal(warnings.length, 1);
});

test('fake now flows into availability: promo date near the window edge shows normal slots', async () => {
  const runtime = createBookingRuntime({
    env: { BOOKING_FAKE_PROVIDERS: '1' },
    nodeEnv: 'development',
    factories: spyFactories().factories,
    calendar: createFakeCalendar({ state: createFakeCalendarState() }),
    ports: createLocalCoordinationPorts({ state: createLocalCoordinationState() }),
    now: () => Temporal.Instant.fromEpochMilliseconds(getBookingNow({ env: { BOOKING_FAKE_PROVIDERS: '1', BOOKING_FAKE_NOW: '2027-02-28T07:00:00Z' }, nodeEnv: 'development', state: { startedAtMs: 0, warned: new Set() }, realNow: () => 0 }).getTime()),
  });
  const result = await runtime.availability({ serviceId: 'lash-brow-package', date: '2027-03-02' });
  assert.ok(result.starts.length > 0);
});

test('date picker max caps promo services at appointmentsUntil and rail dates beyond it', () => {
  assert.equal(appointmentDateMax('lash-brow-package'), '2027-03-14');
  assert.equal(appointmentDateMax('lash-brow-package', '2027-03-01'), '2027-03-01');
  assert.equal(appointmentDateMax('lash-brow-package', '2027-04-01'), '2027-03-14');
  assert.equal(appointmentDateMax('makeup'), '');
  assert.equal(appointmentDateMax(''), '');
  const dates = ['2027-03-12', '2027-03-13', '2027-03-14', '2027-03-15'].map((value) => ({ value }));
  assert.deepEqual(capDateOptions(dates, '2027-03-14').map(({ value }) => value), ['2027-03-12', '2027-03-13', '2027-03-14']);
  assert.equal(capDateOptions(dates, ''), dates);
  assert.equal(isDateWithinMax('2027-03-15', '2027-03-14'), false);
  assert.equal(isDateWithinMax('2027-03-14', '2027-03-14'), true);
  assert.equal(isDateWithinMax('', '2027-03-14'), true);
});
