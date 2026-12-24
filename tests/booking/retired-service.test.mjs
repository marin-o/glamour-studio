import assert from 'node:assert/strict';
import test from 'node:test';
import { Temporal } from '@js-temporal/polyfill';

import { serviceNames } from '../../src/lib/booking/booking-copy.js';
import { groupServicesByTrack } from '../../src/lib/booking/client/service-filter.mjs';
import { createAvailabilityHandler, createBookingHandler } from '../../src/lib/booking/http/handlers.mjs';
import { createLocalCoordinationPorts, createLocalCoordinationState } from '../../src/lib/booking/local/coordination.mjs';
import { buildBookingEmail } from '../../src/lib/booking/notifications/resend.mjs';
import { createBookingService } from '../../src/lib/booking/orchestration/booking-service.mjs';
import {
  buildServiceCatalog,
  getBookableServices,
  getService,
  getServiceBookingDurationMinutes,
  getServiceOccupancyMinutes,
  getServiceWorkTrack,
  isServiceBookableAt,
  isServiceRetired,
  OFFERED_SERVICES,
  SERVICES,
} from '../../src/lib/booking/services.mjs';

const NOW = '2027-01-10T08:00:00Z';
const context = { subjectDigest: 'r'.repeat(64) };
const policy = { leadTimeMinutes: 0, bookingHorizonDays: 30, idempotencyTtlSeconds: 3600, lockTimeoutMs: 100, lockLeaseMs: 10_000, providerOperationBudgetMs: 8_000, leaseSafetyMs: 1_000 };
const contact = { name: 'Ana', phone: '+38970000000', email: 'ana@example.com' };

// The retirement mechanism is reusable; it is exercised here on a fixture
// catalogue so the tests do not depend on the real catalogue retiring anything.
const fixtureEntries = [
  ['a', 'A', '100 MKD', 30],
  ['b', 'B', '200 MKD', 60, 30],
  ['c', 'C', '300 MKD', 90],
];

test('an injected retired list marks only those services, keeping their data and order', () => {
  const catalogue = buildServiceCatalog(fixtureEntries, {}, ['b']);
  assert.deepEqual(catalogue, [
    { id: 'a', name: 'A', priceLabel: '100 MKD', durationMinutes: 30 },
    { id: 'b', name: 'B', priceLabel: '200 MKD', durationMinutes: 60, retired: true },
    { id: 'c', name: 'C', priceLabel: '300 MKD', durationMinutes: 90 },
  ]);
  assert.equal(Object.isFrozen(catalogue), true);
  assert.equal(catalogue.every((service) => Object.isFrozen(service)), true);
  assert.deepEqual(catalogue.filter((service) => !service.retired).map((service) => service.id), ['a', 'c']);
  assert.equal(buildServiceCatalog(fixtureEntries).some((service) => 'retired' in service), false);
  assert.equal(buildServiceCatalog(fixtureEntries, {}, []).some((service) => 'retired' in service), false);
});

test('retired and promo metadata can coexist on different services', () => {
  const catalogue = buildServiceCatalog(fixtureEntries, { a: { bookableUntil: '2027-02-28' } }, ['c']);
  assert.deepEqual(catalogue.map((service) => [service.id, service.retired === true, 'promo' in service]), [['a', false, true], ['b', false, false], ['c', true, false]]);
});

test('misconfigured retirements throw', () => {
  assert.throws(() => buildServiceCatalog(fixtureEntries, {}, ['missing']), /unknown service/u);
  assert.throws(() => buildServiceCatalog(fixtureEntries, { a: { bookableUntil: '2027-02-28' } }, ['a']), /must not have a promo/u);
});

test('the real catalogue currently retires nothing, so every service is offered', () => {
  assert.equal(SERVICES.some((service) => service.retired), false);
  assert.deepEqual(OFFERED_SERVICES.map((service) => service.id), SERVICES.map((service) => service.id));
  for (const service of SERVICES) assert.equal(isServiceRetired(service.id), false);
  assert.deepEqual(getBookableServices(new Date(NOW)).map((service) => service.id), OFFERED_SERVICES.map((service) => service.id));
});

test('straightening is restored and blow-dry follows it on the hair track at 500 MKD / 30 min', () => {
  const ids = SERVICES.map((service) => service.id);
  assert.equal(ids.indexOf('blow-dry'), ids.indexOf('hair-straightening-ironing') + 1);
  assert.deepEqual(getService('hair-straightening-ironing'), { id: 'hair-straightening-ironing', name: 'Hair straightening/ironing', priceLabel: '500 MKD', durationMinutes: 30 });
  assert.deepEqual(getService('blow-dry'), { id: 'blow-dry', name: 'Blow-dry', priceLabel: '500 MKD', durationMinutes: 30 });
  for (const id of ['hair-straightening-ironing', 'blow-dry']) {
    assert.equal(getServiceWorkTrack(id), 'hair');
    assert.equal(getServiceBookingDurationMinutes(id), 30);
    assert.equal(getServiceOccupancyMinutes(id), 45);
    assert.equal('promo' in getService(id), false);
    for (const instant of ['2026-12-18T10:00:00Z', NOW, '2030-01-01T00:00:00Z']) assert.equal(isServiceBookableAt(id, new Date(instant)), true);
  }
  const hair = groupServicesByTrack('hair', getBookableServices(new Date(NOW)))[0].services.map((service) => service.id);
  assert.deepEqual(hair.slice(3, 5), ['hair-straightening-ironing', 'blow-dry']);
  assert.equal(hair.length, 10);
});

test('restored and new services are named in both languages on the site and in emails', () => {
  assert.deepEqual(serviceNames['hair-straightening-ironing'], { mk: 'Пеглање', en: 'Hair straightening / ironing' });
  assert.deepEqual(serviceNames['blow-dry'], { mk: 'Фенирање', en: 'Blow-dry' });
  assert.deepEqual(serviceNames.hairstyling, { mk: 'Фризура', en: 'Hairstyling' });
  const email = (serviceId) => buildBookingEmail({ kind: 'cancelled', serviceId, start: '2027-01-20T09:00:00Z' }).text;
  assert.match(email('blow-dry'), /Фенирање/u);
  assert.match(email('blow-dry'), /Blow-dry/u);
  assert.match(email('hairstyling'), /Фризура/u);
  assert.doesNotMatch(email('hairstyling'), /Фенирање/u);
  assert.match(email('hair-straightening-ironing'), /Исправување \/ пеглање/u);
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

test('orchestration and HTTP offer availability and book straightening and blow-dry', async () => {
  const { events, service } = bookingService();
  for (const serviceId of ['hair-straightening-ironing', 'blow-dry']) {
    assert.notEqual((await service.availability({ serviceId, date: '2027-01-20' }, context)).starts.length, 0);
  }
  assert.equal((await service.book({ serviceId: 'hair-straightening-ironing', start: '2027-01-20T09:00:00Z', ...contact }, 'restored-key', context)).status, 'confirmed');
  const availability = createAvailabilityHandler(service, { getRequestContext: () => context });
  const response = await availability(new Request('http://test/api/booking/availability?serviceId=blow-dry&date=2027-01-21'));
  assert.equal(response.status, 200);
  assert.notEqual((await response.json()).availability.starts.length, 0);
  const booking = createBookingHandler(service, { getRequestContext: () => context });
  const created = await booking(new Request('http://test/api/booking', { method: 'POST', headers: { 'content-type': 'application/json', 'idempotency-key': 'blow-dry-http' }, body: JSON.stringify({ serviceId: 'blow-dry', start: '2027-01-21T09:00:00Z', ...contact }) }));
  assert.equal(created.status, 201);
  assert.equal(events.size, 2);
  assert.deepEqual([...events.values()].map((event) => event.workTrack), ['hair', 'hair']);
});
