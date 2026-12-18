import 'server-only';

import { Temporal } from '@js-temporal/polyfill';

// Development-only fake providers mode. Both conditions are required; the flag
// is inert under any other NODE_ENV (see `isBookingFakeProvidersMode`).
export const FAKE_PROVIDERS_FLAG = 'BOOKING_FAKE_PROVIDERS';
export const FAKE_NOW_VARIABLE = 'BOOKING_FAKE_NOW';

const CLOCK_STATE = Symbol.for('glamour-studio.booking.fake-clock.v1');

function clockState(target = globalThis) {
  // Persisted on globalThis so dev hot reloads keep one "server start" anchor.
  if (!target[CLOCK_STATE]) target[CLOCK_STATE] = { startedAtMs: Date.now(), warned: new Set() };
  return target[CLOCK_STATE];
}

function warnOnce(state, key, message, warn) {
  if (state.warned.has(key)) return;
  state.warned.add(key);
  warn(message);
}

/** True only when NODE_ENV is exactly `development` and the flag is exactly `1`. */
export function isBookingFakeProvidersMode(env = process.env, nodeEnv = process.env.NODE_ENV) {
  return nodeEnv === 'development' && env?.[FAKE_PROVIDERS_FLAG] === '1';
}

function parseFakeNow(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  try { return Temporal.Instant.from(value.trim()).epochMilliseconds; } catch { return null; }
}

/**
 * The single booking clock accessor. Returns a `Date`.
 *
 * Outside fake providers mode this is the real wall clock. In fake mode with a
 * valid ISO instant in `BOOKING_FAKE_NOW`, it returns that instant plus the real
 * time elapsed since this server process first evaluated the clock, so time
 * keeps advancing. An invalid value is ignored with a one-time warning.
 */
export function getBookingNow({
  env = process.env,
  nodeEnv = process.env.NODE_ENV,
  realNow = Date.now,
  state = clockState(),
  warn = console.warn,
} = {}) {
  const real = realNow();
  if (!isBookingFakeProvidersMode(env, nodeEnv)) return new Date(real);
  const raw = env?.[FAKE_NOW_VARIABLE];
  if (raw === undefined || raw === '') return new Date(real);
  const fakeStart = parseFakeNow(raw);
  if (fakeStart === null) {
    warnOnce(state, `invalid:${raw}`, `[booking] Ignoring ${FAKE_NOW_VARIABLE}: not an ISO instant (e.g. 2027-02-28T09:00:00+01:00). Using real time.`, warn);
    return new Date(real);
  }
  return new Date(fakeStart + Math.max(0, real - state.startedAtMs));
}

/** Milliseconds the booking clock runs ahead of (or behind) real time; 0 outside fake mode. */
export function getBookingClockOffsetMs(options = {}) {
  const realNow = options.realNow ?? Date.now;
  const real = realNow();
  return getBookingNow({ ...options, realNow: () => real }).getTime() - real;
}
