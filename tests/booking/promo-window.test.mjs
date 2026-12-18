import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { Temporal } from '@js-temporal/polyfill';

import { getAvailableStarts } from '../../src/lib/booking/availability.mjs';
import { groupServicesByTrack } from '../../src/lib/booking/client/service-filter.mjs';
import { createAvailabilityHandler, createBookingHandler } from '../../src/lib/booking/http/handlers.mjs';
import { createLocalCoordinationPorts, createLocalCoordinationState } from '../../src/lib/booking/local/coordination.mjs';
import { createBookingService } from '../../src/lib/booking/orchestration/booking-service.mjs';
import { createBookingManagementService } from '../../src/lib/booking/orchestration/management-service.mjs';
import {
  buildServiceCatalog,
  getBookableServices,
  getService,
  isAppointmentDateAllowed,
  isPromoWindowOpenAt,
  isServiceBookableAt,
  normalizePromoWindow,
  OFFERED_SERVICES,
  SERVICES,
  skopjePlainDateOf,
} from '../../src/lib/booking/services.mjs';

const PROMO = 'lash-brow-package';
// Winter: Europe/Skopje is UTC+1.
const LAST_BOOKABLE_MINUTE = '2027-02-28T22:59:00Z'; // 2027-02-28 23:59 Skopje
const LAST_BOOKABLE_MS = '2027-02-28T22:59:59.999Z';
const WINDOW_CLOSED = '2027-02-28T23:00:00Z'; // 2027-03-01 00:00 Skopje
const context = { subjectDigest: 'a'.repeat(64) };
const policy = { leadTimeMinutes: 0, bookingHorizonDays: 30, idempotencyTtlSeconds: 3600, lockTimeoutMs: 100, lockLeaseMs: 10_000, providerOperationBudgetMs: 8_000, leaseSafetyMs: 1_000 };
const contact = { name: 'Ana', phone: '+38970000000', email: 'ana@example.com' };

test('promo metadata is frozen, normalized, and only present on promo services', () => {
  const promo = getService(PROMO).promo;
  assert.deepEqual(promo, { bookableUntil: '2027-02-28', appointmentsUntil: '2027-03-14' });
  assert.equal(Object.isFrozen(promo), true);
  assert.equal(Object.isFrozen(getService(PROMO)), true);
  assert.equal(SERVICES.filter((service) => service.promo).map((service) => service.id).join(), PROMO);
  assert.deepEqual(Object.keys(getService('makeup')).sort(), ['durationMinutes', 'id', 'name', 'priceLabel']);
  assert.deepEqual(normalizePromoWindow({ bookableUntil: '2027-01-31' }), { bookableUntil: '2027-01-31', appointmentsUntil: '2027-01-31' });
});

test('misconfigured promo windows throw', () => {
  const entries = [['a', 'A', '1 MKD', 30]];
  for (const promo of [
    null,
    {},
    { bookableUntil: '2027-02-30' },
    { bookableUntil: '27-02-28' },
    { bookableUntil: '2027-02-28', appointmentsUntil: '2027-02-27' },
    { bookableFrom: '2027-03-01', bookableUntil: '2027-02-28' },
    { bookableFrom: 'soon', bookableUntil: '2027-02-28' },
    { bookableUntil: '2027-02-28', extra: true },
  ]) {
    assert.throws(() => buildServiceCatalog(entries, { a: promo }), /promo|must/u, JSON.stringify(promo));
  }
  assert.throws(() => buildServiceCatalog(entries, { missing: { bookableUntil: '2027-02-28' } }), /unknown service/u);
  assert.equal(buildServiceCatalog(entries, { a: { bookableFrom: '2027-02-01', bookableUntil: '2027-02-01' } })[0].promo.bookableFrom, '2027-02-01');
});

test('booking window ends at 2027-02-28 23:59:59 Skopje', () => {
  assert.equal(skopjePlainDateOf(new Date(LAST_BOOKABLE_MS)), '2027-02-28');
  assert.equal(skopjePlainDateOf(Temporal.Instant.from(WINDOW_CLOSED)), '2027-03-01');
  assert.equal(isServiceBookableAt(PROMO, new Date('2026-12-18T10:00:00Z')), true);
  assert.equal(isServiceBookableAt(PROMO, new Date(LAST_BOOKABLE_MINUTE)), true);
  assert.equal(isServiceBookableAt(PROMO, new Date(LAST_BOOKABLE_MS)), true);
  assert.equal(isServiceBookableAt(PROMO, Temporal.Instant.from(WINDOW_CLOSED)), false);
  assert.equal(isServiceBookableAt(PROMO, WINDOW_CLOSED), false);
  assert.equal(isServiceBookableAt('makeup', new Date('2030-01-01T00:00:00Z')), true);
  assert.throws(() => isServiceBookableAt(PROMO, 'not a date'), RangeError);
});

test('optional bookableFrom opens the window on its Skopje day', () => {
  const [future] = buildServiceCatalog([['a', 'A', '1 MKD', 30]], { a: { bookableFrom: '2027-04-01', bookableUntil: '2027-04-30' } });
  assert.equal(isPromoWindowOpenAt(future.promo, new Date('2027-03-31T21:59:59Z')), false); // 23:59:59 Skopje (UTC+2)
  assert.equal(isPromoWindowOpenAt(future.promo, new Date('2027-03-31T22:00:00Z')), true); // 00:00 Skopje
  assert.equal(isPromoWindowOpenAt(future.promo, new Date('2027-04-30T21:59:59Z')), true);
  assert.equal(isPromoWindowOpenAt(future.promo, new Date('2027-04-30T22:00:00Z')), false);
  assert.equal(getService(PROMO).promo.bookableFrom, undefined);
});

test('appointments allowed through 2027-03-14 only for the promo', () => {
  assert.equal(isAppointmentDateAllowed(PROMO, '2027-03-14'), true);
  assert.equal(isAppointmentDateAllowed(PROMO, '2027-03-15'), false);
  assert.equal(isAppointmentDateAllowed(PROMO, 'bad'), false);
  assert.equal(isAppointmentDateAllowed('lash-lift', '2027-12-31'), true);
});

test('bookable catalogue keeps order and drops expired promos', () => {
  assert.deepEqual(getBookableServices(new Date(LAST_BOOKABLE_MINUTE)).map((service) => service.id), OFFERED_SERVICES.map((service) => service.id));
  const after = getBookableServices(new Date(WINDOW_CLOSED)).map((service) => service.id);
  assert.deepEqual(after, OFFERED_SERVICES.map((service) => service.id).filter((id) => id !== PROMO));
});

test('filter grouping honours a bookable subset', () => {
  const subset = getBookableServices(new Date(WINDOW_CLOSED));
  const all = groupServicesByTrack('all', subset);
  assert.deepEqual(all.map((group) => group.track), ['hair', 'makeup']);
  assert.equal(all[1].services.some((service) => service.id === PROMO), false);
  assert.deepEqual(groupServicesByTrack('makeup', subset)[0].services.map((service) => service.id), ['makeup', 'lash-lift', 'brow-lamination', 'silk-lashes']);
  assert.deepEqual(groupServicesByTrack('hair', subset.filter((service) => service.id === PROMO)), []);
});

test('pure availability returns no starts after the last appointment date', () => {
  assert.notEqual(getAvailableStarts({ serviceId: PROMO, date: '2027-03-14' }).length, 0);
  assert.deepEqual(getAvailableStarts({ serviceId: PROMO, date: '2027-03-15' }), []);
  assert.notEqual(getAvailableStarts({ serviceId: 'lash-lift', date: '2027-03-15' }).length, 0);
});

function bookingFakes() {
  const events = new Map();
  const calendar = {
    async getBusyIntervals() { return [...events.values()].map(({ start, end, workTrack }) => ({ start, end, track: workTrack })); },
    async reconcilePrivateEvent() { throw Object.assign(new Error('absent'), { code: 'NOT_FOUND' }); },
    async createPrivateEvent(event) { const id = `b${'a'.repeat(63)}${events.size}`; events.set(id, { id, ...event }); return { event: events.get(id) }; },
    async listBlockingEvents() { return [...events.values()].map(({ id, start, end, workTrack }) => ({ id, start, end, track: workTrack })); },
    async deleteEventForCompensation(id) { return { deleted: events.delete(id) }; },
    async addOrUpdateAttendee() {},
  };
  return { calendar, events, ports: createLocalCoordinationPorts({ state: createLocalCoordinationState() }) };
}

function bookingService(nowValue) {
  const fake = bookingFakes();
  return { fake, service: createBookingService({ calendar: fake.calendar, ports: fake.ports, policy, now: () => Temporal.Instant.from(nowValue) }) };
}

test('orchestration availability is empty once the promo window closes or beyond the last appointment date', async () => {
  const open = bookingService(LAST_BOOKABLE_MINUTE).service;
  assert.notEqual((await open.availability({ serviceId: PROMO, date: '2027-03-14' }, context)).starts.length, 0);
  assert.deepEqual(await open.availability({ serviceId: PROMO, date: '2027-03-15' }, context), { serviceId: PROMO, date: '2027-03-15', starts: [] });
  const closed = bookingService(WINDOW_CLOSED);
  assert.deepEqual(await closed.service.availability({ serviceId: PROMO, date: '2027-03-10' }, context), { serviceId: PROMO, date: '2027-03-10', starts: [] });
  assert.notEqual((await closed.service.availability({ serviceId: 'makeup', date: '2027-03-10' }, context)).starts.length, 0);
});

test('orchestration books the promo at the last minute and rejects it afterwards', async () => {
  const open = bookingService(LAST_BOOKABLE_MINUTE);
  const confirmed = await open.service.book({ serviceId: PROMO, start: '2027-03-14T09:00:00Z', ...contact }, 'promo-key-last-minute', context);
  assert.equal(confirmed.status, 'confirmed');
  assert.equal(open.fake.events.size, 1);

  await assert.rejects(open.service.book({ serviceId: PROMO, start: '2027-03-15T09:00:00Z', ...contact }, 'promo-key-late-date', context), { code: 'SLOT_UNAVAILABLE', status: 409 });

  const closed = bookingService(WINDOW_CLOSED);
  await assert.rejects(closed.service.book({ serviceId: PROMO, start: '2027-03-10T09:00:00Z', ...contact }, 'promo-key-expired', context), { code: 'SLOT_UNAVAILABLE', status: 409 });
  assert.equal(closed.fake.events.size, 0);
  const makeup = await closed.service.book({ serviceId: 'makeup', start: '2027-03-10T09:00:00Z', ...contact }, 'promo-key-makeup', context);
  assert.equal(makeup.status, 'confirmed');
});

test('HTTP layer returns empty availability and a 409 for an expired promo', async () => {
  const { service } = bookingService(WINDOW_CLOSED);
  const availability = createAvailabilityHandler(service, { getRequestContext: () => context });
  const response = await availability(new Request(`http://test/api/booking/availability?serviceId=${PROMO}&date=2027-03-10`));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, availability: { serviceId: PROMO, date: '2027-03-10', starts: [] } });

  const booking = createBookingHandler(service, { getRequestContext: () => context });
  const rejected = await booking(new Request('http://test/api/booking', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'promo-http-expired' }, body: JSON.stringify({ serviceId: PROMO, start: '2027-03-10T09:00:00Z', ...contact }) }));
  assert.equal(rejected.status, 409);
  assert.deepEqual(await rejected.json(), { ok: false, error: { code: 'SLOT_UNAVAILABLE' } });
});

test('an existing promo booking may be rescheduled after the window closes, only up to the last appointment date', async () => {
  const secret = 'p'.repeat(43);
  const digest = createHash('sha256').update(secret, 'utf8').digest('hex');
  const ports = createLocalCoordinationPorts({ state: createLocalCoordinationState() });
  await ports.management.create({ secretDigest: digest, ttlSeconds: 600_000, record: { eventId: 'event-promo', serviceId: PROMO, start: '2027-03-12T09:00:00Z', end: '2027-03-12T10:45:00Z', workTrack: 'makeup', marker: `v1:${'b'.repeat(64)}`, state: 'active' } });
  const calendar = {
    async listBlockingEvents() { return []; },
    async getVerifiedAttendee() { return { email: 'client@example.com', etag: '"v1"' }; },
    async reschedulePrivateEvent() {},
    async cancelPrivateEvent() {},
    async reconcileCancelledPrivateEvent() { return { cancelled: true }; },
  };
  const service = createBookingManagementService({ calendar, ports, policy: { ...policy, bookingHorizonDays: 180 }, now: () => Temporal.Instant.from('2027-03-05T08:00:00Z') });
  assert.equal(isServiceBookableAt(PROMO, new Date('2027-03-05T08:00:00Z')), false);
  assert.notEqual((await service.availability(secret, '2027-03-14', context)).starts.length, 0);
  assert.deepEqual((await service.availability(secret, '2027-03-15', context)).starts, []);
  await assert.rejects(service.reschedule(secret, { start: '2027-03-15T09:00:00Z' }, context), { code: 'SLOT_UNAVAILABLE' });
  const moved = await service.reschedule(secret, { start: '2027-03-14T09:00:00Z' }, context);
  assert.equal(moved.start, '2027-03-14T09:00:00Z');
});
