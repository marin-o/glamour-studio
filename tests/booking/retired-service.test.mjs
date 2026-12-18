import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { Temporal } from '@js-temporal/polyfill';

import { getAvailableStarts } from '../../src/lib/booking/availability.mjs';
import { serviceNames } from '../../src/lib/booking/booking-copy.js';
import { groupServicesByTrack } from '../../src/lib/booking/client/service-filter.mjs';
import { createAvailabilityHandler, createBookingHandler } from '../../src/lib/booking/http/handlers.mjs';
import { createLocalCoordinationPorts, createLocalCoordinationState } from '../../src/lib/booking/local/coordination.mjs';
import { buildBookingEmail } from '../../src/lib/booking/notifications/resend.mjs';
import { createBookingService } from '../../src/lib/booking/orchestration/booking-service.mjs';
import { createBookingManagementService } from '../../src/lib/booking/orchestration/management-service.mjs';
import {
  buildServiceCatalog,
  getBookableServices,
  getService,
  getServiceBookingDurationMinutes,
  getServiceOccupancyMinutes,
  getServiceWorkTrack,
  isAppointmentDateAllowed,
  isServiceBookableAt,
  isServiceRetired,
  OFFERED_SERVICES,
  SERVICES,
} from '../../src/lib/booking/services.mjs';

const RETIRED = 'hair-straightening-ironing';
const NOW = '2027-01-10T08:00:00Z';
const context = { subjectDigest: 'r'.repeat(64) };
const policy = { leadTimeMinutes: 0, bookingHorizonDays: 30, idempotencyTtlSeconds: 3600, lockTimeoutMs: 100, lockLeaseMs: 10_000, providerOperationBudgetMs: 8_000, leaseSafetyMs: 1_000 };
const contact = { name: 'Ana', phone: '+38970000000', email: 'ana@example.com' };

test('the retired service stays resolvable by ID with its original catalogue data', () => {
  assert.deepEqual(getService(RETIRED), { id: RETIRED, name: 'Hair straightening/ironing', priceLabel: '500 MKD', durationMinutes: 30, retired: true });
  assert.equal(Object.isFrozen(getService(RETIRED)), true);
  assert.equal(isServiceRetired(RETIRED), true);
  assert.equal(isServiceRetired('hairstyling'), false);
  assert.equal(getServiceWorkTrack(RETIRED), 'hair');
  assert.equal(getServiceBookingDurationMinutes(RETIRED), 30);
  assert.equal(getServiceOccupancyMinutes(RETIRED), 45);
  assert.deepEqual(serviceNames[RETIRED], { mk: 'Пеглање', en: 'Hair straightening / ironing' });
  assert.equal(SERVICES.filter((service) => service.retired).map((service) => service.id).join(), RETIRED);
});

test('other services keep their IDs and catalogue order', () => {
  assert.deepEqual(OFFERED_SERVICES.map((service) => service.id), SERVICES.map((service) => service.id).filter((id) => id !== RETIRED));
  assert.deepEqual(OFFERED_SERVICES.map((service) => service.id), [
    'short-hair-haircut', 'long-hair-haircut', 'hairstyling', 'hair-curling', 'hair-coloring', 'highlights', 'keratin-treatment',
    'makeup', 'lash-lift', 'brow-lamination', 'silk-lashes', 'lash-brow-package', 'balayage',
  ]);
  assert.equal(OFFERED_SERVICES.some((service) => 'retired' in service), false);
});

test('misconfigured retirements throw', () => {
  const entries = [['a', 'A', '1 MKD', 30], ['b', 'B', '1 MKD', 30]];
  assert.throws(() => buildServiceCatalog(entries, {}, ['missing']), /unknown service/u);
  assert.throws(() => buildServiceCatalog(entries, { a: { bookableUntil: '2027-02-28' } }, ['a']), /must not have a promo/u);
  assert.deepEqual(buildServiceCatalog(entries, {}, ['b']).map((service) => service.retired === true), [false, true]);
});

test('the retired service is never bookable, listed, or grouped', () => {
  for (const instant of ['2026-12-18T10:00:00Z', NOW, '2030-01-01T00:00:00Z']) {
    assert.equal(isServiceBookableAt(RETIRED, new Date(instant)), false);
    assert.equal(getBookableServices(new Date(instant)).some((service) => service.id === RETIRED), false);
  }
  assert.throws(() => isServiceBookableAt(RETIRED, 'not a date'), RangeError);
  assert.deepEqual(getBookableServices(new Date(NOW)).map((service) => service.id), OFFERED_SERVICES.map((service) => service.id));
  const hair = groupServicesByTrack('hair', getBookableServices(new Date(NOW)))[0].services.map((service) => service.id);
  assert.equal(hair.includes(RETIRED), false);
  assert.equal(hair.length, 8);
  assert.equal(groupServicesByTrack('all').flatMap((group) => group.services).some((service) => service.id === RETIRED), false);
});

test('pure availability still produces starts for the retired service (management path)', () => {
  assert.equal(isAppointmentDateAllowed(RETIRED, '2027-01-20'), true);
  assert.notEqual(getAvailableStarts({ serviceId: RETIRED, date: '2027-01-20' }).length, 0);
});

function bookingService() {
  const events = new Map();
  const calendar = {
    async getBusyIntervals() { return [...events.values()].map(({ start, end, workTrack }) => ({ start, end, track: workTrack })); },
    async reconcilePrivateEvent() { throw Object.assign(new Error('absent'), { code: 'NOT_FOUND' }); },
    async createPrivateEvent(event) { const id = `b${'a'.repeat(63)}${events.size}`; events.set(id, { id, ...event }); return { event: events.get(id) }; },
    async listBlockingEvents() { return [...events.values()].map(({ id, start, end, workTrack }) => ({ id, start, end, track: workTrack })); },
    async deleteEventForCompensation(id) { return { deleted: events.delete(id) }; },
    async addOrUpdateAttendee() {},
  };
  const ports = createLocalCoordinationPorts({ state: createLocalCoordinationState() });
  return { events, service: createBookingService({ calendar, ports, policy, now: () => Temporal.Instant.from(NOW) }) };
}

test('orchestration returns empty availability and refuses new bookings for the retired service', async () => {
  const { events, service } = bookingService();
  assert.deepEqual(await service.availability({ serviceId: RETIRED, date: '2027-01-20' }, context), { serviceId: RETIRED, date: '2027-01-20', starts: [] });
  await assert.rejects(service.book({ serviceId: RETIRED, start: '2027-01-20T09:00:00Z', ...contact }, 'retired-key', context), { code: 'SLOT_UNAVAILABLE', status: 409 });
  assert.equal(events.size, 0);
  assert.notEqual((await service.availability({ serviceId: 'hairstyling', date: '2027-01-20' }, context)).starts.length, 0);
  assert.equal((await service.book({ serviceId: 'hairstyling', start: '2027-01-20T09:00:00Z', ...contact }, 'retired-key-other', context)).status, 'confirmed');
});

test('HTTP layer returns empty availability and a 409 for the retired service', async () => {
  const { service } = bookingService();
  const availability = createAvailabilityHandler(service, { getRequestContext: () => context });
  const response = await availability(new Request(`http://test/api/booking/availability?serviceId=${RETIRED}&date=2027-01-20`));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, availability: { serviceId: RETIRED, date: '2027-01-20', starts: [] } });
  const booking = createBookingHandler(service, { getRequestContext: () => context });
  const rejected = await booking(new Request('http://test/api/booking', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'retired-http' }, body: JSON.stringify({ serviceId: RETIRED, start: '2027-01-20T09:00:00Z', ...contact }) }));
  assert.equal(rejected.status, 409);
  assert.deepEqual(await rejected.json(), { ok: false, error: { code: 'SLOT_UNAVAILABLE' } });
});

async function managementFixture(secret) {
  const digest = createHash('sha256').update(secret, 'utf8').digest('hex');
  const ports = createLocalCoordinationPorts({ state: createLocalCoordinationState() });
  await ports.management.create({ secretDigest: digest, ttlSeconds: 600_000, record: { eventId: 'event-retired', serviceId: RETIRED, start: '2027-01-20T09:00:00Z', end: '2027-01-20T09:45:00Z', workTrack: 'hair', marker: `v1:${'c'.repeat(64)}`, state: 'active' } });
  const calls = { rescheduled: [], cancelled: [], sent: [] };
  const calendar = {
    async listBlockingEvents() { return []; },
    async getVerifiedAttendee() { return { email: 'client@example.com', etag: '"v1"' }; },
    async reschedulePrivateEvent(input) { calls.rescheduled.push(input); },
    async cancelPrivateEvent(input) { calls.cancelled.push(input); },
    async reconcileCancelledPrivateEvent() { return { cancelled: true }; },
  };
  const notifier = { async send(message) { calls.sent.push(message); } };
  const service = createBookingManagementService({ calendar, ports, notifier, policy, now: () => Temporal.Instant.from(NOW) });
  return { calls, service };
}

test('an existing retired-service booking can still be read, rescheduled, and emailed by name', async () => {
  const secret = 's'.repeat(43);
  const { calls, service } = await managementFixture(secret);
  assert.equal((await service.read(secret, context)).serviceId, RETIRED);
  const { starts } = await service.availability(secret, '2027-01-22', context);
  assert.ok(starts.includes('2027-01-22T09:00:00Z'));
  const moved = await service.reschedule(secret, { start: '2027-01-22T09:00:00Z' }, context);
  assert.equal(moved.start, '2027-01-22T09:00:00Z');
  assert.equal(calls.rescheduled[0].serviceId, RETIRED);
  assert.equal(calls.rescheduled[0].end, '2027-01-22T09:45:00Z');
  assert.equal(calls.sent[0].serviceId, RETIRED);
  const email = buildBookingEmail({ kind: 'rescheduled', serviceId: RETIRED, start: moved.start, end: '2027-01-22T09:45:00Z', eventId: 'event-retired', sequence: 1 });
  assert.match(email.text, /Исправување \/ пеглање/u);
  assert.match(email.text, /Hair straightening \/ ironing/u);
});

test('an existing retired-service booking can still be cancelled', async () => {
  const secret = 't'.repeat(43);
  const { calls, service } = await managementFixture(secret);
  await service.cancel(secret, context);
  assert.equal(calls.cancelled.length, 1);
  assert.equal(calls.sent[0].kind, 'cancelled');
  assert.match(buildBookingEmail({ kind: 'cancelled', serviceId: RETIRED, start: '2027-01-20T09:00:00Z' }).text, /Исправување \/ пеглање/u);
});
