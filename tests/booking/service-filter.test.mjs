import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DEFAULT_SERVICE_FILTER, SERVICE_FILTERS, groupServicesByTrack, isServiceFilter } from '../../src/lib/booking/client/service-filter.mjs';
import { OFFERED_SERVICES, getServiceWorkTrack } from '../../src/lib/booking/services.mjs';
import { bookingCopy } from '../../src/lib/booking/booking-copy.js';

const ids = (group) => group.services.map((service) => service.id);
const catalogueIdsFor = (track) => OFFERED_SERVICES.filter((service) => getServiceWorkTrack(service.id) === track).map((service) => service.id);

test('filter options default to all and cover both work tracks', () => {
  assert.deepEqual(SERVICE_FILTERS, ['all', 'hair', 'makeup']);
  assert.equal(DEFAULT_SERVICE_FILTER, 'all');
  assert.equal(isServiceFilter('hair'), true);
  assert.equal(isServiceFilter('nails'), false);
});

test('all lists every offered service grouped hair first then makeup in catalogue order', () => {
  const groups = groupServicesByTrack('all');
  assert.deepEqual(groups.map((group) => group.track), ['hair', 'makeup']);
  assert.deepEqual(ids(groups[0]), catalogueIdsFor('hair'));
  assert.deepEqual(ids(groups[1]), catalogueIdsFor('makeup'));
  assert.equal(groups[0].services.length + groups[1].services.length, OFFERED_SERVICES.length);
  assert.ok(ids(groups[0]).includes('balayage'));
  assert.equal(ids(groups[0]).includes('hair-straightening-ironing'), false);
  assert.equal(groups[0].services.length, 8);
  assert.deepEqual(ids(groups[1]), ['makeup', 'lash-lift', 'brow-lamination', 'silk-lashes', 'lash-brow-package']);
  assert.deepEqual(groupServicesByTrack().map((group) => group.track), ['hair', 'makeup']);
});

test('track filters return only that track', () => {
  const hair = groupServicesByTrack('hair');
  assert.equal(hair.length, 1);
  assert.equal(hair[0].track, 'hair');
  assert.ok(hair[0].services.every((service) => getServiceWorkTrack(service.id) === 'hair'));
  const makeup = groupServicesByTrack('makeup');
  assert.equal(makeup.length, 1);
  assert.deepEqual(ids(makeup[0]), catalogueIdsFor('makeup'));
});

test('filter copy is bilingual and the service step wires an accessible pressed-button filter', async () => {
  assert.deepEqual(bookingCopy.mk.serviceFilter, { label: 'Филтрирај услуги', all: 'Сите', hair: 'Коса', makeup: 'Шминка' });
  assert.deepEqual(bookingCopy.en.serviceFilter, { label: 'Filter services', all: 'All', hair: 'Hair', makeup: 'Makeup' });
  const booking = await readFile(new URL('../../src/components/booking/BookingExperience.jsx', import.meta.url), 'utf8');
  assert.match(booking, /function ServiceFilter/);
  assert.match(booking, /aria-label=\{copy\.serviceFilter\.label\}[^>]*role="group"/);
  assert.match(booking, /aria-pressed=\{active\}/);
  assert.match(booking, /min-h-11 flex-1 rounded-full/);
  assert.match(booking, /groupServicesByTrack\(serviceFilter, bookableServices\)/);
  assert.match(booking, /aria-labelledby=\{grouped \? headingId : undefined\}/);
});
