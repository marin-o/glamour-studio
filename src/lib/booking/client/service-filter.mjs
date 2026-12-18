import { OFFERED_SERVICES, getServiceWorkTrack } from '../services.mjs';

export const SERVICE_TRACK_ORDER = Object.freeze(['hair', 'makeup']);
export const SERVICE_FILTERS = Object.freeze(['all', ...SERVICE_TRACK_ORDER]);
export const DEFAULT_SERVICE_FILTER = 'all';

export function isServiceFilter(value) {
  return SERVICE_FILTERS.includes(value);
}

// Groups services by work track (hair first, then makeup), keeping catalogue
// order inside each group. A track filter returns only that track's group;
// "all" (or any unknown value) returns every non-empty group.
export function groupServicesByTrack(filter = DEFAULT_SERVICE_FILTER, services = OFFERED_SERVICES) {
  const tracks = filter === 'all' || !isServiceFilter(filter) ? SERVICE_TRACK_ORDER : [filter];
  return tracks
    .map((track) => ({ track, services: services.filter((service) => getServiceWorkTrack(service.id) === track) }))
    .filter((group) => group.services.length > 0);
}
