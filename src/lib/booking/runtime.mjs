import 'server-only';

import { createHash } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';

import { FAKE_PROVIDERS_FLAG, getBookingNow, isBookingFakeProvidersMode } from './clock.mjs';
import { createGoogleCalendarAdapter } from './google/calendar-adapter.mjs';
import { createFakeCalendar, createFakeNotifier } from './local/fake-providers.mjs';
import { createLocalCoordinationPorts, getLocalCoordinationState } from './local/coordination.mjs';
import { createBookingService } from './orchestration/booking-service.mjs';
import { createBookingManagementService } from './orchestration/management-service.mjs';
import { BookingError } from './orchestration/errors.mjs';
import { createResendNotifier } from './notifications/resend.mjs';
import { createProductionCoordinationPorts, createProductionRedisClient, getProductionBookingConfig } from './production/index.mjs';

const LOCAL_MODE_FLAG = 'BOOKING_LOCAL_TEST_MODE';
// v2: runtimes cached under v1 were composed before BookingError carried its
// cross-instance brand (see orchestration/errors.mjs) and must not be reused.
const RUNTIME = Symbol.for('glamour-studio.booking.runtime.v2');
const FAKE_FLAG_WARNED = Symbol.for('glamour-studio.booking.fake-flag-ignored.v1');
const FAKE_MODE_ANNOUNCED = Symbol.for('glamour-studio.booking.fake-mode-announced.v1');
const DEFAULT_FACTORIES = Object.freeze({ createGoogleCalendarAdapter, createResendNotifier });
const LOCAL_POLICY = Object.freeze({
  leadTimeMinutes: 0,
  bookingHorizonDays: 180,
  idempotencyTtlSeconds: 86_400,
  lockTimeoutMs: 5_000,
  lockLeaseMs: 60_000,
  providerOperationBudgetMs: 45_000,
  leaseSafetyMs: 5_000,
});
const LOCAL_REQUEST_CONTEXT = Object.freeze({
  subjectDigest: createHash('sha256').update('glamour-studio-localhost-tester', 'utf8').digest('hex'),
});

function unavailableRuntime() {
  return Object.freeze({
    async availability() { throw new BookingError('BOOKING_NOT_CONFIGURED', 503); },
    async book() { throw new BookingError('BOOKING_NOT_CONFIGURED', 503); },
    async managementRead() { throw new BookingError('MANAGEMENT_UNAVAILABLE', 404); },
    async managementAvailability() { throw new BookingError('MANAGEMENT_UNAVAILABLE', 404); },
    async managementReschedule() { throw new BookingError('MANAGEMENT_UNAVAILABLE', 404); },
    async managementCancel() { throw new BookingError('MANAGEMENT_UNAVAILABLE', 404); },
  });
}

const MANAGEMENT_METHODS = ['reschedulePrivateEvent', 'cancelPrivateEvent', 'reconcileCancelledPrivateEvent', 'getVerifiedAttendee'];

function composeLocalRuntime({ calendar, ports, notifier, now }) {
  const management = MANAGEMENT_METHODS.every((method) => typeof calendar[method] === 'function') ? createBookingManagementService({ calendar, ports, policy: LOCAL_POLICY, notifier, ...(now ? { now } : {}) }) : null;
  const service = createBookingService({
    calendar,
    ports, management,
    policy: LOCAL_POLICY,
    ...(now ? { now } : {}),
  });
  return Object.freeze({
    availability(input, requestContext) { return service.availability(input, requestContext ?? LOCAL_REQUEST_CONTEXT); },
    book(input, idempotencyKey, requestContext) { return service.book(input, idempotencyKey, requestContext ?? LOCAL_REQUEST_CONTEXT); },
    managementRead(secret, requestContext) { if (!management) throw new BookingError('MANAGEMENT_UNAVAILABLE', 404); return management.read(secret, requestContext ?? LOCAL_REQUEST_CONTEXT); },
    managementAvailability(secret, date, requestContext) { if (!management) throw new BookingError('MANAGEMENT_UNAVAILABLE', 404); return management.availability(secret, date, requestContext ?? LOCAL_REQUEST_CONTEXT); },
    managementReschedule(secret, input, requestContext) { if (!management) throw new BookingError('MANAGEMENT_UNAVAILABLE', 404); return management.reschedule(secret, input, requestContext ?? LOCAL_REQUEST_CONTEXT); },
    managementCancel(secret, requestContext) { if (!management) throw new BookingError('MANAGEMENT_UNAVAILABLE', 404); return management.cancel(secret, requestContext ?? LOCAL_REQUEST_CONTEXT); },
  });
}

export function createBookingRuntime({
  env = process.env,
  nodeEnv = process.env.NODE_ENV,
  calendar,
  ports,
  redis,
  now,
  notifier,
  factories = DEFAULT_FACTORIES,
} = {}) {
  // Fake providers: development only. The Google adapter and Resend client are
  // never constructed on this path, even when their credentials are present.
  if (isBookingFakeProvidersMode(env, nodeEnv)) {
    if (!globalThis[FAKE_MODE_ANNOUNCED]) {
      globalThis[FAKE_MODE_ANNOUNCED] = true;
      console.info(`[booking] Fake providers mode: in-memory calendar, notifications are logged and never sent. Booking now=${getBookingNow({ env, nodeEnv }).toISOString()}`);
    }
    return composeLocalRuntime({
      calendar: calendar ?? createFakeCalendar(),
      ports: ports ?? createLocalCoordinationPorts({ state: getLocalCoordinationState() }),
      notifier: notifier ?? createFakeNotifier(),
      now: now ?? (() => Temporal.Instant.fromEpochMilliseconds(getBookingNow({ env, nodeEnv }).getTime())),
    });
  }
  // Production guard: outside development the flag is inert. Like
  // BOOKING_LOCAL_TEST_MODE, it is ignored and composition falls through to the
  // normal fail-closed path below, so a stray flag can never enable fakes.
  if (nodeEnv !== 'development' && env?.[FAKE_PROVIDERS_FLAG] !== undefined && !globalThis[FAKE_FLAG_WARNED]) {
    globalThis[FAKE_FLAG_WARNED] = true;
    console.warn(`[booking] ${FAKE_PROVIDERS_FLAG} is ignored outside NODE_ENV=development.`);
  }
  if (env?.[LOCAL_MODE_FLAG] === '1' && nodeEnv === 'development') {
    const selectedCalendar = calendar ?? factories.createGoogleCalendarAdapter({ env });
    return composeLocalRuntime({
      calendar: selectedCalendar,
      ports: ports ?? createLocalCoordinationPorts({ state: getLocalCoordinationState() }),
      notifier: notifier ?? (env?.RESEND_API_KEY ? factories.createResendNotifier({ env }) : undefined),
      now,
    });
  }
  try {
    const config = getProductionBookingConfig(env, nodeEnv);
    const selectedCalendar = calendar ?? factories.createGoogleCalendarAdapter({ env, timeoutMs: config.policy.providerOperationBudgetMs }); const selectedPorts = ports ?? createProductionCoordinationPorts({ redis: redis ?? createProductionRedisClient({ url: config.redisUrl, token: config.redisToken }), ratePolicy: config.ratePolicy });
    const management = MANAGEMENT_METHODS.every((method) => typeof selectedCalendar[method] === 'function') ? createBookingManagementService({ calendar: selectedCalendar, ports: selectedPorts, policy: config.policy, notifier: notifier ?? factories.createResendNotifier({ env }), ...(now ? { now } : {}) }) : null;
    const service = createBookingService({
      calendar: selectedCalendar,
      ports: selectedPorts, management,
      policy: config.policy,
      ...(now ? { now } : {}),
    });
    return Object.freeze({ availability: (input, requestContext) => service.availability(input, requestContext), book: (input, idempotencyKey, requestContext) => service.book(input, idempotencyKey, requestContext), managementRead: (secret, context) => { if (!management) throw new BookingError('MANAGEMENT_UNAVAILABLE', 404); return management.read(secret, context); }, managementAvailability: (secret, date, context) => { if (!management) throw new BookingError('MANAGEMENT_UNAVAILABLE', 404); return management.availability(secret, date, context); }, managementReschedule: (secret, input, context) => { if (!management) throw new BookingError('MANAGEMENT_UNAVAILABLE', 404); return management.reschedule(secret, input, context); }, managementCancel: (secret, context) => { if (!management) throw new BookingError('MANAGEMENT_UNAVAILABLE', 404); return management.cancel(secret, context); } });
  } catch {
    return unavailableRuntime();
  }
}

export function getBookingRuntime() {
  if (!globalThis[RUNTIME]) globalThis[RUNTIME] = createBookingRuntime();
  return globalThis[RUNTIME];
}
