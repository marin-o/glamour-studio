import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import { Temporal } from '@js-temporal/polyfill';

// Next.js compiles each route (and each dev hot-reload generation) as its own
// module graph, while the booking runtime is a globalThis singleton. So the
// HTTP handler that serves a request can come from a different module instance
// than the runtime that throws. Reproduce that here: every booking module
// imported from a `?bundle=<tag>` parent gets the same tag, giving two fully
// independent module graphs in one process.
const hooks = `
export async function resolve(specifier, context, next) {
  const result = await next(specifier, context);
  const tag = /[?&]bundle=([a-z]+)/.exec(context.parentURL ?? '')?.[1];
  if (tag && result.url.startsWith('file:') && result.url.includes('/src/lib/booking/') && !result.url.includes('?')) return { ...result, url: result.url + '?bundle=' + tag };
  return result;
}`;
register(`data:text/javascript,${encodeURIComponent(hooks)}`);

const load = (path, tag) => import(new URL(`../../src/lib/booking/${path}?bundle=${tag}`, import.meta.url).href);
const PROMO_CLOSED_NOW = Temporal.Instant.from('2027-03-02T10:00:00Z'); // after the lash-brow-package promo window (2027-02-28 Skopje)

async function compose() {
  // Runtime graph "a" (as created by e.g. the availability route) ...
  const runtimeA = await load('runtime.mjs', 'a');
  const fakesA = await load('local/fake-providers.mjs', 'a');
  const coordinationA = await load('local/coordination.mjs', 'a');
  const errorsA = await load('orchestration/errors.mjs', 'a');
  // ... and handler graph "b" (the booking route that serves the request).
  const handlersB = await load('http/handlers.mjs', 'b');
  const errorsB = await load('orchestration/errors.mjs', 'b');
  assert.notEqual(errorsA.BookingError, errorsB.BookingError, 'the two graphs must be independent module instances');

  globalThis[Symbol.for('glamour-studio.booking.fake-mode-announced.v1')] = true;
  const calendarState = fakesA.createFakeCalendarState();
  const runtime = runtimeA.createBookingRuntime({
    env: { BOOKING_FAKE_PROVIDERS: '1' },
    nodeEnv: 'development',
    calendar: fakesA.createFakeCalendar({ state: calendarState }),
    ports: coordinationA.createLocalCoordinationPorts({ state: coordinationA.createLocalCoordinationState() }),
    notifier: fakesA.createFakeNotifier({ log: () => {} }),
    now: () => PROMO_CLOSED_NOW,
  });
  return { handler: handlersB.createBookingHandler(runtime), calendarState, errorsA, errorsB };
}

function post(body, key) {
  return new Request('http://127.0.0.1:3000/api/booking', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1:3000', 'idempotency-key': key },
    body: JSON.stringify(body),
  });
}
async function call(handler, body, key) {
  const response = await handler(post(body, key));
  return { status: response.status, body: await response.json() };
}
const contact = { name: 'Test', phone: '070000000', email: 'test@example.invalid' };

test('booking errors keep their status across separately bundled module instances', async () => {
  const { errorsA, errorsB } = await compose();
  const foreign = new errorsA.BookingError('SLOT_UNAVAILABLE', 409);
  assert.equal(foreign instanceof errorsB.BookingError, true);
  assert.equal(errorsB.asBookingError(foreign), foreign);
  assert.equal(new Error('x') instanceof errorsB.BookingError, false);
  assert.equal({ code: 'SLOT_UNAVAILABLE', status: 409 } instanceof errorsB.BookingError, false);
});

test('closed promo through the fake-mode runtime and a foreign HTTP handler returns 409, replays 409, and never touches the calendar', async () => {
  const { handler, calendarState } = await compose();
  const input = { serviceId: 'lash-brow-package', start: '2027-03-03T09:00:00Z', ...contact };
  const first = await call(handler, input, 'promo-closed-key-1');
  assert.deepEqual(first, { status: 409, body: { ok: false, error: { code: 'SLOT_UNAVAILABLE' } } });
  const replay = await call(handler, input, 'promo-closed-key-1');
  assert.deepEqual(replay, { status: 409, body: { ok: false, error: { code: 'SLOT_UNAVAILABLE' } } });
  assert.equal(calendarState.events.size, 0);

  // Other runtime errors keep their own status too, and normal bookings still succeed.
  assert.equal((await call(handler, { ...input, serviceId: 'makeup', email: 'bad' }, 'promo-closed-key-2')).status, 400);
  const booked = await call(handler, { ...input, serviceId: 'makeup', start: '2027-03-03T12:00:00Z' }, 'promo-closed-key-3');
  assert.equal(booked.status, 201);
  assert.equal(calendarState.events.size, 1);
});

test('retired service through the fake-mode runtime and a foreign HTTP handler returns 409 and never touches the calendar', async () => {
  const { handler, calendarState } = await compose();
  const input = { serviceId: 'hair-straightening-ironing', start: '2027-03-03T09:00:00Z', ...contact };
  assert.deepEqual(await call(handler, input, 'retired-key-1'), { status: 409, body: { ok: false, error: { code: 'SLOT_UNAVAILABLE' } } });
  assert.deepEqual(await call(handler, input, 'retired-key-1'), { status: 409, body: { ok: false, error: { code: 'SLOT_UNAVAILABLE' } } });
  assert.equal(calendarState.events.size, 0);
});
