import { SERVICES } from '../services.mjs';

const PLAIN_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Latest selectable appointment date (`YYYY-MM-DD`) for a service, or '' when
 * uncapped. Promo services are capped at their `appointmentsUntil`; an existing
 * cap (`existingMax`) wins when it is earlier. Pure, so render stays
 * hydration-safe.
 */
export function appointmentDateMax(serviceId, existingMax = '') {
  const promoMax = SERVICES.find((item) => item.id === serviceId)?.promo?.appointmentsUntil ?? '';
  const caps = [promoMax, existingMax].filter((value) => typeof value === 'string' && PLAIN_DATE.test(value));
  return caps.length ? caps.sort()[0] : '';
}

/** Drops quick-rail dates after `max` (plain-date strings compare lexically). */
export function capDateOptions(dates, max) {
  return max ? dates.filter((date) => date.value <= max) : dates;
}

/** True when a selected plain date lies within the optional `max`. */
export function isDateWithinMax(date, max) {
  return !date || !max || date <= max;
}
