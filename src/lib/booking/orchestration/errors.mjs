import 'server-only';

// Next.js compiles each route (and each dev hot-reload generation) into its own
// module instance, while the booking runtime is a globalThis singleton. An error
// thrown by a runtime built from another instance of this module would fail a
// plain prototype `instanceof` check and be remapped to CALENDAR_UNAVAILABLE, so
// recognition uses a process-wide brand instead of class identity.
const BRAND = Symbol.for('glamour-studio.booking.error.v1');

export class BookingError extends Error {
  constructor(code, status = 503, options = {}) {
    super(code.replaceAll('_', ' ').toLowerCase());
    this.name = 'BookingError'; this.code = code; this.status = status;
    this.retryAfter = options.retryAfter;
    Object.defineProperty(this, BRAND, { value: true });
  }

  static [Symbol.hasInstance](value) {
    return Boolean(value) && typeof value === 'object' && value[BRAND] === true && typeof value.code === 'string' && Number.isInteger(value.status);
  }
}

export function asBookingError(error) {
  if (error instanceof BookingError) return error;
  const code = error?.code;
  if (code === 'AUTHORIZATION_FAILED') return new BookingError('CALENDAR_UNAVAILABLE', 503);
  if (code === 'QUOTA_EXCEEDED' || code === 'RATE_LIMITED') return new BookingError('RATE_LIMITED', 429, { retryAfter: 60 });
  return new BookingError('CALENDAR_UNAVAILABLE', 503);
}
