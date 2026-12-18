import 'server-only';

import { createHash, randomUUID } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import { getAvailableStarts } from '../availability.mjs';
import { getService, getServiceOccupancyMinutes, getServiceWorkTrack, isServiceBookableAt, POST_SERVICE_BUFFER_MINUTES } from '../services.mjs';
import { getWorkingWindow, STUDIO_TIME_ZONE } from '../studio-rules.mjs';
import { BookingError, asBookingError } from './errors.mjs';
import { assertCoordinationPorts, assertLease, assertState } from './ports.mjs';

const digest = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/u;
const instant = (value) => { try { return Temporal.Instant.from(value); } catch { throw new BookingError('INVALID_REQUEST', 400); } };
const overlaps = (a, b, c, d) => Temporal.Instant.compare(a, d) < 0 && Temporal.Instant.compare(b, c) > 0;
const blocksWorkTrack = (entry, workTrack) => entry.track !== 'makeup' && entry.track !== 'hair' || entry.track === workTrack;

function validText(value, min, max) { return typeof value === 'string' && value === value.trim() && value.length >= min && value.length <= max && !CONTROL.test(value); }
function validatePolicy(policy) {
  if (!policy || !Number.isInteger(policy.leadTimeMinutes) || policy.leadTimeMinutes < 0 || !Number.isInteger(policy.bookingHorizonDays) || policy.bookingHorizonDays < 0 || !Number.isInteger(policy.idempotencyTtlSeconds) || policy.idempotencyTtlSeconds < 60 || policy.idempotencyTtlSeconds > 2_592_000 || !Number.isInteger(policy.lockTimeoutMs) || policy.lockTimeoutMs < 1 || policy.lockTimeoutMs > 30_000 || !Number.isInteger(policy.lockLeaseMs) || policy.lockLeaseMs < 1_000 || policy.lockLeaseMs > 120_000 || !Number.isInteger(policy.providerOperationBudgetMs) || policy.providerOperationBudgetMs < 1_000 || policy.providerOperationBudgetMs > 120_000 || !Number.isInteger(policy.leaseSafetyMs) || policy.leaseSafetyMs < 100 || policy.leaseSafetyMs > 30_000 || policy.lockLeaseMs <= policy.providerOperationBudgetMs + policy.leaseSafetyMs) throw new BookingError('BOOKING_NOT_CONFIGURED', 503);
  return policy;
}
function validateContact(input) {
  if (!input || Object.getPrototypeOf(input) !== Object.prototype || Object.keys(input).some((key) => !['serviceId', 'start', 'name', 'phone', 'email'].includes(key)) || !validText(input.name, 1, 80) || !validText(input.phone, 3, 40) || !validText(input.email, 3, 160) || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(input.email)) throw new BookingError('INVALID_REQUEST', 400);
}
function publicOutcome(service, start, end, notification = 'unknown') { return Object.freeze({ status: 'confirmed', serviceId: service.id, start: start.toString(), end: end.toString(), notification }); }
function replay(record, expectedOutcome) {
  if (record.state === 'confirmed' || record.state === 'confirmed_notification_pending') {
    const outcome = record.outcome;
    if (!expectedOutcome || outcome.serviceId !== expectedOutcome.serviceId || outcome.start !== expectedOutcome.start || outcome.end !== expectedOutcome.end
      || (record.state === 'confirmed_notification_pending' ? outcome.notification !== 'unknown' : !['requested', 'unknown'].includes(outcome.notification))) throw new TypeError('Idempotency provider returned an incompatible replay outcome.');
    return outcome;
  }
  if (record.state === 'conflict') throw new BookingError(record.code, 409);
  if (record.state === 'manual_review') throw new BookingError('BOOKING_UNKNOWN', 503);
  return null;
}
function validRate(rate) {
  if (!rate || typeof rate.allowed !== 'boolean' || (rate.retryAfter !== undefined && (!Number.isInteger(rate.retryAfter) || rate.retryAfter < 1 || rate.retryAfter > 300))) throw new BookingError('BOOKING_UNAVAILABLE', 503);
  return rate;
}
function providerInstant(value) { try { return instant(value); } catch { throw new BookingError('CALENDAR_UNAVAILABLE', 503); } }

export function createBookingService({ calendar, ports, policy, management, now = () => Temporal.Now.instant() }) {
  if (!calendar || typeof calendar.getBusyIntervals !== 'function' || typeof calendar.reconcilePrivateEvent !== 'function' || typeof calendar.createPrivateEvent !== 'function' || typeof calendar.listBlockingEvents !== 'function' || typeof calendar.deleteEventForCompensation !== 'function' || typeof calendar.addOrUpdateAttendee !== 'function') throw new TypeError('Calendar provider is required.');
  assertCoordinationPorts(ports); validatePolicy(policy);
  const transition = async (keyDigest, record, state, patch = {}) => {
    // Durable production adapters reconstruct target records instead of merging
    // them, so carry the event identity across the notification states explicitly.
    const requestPatch = ['confirmed_notification_pending', 'confirmed'].includes(state)
      ? { ...patch, eventId: record.eventId }
      : patch;
    const next = assertState(await ports.idempotency.transition({ keyDigest, fingerprint: record.fingerprint, expectedVersion: record.version, expectedState: record.state, state, ttlSeconds: policy.idempotencyTtlSeconds, ...requestPatch }));
    if (next.state !== state || next.version !== record.version + 1 || next.fingerprint !== record.fingerprint || (requestPatch.eventId !== undefined && next.eventId !== requestPatch.eventId) || (requestPatch.code !== undefined && next.code !== requestPatch.code) || (requestPatch.outcome !== undefined && JSON.stringify(next.outcome) !== JSON.stringify(requestPatch.outcome))) throw new TypeError('Idempotency provider returned an invalid transition.');
    return next;
  };
  const protectOperation = async (lease) => {
    const renewed = assertLease(await ports.lock.renew({ scope: 'studio-booking', owner: lease.owner, fencingToken: lease.fencingToken, leaseMs: policy.lockLeaseMs, minimumRemainingMs: policy.providerOperationBudgetMs + policy.leaseSafetyMs }));
    if (renewed.owner !== lease.owner || renewed.fencingToken !== lease.fencingToken) throw new BookingError('BOOKING_UNAVAILABLE', 503);
    await ports.lock.assertOwnership({ scope: 'studio-booking', owner: lease.owner, fencingToken: lease.fencingToken, minimumRemainingMs: policy.providerOperationBudgetMs + policy.leaseSafetyMs });
  };
  const issueManagement = async (keyDigest, record, service, start, end, input, marker) => {
    if (!management || typeof management.issueAcceptedBooking !== 'function') return;
    const prior = record.management;
    if (prior?.status === 'delivered' || prior?.attempts >= 2) return;
    try {
      // A replay may use the presented email only after Google confirms that it
      // is still the sole attendee on this exact managed event.
      const attendee = await calendar.getVerifiedAttendee?.({ eventId: record.eventId, start: start.toString(), end: end.toString(), workTrack: getServiceWorkTrack(service.id), marker: `v1:${marker}` });
      const recipient = typeof attendee === 'string' ? attendee : attendee?.email;
      if (!recipient || recipient.toLocaleLowerCase('en-US') !== input.email.toLocaleLowerCase('en-US')) return;
      const issued = await management.issueAcceptedBooking({ eventId: record.eventId, serviceId: service.id, start: start.toString(), end: end.toString(), email: recipient, marker, revokeDigest: prior?.digest });
      const nextManagement = { ...(issued.issued ? { digest: issued.digest } : {}), status: issued.delivered ? 'delivered' : 'pending', attempts: (prior?.attempts ?? 0) + 1 };
      if (record.state === 'confirmed') await transition(keyDigest, record, 'confirmed', { outcome: record.outcome, management: nextManagement });
    } catch { /* Calendar booking stays authoritative and replayable. */ }
  };
  async function availability({ serviceId, date }, requestContext) {
    let service; let window;
    try { service = getService(serviceId); window = getWorkingWindow(date); } catch { throw new BookingError('INVALID_REQUEST', 400); }
    if (!requestContext || !validText(requestContext.subjectDigest, 32, 128)) throw new BookingError('BOOKING_NOT_CONFIGURED', 503);
    const rate = validRate(await ports.rateLimit.check({ action: 'availability', subjectDigest: requestContext.subjectDigest, serviceId: service.id, date }));
    if (!rate.allowed) throw new BookingError('RATE_LIMITED', 429, { retryAfter: rate.retryAfter });
    // A promo outside its booking window has no bookable slots (same safe empty shape as beyond the horizon).
    if (!isServiceBookableAt(service.id, Temporal.Instant.from(now()))) return { serviceId: service.id, date, starts: [] };
    try { const busy = await calendar.getBusyIntervals({ timeMin: window.opening, timeMax: window.closing }); return { serviceId: service.id, date, starts: getAvailableStarts({ serviceId: service.id, date, busyIntervals: busy, constraints: { now: Temporal.Instant.from(now()).toString(), leadTimeMinutes: policy.leadTimeMinutes, bookingHorizonDays: policy.bookingHorizonDays } }) }; } catch (error) { throw error instanceof BookingError ? error : asBookingError(error); }
  }
  async function book(input, idempotencyKey, requestContext) {
    validateContact(input);
    if (!validText(idempotencyKey, 8, 512)) throw new BookingError('INVALID_IDEMPOTENCY_KEY', 400);
    if (!requestContext || !validText(requestContext.subjectDigest, 32, 128)) throw new BookingError('BOOKING_NOT_CONFIGURED', 503);
    let service; try { service = getService(input.serviceId); } catch { throw new BookingError('INVALID_REQUEST', 400); }
    const start = instant(input.start); const end = start.add({ minutes: getServiceOccupancyMinutes(service.id) }); const date = start.toZonedDateTimeISO(STUDIO_TIME_ZONE).toPlainDate().toString();
    const contactDigest = digest(`${input.name}\u0000${input.phone}\u0000${input.email}`); const rate = validRate(await ports.rateLimit.check({ action: 'booking', subjectDigest: requestContext.subjectDigest, contactDigest }));
    if (!rate.allowed) throw new BookingError('RATE_LIMITED', 429, { retryAfter: rate.retryAfter });
    let lease;
    try {
      lease = assertLease(await ports.lock.acquire({ scope: 'studio-booking', owner: randomUUID(), timeoutMs: policy.lockTimeoutMs, leaseMs: policy.lockLeaseMs }));
    } catch { throw new BookingError('BOOKING_UNAVAILABLE', 503); }
    const keyDigest = digest(idempotencyKey); const fingerprint = digest(JSON.stringify({ serviceId: service.id, start: start.toString(), contactDigest }));
    const workTrack = getServiceWorkTrack(service.id);
    const expected = { idempotencyKey, start: start.toString(), end: end.toString(), summary: `Glamour Studio: ${service.name}`, description: `Customer: ${input.name}\nPhone: ${input.phone}`, workTrack };
    const legacyExpected = { ...expected, description: `Customer: ${input.name}` };
    const replayExpected = { serviceId: service.id, start: expected.start, end: expected.end };
    try {
      await ports.lock.assertOwnership({ scope: 'studio-booking', owner: lease.owner, fencingToken: lease.fencingToken });
      let record = await ports.idempotency.get({ keyDigest });
      if (record) { record = assertState(record); if (record.fingerprint !== fingerprint) throw new BookingError('IDEMPOTENCY_MISMATCH', 409); const prior = replay(record, replayExpected); if (prior) { await issueManagement(keyDigest, record, service, start, end, input, keyDigest); return prior; } }
      else { record = assertState(await ports.idempotency.create({ keyDigest, fingerprint, state: 'pending', ttlSeconds: policy.idempotencyTtlSeconds })); if (record.fingerprint !== fingerprint) throw new BookingError('IDEMPOTENCY_MISMATCH', 409); const prior = replay(record, replayExpected); if (prior) { await issueManagement(keyDigest, record, service, start, end, input, keyDigest); return prior; } }
      let creationIntentIsRecovered = record.state === 'creation_intent';
      if (record.state === 'pending') {
        await protectOperation(lease); const busy = await calendar.getBusyIntervals({ timeMin: start.subtract({ minutes: POST_SERVICE_BUFFER_MINUTES }).toString(), timeMax: end.toString() });
        if (!Array.isArray(busy) || busy.some((entry) => !entry || typeof entry.start !== 'string' || typeof entry.end !== 'string')) throw new BookingError('CALENDAR_UNAVAILABLE', 503);
        // A closed promo window rejects new bookings like any unavailable slot; confirmed replays above stay valid.
        if (!isServiceBookableAt(service.id, Temporal.Instant.from(now())) || !getAvailableStarts({ serviceId: service.id, date, busyIntervals: busy, constraints: { now: Temporal.Instant.from(now()).toString(), leadTimeMinutes: policy.leadTimeMinutes, bookingHorizonDays: policy.bookingHorizonDays } }).includes(start.toString())) {
          try { await transition(keyDigest, record, 'conflict', { code: 'SLOT_UNAVAILABLE' }); } catch { throw new BookingError('BOOKING_UNKNOWN', 503); }
          throw new BookingError('SLOT_UNAVAILABLE', 409);
        }
        try { record = await transition(keyDigest, record, 'creation_intent'); creationIntentIsRecovered = false; } catch { throw new BookingError('BOOKING_UNKNOWN', 503); }
      }
      // Creation intent is persisted before the irreversible deterministic insert. A retry
      // may safely reissue it: the Calendar adapter verifies the deterministic ID.
      if (record.state === 'creation_intent') {
        await protectOperation(lease);
        if (creationIntentIsRecovered) {
          try {
            let reconciled;
            try { reconciled = await calendar.reconcilePrivateEvent(expected); }
            catch (error) {
              if (error?.code !== 'VERIFICATION_FAILED') throw error;
              await protectOperation(lease);
              reconciled = await calendar.reconcilePrivateEvent(legacyExpected);
            }
            record = await transition(keyDigest, record, 'event_created', { eventId: reconciled.event.id });
          } catch (error) {
            if (error?.code !== 'NOT_FOUND') throw asBookingError(error);
            await protectOperation(lease);
            let busy;
            try { busy = await calendar.getBusyIntervals({ timeMin: start.subtract({ minutes: POST_SERVICE_BUFFER_MINUTES }).toString(), timeMax: end.toString() }); } catch (availabilityError) { throw asBookingError(availabilityError); }
            if (!Array.isArray(busy) || busy.some((entry) => !entry || typeof entry.start !== 'string' || typeof entry.end !== 'string')) throw new BookingError('CALENDAR_UNAVAILABLE', 503);
            if (!getAvailableStarts({ serviceId: service.id, date, busyIntervals: busy, constraints: { now: Temporal.Instant.from(now()).toString(), leadTimeMinutes: policy.leadTimeMinutes, bookingHorizonDays: policy.bookingHorizonDays } }).includes(start.toString())) {
              try { await transition(keyDigest, record, 'conflict', { code: 'SLOT_UNAVAILABLE' }); } catch { throw new BookingError('BOOKING_UNKNOWN', 503); }
              throw new BookingError('SLOT_UNAVAILABLE', 409);
            }
          }
        }
        if (record.state !== 'creation_intent') {
          // A deterministic event was reconciled; continue through post-insert checks.
        } else {
        try { const created = await calendar.createPrivateEvent(expected); record = await transition(keyDigest, record, 'event_created', { eventId: created.event.id }); }
        catch (error) { throw asBookingError(error); }
        }
      }
      await protectOperation(lease);
      const blockers = await calendar.listBlockingEvents({ timeMin: start.toString(), timeMax: end.toString() });
      if (!Array.isArray(blockers) || blockers.some((entry) => !entry || typeof entry.id !== 'string' || typeof entry.start !== 'string' || typeof entry.end !== 'string')) throw new BookingError('CALENDAR_UNAVAILABLE', 503);
      if (blockers.some((entry) => entry.id !== record.eventId && blocksWorkTrack(entry, workTrack) && overlaps(start, end, providerInstant(entry.start), providerInstant(entry.end)))) {
        try { await protectOperation(lease); const compensation = await calendar.deleteEventForCompensation(record.eventId); if (!compensation || compensation.deleted !== true) throw new Error(); record = await transition(keyDigest, record, 'conflict', { code: 'SLOT_UNAVAILABLE' }); }
        catch { try { await transition(keyDigest, record, 'manual_review', { eventId: record.eventId, code: 'COMPENSATION_UNKNOWN' }); } catch {} throw new BookingError('BOOKING_UNKNOWN', 503); }
        throw new BookingError('SLOT_UNAVAILABLE', 409);
      }
      const base = publicOutcome(service, start, end, 'unknown');
      if (record.state === 'event_created') { try { record = await transition(keyDigest, record, 'confirmed_notification_pending', { outcome: base }); } catch { throw new BookingError('BOOKING_UNKNOWN', 503); } }
      // The persisted pending-notification state is itself the replayable safe outcome; never resend it.
      if (record.state === 'confirmed_notification_pending') {
        try { await protectOperation(lease); await calendar.addOrUpdateAttendee({ eventId: record.eventId, email: input.email, displayName: input.name }); const confirmed = publicOutcome(service, start, end, 'requested'); try { const finalized = await transition(keyDigest, record, 'confirmed', { outcome: confirmed }); await issueManagement(keyDigest, finalized, service, start, end, input, keyDigest); return finalized.outcome; } catch { return base; } }
        catch { try { const finalized = await transition(keyDigest, record, 'confirmed', { outcome: base }); await issueManagement(keyDigest, finalized, service, start, end, input, keyDigest); return finalized.outcome; } catch { return base; } }
      }
      return replay(record, replayExpected);
    } catch (error) { throw error instanceof BookingError ? error : asBookingError(error); }
    finally { try { if (lease) await lease.release({ scope: 'studio-booking', owner: lease.owner, fencingToken: lease.fencingToken }); } catch {} }
  }
  return Object.freeze({ availability, book });
}
