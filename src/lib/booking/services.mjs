import { plainDateParts, skopjeParts } from './client/date-format.mjs';

export const POST_SERVICE_BUFFER_MINUTES = 15;

// Optional promo windows, keyed by service ID. All values are inclusive
// Europe/Skopje plain dates (`YYYY-MM-DD`):
// - `bookableFrom` (optional): first day the service may be booked online.
// - `bookableUntil`: last day the service may be booked online (until 23:59:59 Skopje).
// - `appointmentsUntil` (optional, defaults to `bookableUntil`): last appointment date.
const promoWindows = {
  'lash-brow-package': { bookableUntil: '2027-02-28', appointmentsUntil: '2027-03-14' },
};

// Retired services stay in the catalogue so existing bookings (management
// links, emails, Calendar events) keep resolving by ID, but they are never
// offered for new online booking. Existing bookings may still be cancelled
// and rescheduled through the management flow.
// Empty for now; add an ID here to retire a service.
const retiredServiceIds = [];

const catalog = [
  ['short-hair-haircut', 'Short-hair haircut', '400–500 MKD', 30],
  ['long-hair-haircut', 'Long-hair haircut', '700–900 MKD', 30],
  ['hairstyling', 'Hairstyling', '1300–1800 MKD', 30],
  ['hair-straightening-ironing', 'Hair straightening/ironing', '500 MKD', 30],
  ['blow-dry', 'Blow-dry', '500 MKD', 30],
  ['hair-curling', 'Hair curling', '500–1500 MKD', 30],
  ['hair-coloring', 'Hair coloring', '1200–2000 MKD', 90],
  ['highlights', 'Highlights', 'from 3500 MKD', 240, 60],
  ['keratin-treatment', 'Keratin Treatment for hydration', '1500–2000 MKD', 90],
  ['makeup', 'Makeup', '1500 MKD', 60],
  ['lash-lift', 'Lash lift', '1500 MKD', 60],
  ['brow-lamination', 'Brow lamination', '1500 MKD', 60],
  ['silk-lashes', 'Silk lashes', '1500 MKD', 120],
  ['lash-brow-package', 'Package: Lash Lift and Brow Lamination', '2500 MKD', 90],
  ['balayage', 'Balayage', 'from 4500 MKD', 300, 60],
];

const PROMO_KEYS = new Set(['bookableFrom', 'bookableUntil', 'appointmentsUntil']);

/**
 * Validates and normalizes promo metadata. Throws on misconfiguration so a
 * broken promo can never silently ship. Exported for tests.
 */
export function normalizePromoWindow(promo, label = 'promo') {
  if (!promo || typeof promo !== 'object' || Array.isArray(promo)) throw new TypeError(`${label} must be an object.`);
  for (const key of Object.keys(promo)) {
    if (!PROMO_KEYS.has(key)) throw new RangeError(`Unknown ${label} field: ${key}.`);
  }
  const { bookableFrom, bookableUntil, appointmentsUntil = bookableUntil } = promo;
  for (const [key, value] of [['bookableFrom', bookableFrom], ['bookableUntil', bookableUntil], ['appointmentsUntil', appointmentsUntil]]) {
    if (key === 'bookableFrom' && value === undefined) continue;
    if (!plainDateParts(value)) throw new RangeError(`${label}.${key} must be a valid YYYY-MM-DD date.`);
  }
  if (bookableFrom !== undefined && bookableFrom > bookableUntil) throw new RangeError(`${label}.bookableFrom must not be after bookableUntil.`);
  if (appointmentsUntil < bookableUntil) throw new RangeError(`${label}.appointmentsUntil must not be before bookableUntil.`);
  return Object.freeze({ ...(bookableFrom === undefined ? {} : { bookableFrom }), bookableUntil, appointmentsUntil });
}

/** Builds the frozen catalogue; exported for misconfiguration tests. */
export function buildServiceCatalog(entries, promos = {}, retired = []) {
  const ids = new Set(entries.map(([id]) => id));
  for (const id of Object.keys(promos)) {
    if (!ids.has(id)) throw new RangeError(`Promo configured for unknown service: ${id}.`);
  }
  const retiredIds = new Set(retired);
  for (const id of retiredIds) {
    if (!ids.has(id)) throw new RangeError(`Retirement configured for unknown service: ${id}.`);
    if (Object.hasOwn(promos, id)) throw new RangeError(`Retired service must not have a promo: ${id}.`);
  }
  return Object.freeze(
    entries.map(([id, name, priceLabel, durationMinutes]) => {
      const promo = Object.hasOwn(promos, id) ? normalizePromoWindow(promos[id], `${id}.promo`) : undefined;
      return Object.freeze({ id, name, priceLabel, durationMinutes, ...(promo ? { promo } : {}), ...(retiredIds.has(id) ? { retired: true } : {}) });
    }),
  );
}

/** Every catalogue service, including retired ones kept for existing bookings. */
export const SERVICES = buildServiceCatalog(catalog, promoWindows, retiredServiceIds);

/** Catalogue services that are not retired (promo windows not applied), in catalogue order. */
export const OFFERED_SERVICES = Object.freeze(SERVICES.filter((service) => !service.retired));

const servicesById = new Map(SERVICES.map((service) => [service.id, service]));
const bookingDurationById = new Map(catalog.map(([id, _name, _priceLabel, durationMinutes, bookingDurationMinutes = durationMinutes]) => [id, bookingDurationMinutes]));
const MAKEUP_TRACK_SERVICE_IDS = new Set(['makeup', 'lash-lift', 'brow-lamination', 'silk-lashes', 'lash-brow-package']);
const workTrackByServiceId = new Map(SERVICES.map((service) => [service.id, MAKEUP_TRACK_SERVICE_IDS.has(service.id) ? 'makeup' : 'hair']));

export function getService(serviceId) {
  if (typeof serviceId !== 'string' || !servicesById.has(serviceId)) {
    throw new RangeError('serviceId must identify a confirmed service.');
  }

  return servicesById.get(serviceId);
}

export function getServiceBookingDurationMinutes(serviceId) {
  getService(serviceId);
  return bookingDurationById.get(serviceId);
}

export function getServiceWorkTrack(serviceId) {
  getService(serviceId);
  return workTrackByServiceId.get(serviceId);
}

export function getServiceOccupancyMinutes(serviceId) {
  return getServiceBookingDurationMinutes(serviceId) + POST_SERVICE_BUFFER_MINUTES;
}

const pad2 = (value) => String(value).padStart(2, '0');

/** Europe/Skopje plain date (`YYYY-MM-DD`) of an instant (Date, epoch ms, ISO string, or Temporal.Instant). */
export function skopjePlainDateOf(now) {
  const parts = skopjeParts(typeof now === 'object' && now !== null && typeof now.epochMilliseconds === 'number' ? now.epochMilliseconds : now);
  if (!parts) throw new RangeError('now must be a valid instant.');
  return `${parts.year}-${pad2(parts.month)}-${pad2(parts.day)}`;
}

/** True when a normalized promo window accepts online bookings at `now`. */
export function isPromoWindowOpenAt(promo, now) {
  const today = skopjePlainDateOf(now);
  return (promo.bookableFrom === undefined || today >= promo.bookableFrom) && today <= promo.bookableUntil;
}

/** True when the service is retired: resolvable for existing bookings, never newly bookable. */
export function isServiceRetired(serviceId) {
  return getService(serviceId).retired === true;
}

/**
 * True when the service can be booked online at `now`: never for retired
 * services, always for other non-promo services.
 */
export function isServiceBookableAt(serviceId, now) {
  const { promo, retired } = getService(serviceId);
  if (retired) {
    skopjePlainDateOf(now); // keep `now` validation consistent across services
    return false;
  }
  return !promo || isPromoWindowOpenAt(promo, now);
}

/**
 * True when an appointment for the service may be placed on the Skopje plain
 * date. Promo services allow dates up to and including `appointmentsUntil`.
 * No lower bound is applied: appointments are always in the future of a
 * booking, which itself cannot happen before `bookableFrom`.
 */
export function isAppointmentDateAllowed(serviceId, skopjeDate) {
  const { promo } = getService(serviceId);
  if (!plainDateParts(skopjeDate)) return false;
  return !promo || skopjeDate <= promo.appointmentsUntil;
}

/** Catalogue services bookable at `now` (no retired or closed promos), in catalogue order. */
export function getBookableServices(now) {
  return SERVICES.filter((service) => isServiceBookableAt(service.id, now));
}
