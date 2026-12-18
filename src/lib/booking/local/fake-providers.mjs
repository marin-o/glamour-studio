import 'server-only';

import { createHash } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';

import { normalizeBusyIntervals } from '../availability.mjs';
import { eventIdFromIdempotencyKey } from '../google/calendar-adapter.mjs';
import { GoogleCalendarError } from '../google/errors.mjs';

// Development-only stand-ins for Google Calendar and Resend. They mirror the
// calendar port the Google adapter implements (same inputs, outputs, error
// codes, private marker and work-track semantics) but keep everything in
// process memory and never touch the network.

const FAKE_CALENDAR_STATE = Symbol.for('glamour-studio.booking.fake-calendar.v1');
const PRIVATE_MARKER = /^v1:[a-f0-9]{64}$/;
const WORK_TRACKS = new Set(['makeup', 'hair']);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

const digest = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const markerFor = (idempotencyKey) => `v1:${digest(idempotencyKey)}`;
const invalid = (message) => new GoogleCalendarError('VALIDATION_FAILED', message);
const mismatch = () => new GoogleCalendarError('VERIFICATION_FAILED', 'Fake calendar event verification did not match.');
const notFound = (operation) => new GoogleCalendarError('NOT_FOUND', 'The fake calendar event was not found.', { status: 404, ...(operation ? { operation } : {}) });

function instant(value, label) {
  if (typeof value !== 'string') throw invalid(`${label} must be an ISO instant.`);
  try { return Temporal.Instant.from(value); } catch { throw invalid(`${label} must be an ISO instant.`); }
}

export function createFakeCalendarState() {
  return { events: new Map(), etagCounter: 0 };
}

export function getFakeCalendarState(target = globalThis) {
  if (!target[FAKE_CALENDAR_STATE]) target[FAKE_CALENDAR_STATE] = createFakeCalendarState();
  return target[FAKE_CALENDAR_STATE];
}

/** Same rule as the Google adapter's event listing: only fully marked private events keep their track. */
function workTrackForEvent(event) {
  return event.visibility === 'private' && PRIVATE_MARKER.test(event.marker ?? '') && WORK_TRACKS.has(event.workTrack) ? event.workTrack : 'unknown';
}

function publicEvent(event) {
  return Object.freeze({ id: event.id, start: event.start, end: event.end, status: event.status });
}

function verify(event, expected) {
  if (!event || event.status === 'cancelled' || event.visibility !== 'private' || event.summary !== expected.summary
    || event.description !== expected.description || event.marker !== expected.marker || event.workTrack !== expected.workTrack
    || Temporal.Instant.compare(Temporal.Instant.from(event.start), expected.start) !== 0
    || Temporal.Instant.compare(Temporal.Instant.from(event.end), expected.end) !== 0) throw mismatch();
  return publicEvent(event);
}

function managedIdentity(event, input) {
  return event && event.status !== 'cancelled' && event.visibility === 'private' && event.marker === input.marker && event.workTrack === input.workTrack;
}

function privateEventInput(input) {
  if (!input || typeof input !== 'object' || typeof input.idempotencyKey !== 'string') throw invalid('Private event details are invalid.');
  const start = instant(input.start, 'Event start'); const end = instant(input.end, 'Event end');
  if (Temporal.Instant.compare(end, start) <= 0 || typeof input.summary !== 'string' || !input.summary.trim()
    || (input.description !== undefined && typeof input.description !== 'string') || !WORK_TRACKS.has(input.workTrack)) throw invalid('Private event details are invalid.');
  return {
    eventId: eventIdFromIdempotencyKey(input.idempotencyKey), start, end, summary: input.summary,
    description: input.description ?? '', marker: markerFor(input.idempotencyKey), workTrack: input.workTrack,
  };
}

export function createFakeCalendar({ state = getFakeCalendarState() } = {}) {
  if (!state || !(state.events instanceof Map)) throw new TypeError('Fake calendar state is invalid.');
  const nextEtag = () => `"fake-${++state.etagCounter}"`;
  const live = (eventId) => state.events.get(eventId);

  async function listBlockingEvents({ timeMin, timeMax } = {}) {
    const min = instant(timeMin, 'Blocking event timeMin'); const max = instant(timeMax, 'Blocking event timeMax');
    if (Temporal.Instant.compare(max, min) <= 0) throw invalid('Blocking event timeMax must be after timeMin.');
    const blockers = [];
    for (const event of state.events.values()) {
      if (event.status === 'cancelled' || event.transparency === 'transparent') continue;
      const start = Temporal.Instant.from(event.start); const end = Temporal.Instant.from(event.end);
      if (Temporal.Instant.compare(start, max) < 0 && Temporal.Instant.compare(end, min) > 0) {
        blockers.push(Object.freeze({ id: event.id, start: event.start, end: event.end, track: workTrackForEvent(event), allDay: false }));
      }
    }
    blockers.sort((a, b) => Temporal.Instant.compare(Temporal.Instant.from(a.start), Temporal.Instant.from(b.start)));
    return Object.freeze(blockers);
  }

  return Object.freeze({
    listBlockingEvents,
    async getBusyIntervals(input) {
      const blockers = await listBlockingEvents(input);
      return Object.freeze(normalizeBusyIntervals(blockers.map(({ start, end, track }) => ({ start, end, track }))));
    },
    async reconcilePrivateEvent(input) {
      const expected = privateEventInput(input);
      const event = live(expected.eventId);
      if (!event) throw notFound();
      return { event: verify(event, expected) };
    },
    async createPrivateEvent(input) {
      const expected = privateEventInput(input);
      const existing = live(expected.eventId);
      if (existing) return { event: verify(existing, expected), outcome: 'duplicate' };
      const event = {
        id: expected.eventId, summary: expected.summary, description: expected.description, visibility: 'private', status: 'confirmed',
        start: expected.start.toString(), end: expected.end.toString(), marker: expected.marker, workTrack: expected.workTrack,
        attendees: [], etag: nextEtag(),
      };
      state.events.set(event.id, event);
      return { event: publicEvent(event), outcome: 'created' };
    },
    async addOrUpdateAttendee({ eventId, email, displayName } = {}) {
      if (typeof email !== 'string' || !EMAIL.test(email) || (displayName !== undefined && typeof displayName !== 'string')) throw invalid('Attendee details are invalid.');
      const event = live(eventId);
      if (!event) throw notFound('invitation');
      const identity = email.toLocaleLowerCase('en-US');
      event.attendees = [...event.attendees.filter((item) => item.email.toLocaleLowerCase('en-US') !== identity), { email, ...(displayName ? { displayName } : {}) }];
      event.etag = nextEtag();
      return Object.freeze({ eventId, notificationPolicy: 'sendUpdates=none' });
    },
    async getVerifiedAttendee(input = {}) {
      const event = live(input.eventId);
      if (!event) throw notFound('management-attendee');
      if (!managedIdentity(event, input) || event.start !== instant(input.start, 'Event start').toString() || event.end !== instant(input.end, 'Event end').toString()) throw mismatch();
      const attendees = event.attendees.filter((item) => EMAIL.test(item.email));
      if (attendees.length !== 1) throw mismatch();
      return Object.freeze({ email: attendees[0].email, etag: event.etag });
    },
    async reconcileCancelledPrivateEvent(input = {}) {
      const event = live(input.eventId);
      if (!event || event.status === 'cancelled') return Object.freeze({ cancelled: true });
      if (!managedIdentity(event, input)) throw mismatch();
      return Object.freeze({ cancelled: false });
    },
    async reschedulePrivateEvent(input = {}) {
      const start = instant(input.start, 'Event start'); const end = instant(input.end, 'Event end');
      if (Temporal.Instant.compare(end, start) <= 0) throw invalid('Managed event update is invalid.');
      const event = live(input.eventId);
      if (!event) throw notFound('management-reschedule');
      if (event.etag !== input.etag) throw new GoogleCalendarError('VERIFICATION_FAILED', 'Fake calendar event changed before update.');
      if (!managedIdentity(event, input)) throw mismatch();
      event.start = start.toString(); event.end = end.toString(); event.etag = nextEtag();
      return Object.freeze({ eventId: event.id, start: event.start, end: event.end });
    },
    async cancelPrivateEvent(input = {}) {
      const event = live(input.eventId);
      if (!event) throw notFound('management-cancel');
      if (event.etag !== input.etag) throw new GoogleCalendarError('VERIFICATION_FAILED', 'Fake calendar event changed before cancellation.');
      if (!managedIdentity(event, input)) throw mismatch();
      event.status = 'cancelled'; event.etag = nextEtag();
      return Object.freeze({ cancelled: true, notificationPolicy: 'sendUpdates=all' });
    },
    async deleteEventForCompensation(eventId) {
      const deleted = state.events.delete(eventId);
      return Object.freeze({ deleted, notificationPolicy: 'sendUpdates=none' });
    },
  });
}

/**
 * Notification stub: sends nothing. Logs one line with kind, service and time
 * only (never the recipient). For confirmations it includes the local
 * management path so a local tester can open the in-memory booking.
 */
export function createFakeNotifier({ log = console.info } = {}) {
  return Object.freeze({
    async send({ kind, serviceId, start, manageUrl } = {}) {
      const manage = typeof manageUrl === 'string' && manageUrl.includes('#') ? ` manage=/booking/manage#${manageUrl.split('#')[1]}` : '';
      log(`[booking:fake-notifier] not sent kind=${kind} service=${serviceId} start=${start}${manage}`);
      return Object.freeze({ delivered: true });
    },
  });
}
