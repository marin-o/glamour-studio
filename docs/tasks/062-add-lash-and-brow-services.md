# Add lash and brow services and a promo package

Status: DONE
Depends on: None
Owner: AI-assisted implementation
Approver: Owner

## Goal

Add three lash/brow services and one discounted package to the bookable
catalogue, in Macedonian and English, so customers can book them online.

## Owner decisions

- Requested by the salon on 2026-12-18 (relayed by the site maintainer):
  - Lash lift / Ламинирање на трепки: 1500 MKD.
  - Brow lamination / Ламинирање на веѓи: 1500 MKD.
  - Silk lashes / Свилени трепки: 1500 MKD.
  - Package: Lash Lift and Brow Lamination / Пакет ламинирање на трепки и веѓи:
    2500 MKD.
- The makeup artist performs all four: they use the existing `makeup` work
  track (overlap with hair, block makeup).
- **Owner-confirmed durations (2026-12-18):** lash lift 60 min, brow
  lamination 60 min, silk lashes 120 min, package 90 min (the two treatments
  partly overlap). Earlier provisional values were 60/60/90/120. The artist is
  occupied for the whole duration (no shorter booking duration).

## Current repo notes

- Catalogue: `src/lib/booking/services.mjs` (IDs, price labels, durations,
  work-track map, which currently treats only `makeup` as makeup-track).
- Localized names: `src/lib/booking/booking-copy.js` `serviceNames` and the
  separate name map in `src/lib/booking/notifications/resend.mjs`.
- Homepage service groups: `src/lib/homepage-copy.js` (makeup group copy).
- Review posture: `none`. Additive catalogue entries on the existing work-track
  model; no concurrency, schema-shape, or coordination logic change.
- Implementation delegated to a general-purpose Claude Code subagent because
  the Luna/Terra role agents are not available in this harness.

## Acceptance criteria

- [x] The four services are bookable with the prices and provisional durations above.
- [x] All four map to the `makeup` work track.
- [x] Macedonian and English names appear in the booking flow and in booking emails.
- [x] Homepage makeup group copy mentions lashes and brows.
- [x] Existing IDs, prices, durations, and order of current services are unchanged.
- [x] Focused booking tests, targeted lint, and the production build pass.
- [x] Owner confirms final durations (silk lashes 120, package 90; applied in code).
- [x] Owner accepts the rendered booking flow (owner click-through in Helium plus owner-requested Playwright run; push approved 2026-12-18).

- [x] Service step has a three-option filter: All / Hair / Makeup
  (Сите / Коса / Шминка); Hair and Makeup show only that work track's services.
- [x] "All" lists every service grouped hair first, then makeup, with a visible
  divider between the two groups.
- [x] Filter is accessible (keyboard, pressed/selected state announced), follows
  `DESIGN.md`, and does not break selection state when switching filters.

## Scope extension (2026-12-18)

- Owner/maintainer request: add the All / Hair / Makeup filter to the booking
  service step. Kept in this task because it is the same service-selection
  outcome. Grouping uses the existing `makeup` / `hair` work tracks.

- [x] Promo package expiry: bookable only until 2027-02-28 23:59 Europe/Skopje
  (hidden from the list and rejected by the server afterwards); package
  appointments may be placed on dates up to and including 2027-03-14.
- [x] Implemented as a reusable, data-driven promo window on catalogue entries
  (optional start, last bookable day, last appointment day, all Skopje dates),
  not a package-specific special case; promo services carry a small bilingual
  "Promo" marker in the service list.
- [x] Expiry is evaluated at request time (no rebuild/redeploy needed) and is
  covered by deterministic clock-injected tests.

## Scope extension: promo expiry (2026-12-18)

- Owner: the package promo ends at the end of February 2027. The maintainer
  chose a two-week appointment grace so customers who book in February can
  still get a slot shortly after: last bookable moment 2027-02-28 23:59
  Skopje, last appointment date 2027-03-14.
- Maintainer: build it as a reusable promo feature for future offers.

## Non-goals

- Deployment, live booking writes, pushing commits, or UI redesign.

## Completion notes

- Transition: start at 2026-12-18

- Completed: Added `lash-lift`, `brow-lamination`, `lash-brow-package`, and
  `silk-lashes` after `makeup` in `services.mjs`; an explicit
  `MAKEUP_TRACK_SERVICE_IDS` set now drives the work-track map. Added bilingual
  names to `booking-copy.js` and the Resend email map, and updated the homepage
  makeup group to "Шминка, трепки и веѓи" / "Makeup, lashes & brows".
  Tests updated in `availability`, `booking-flow` (catalogue count 10 → 14), and
  `booking-static-contract`; a new check confirms `lash-lift` is blocked by a
  makeup-track interval and not by a hair-track one.
- Validation: `pnpm test:booking` 151/153 pass; the 2 failures are the known
  pre-existing stale contracts (booking page title now from `bookingSeo`;
  `homepageHeroMedia` in layout) and touch no changed file. Targeted ESLint
  clean. `pnpm build` passed.
- Open: final durations from the owner; rendered booking-flow acceptance; no
  deploy, commit, or push.
- Filter: added `src/lib/booking/client/service-filter.mjs` (track grouping via
  `getServiceWorkTrack`), an `aria-pressed` All / Hair / Makeup pill group in
  the service step, labelled hair-then-makeup groups under All, bilingual
  `serviceFilter` copy, and `tests/booking/service-filter.test.mjs`. DESIGN.md
  Booking Experience updated.
- Durations: applied owner-confirmed silk lashes 120 / package 90.
- Validation (final): `pnpm test:booking` 155/157 (same 2 pre-existing stale
  contract failures); targeted ESLint clean; `pnpm build` passed. Local dev
  server on 127.0.0.1:3000 opened for owner click-through.
- Layout/hydration: package moved last; the odd last card in a group spans both
  columns. Fixed a pre-existing hydration mismatch (Chromium builds without
  Macedonian Intl data rendered "Dec 18" vs server "18 дек.") by replacing
  locale-dependent labels with `src/lib/booking/client/date-format.mjs`
  (fixed bilingual month/weekday tables, Skopje numeric parts). Slot times are
  now always 24-hour. 160/162 booking tests at that point.
- Promo window: reusable `promoWindows` config + load-time validation and
  clock-injected helpers in `services.mjs`; appointment-date cap in
  `availability.mjs`; booking-window checks for availability and create in
  `orchestration/booking-service.mjs`; `/booking` computes bookable IDs per
  request; "Промо" chip. 172/174 tests (same 2 pre-existing failures).
  Interrupted bookings recovered after the window closes are not re-rejected
  (window decided at first acceptance).
- Fake providers: owner requested a Playwright click-through on 2026-12-18
  that must not create real Calendar events or email. Added dev-only
  `BOOKING_FAKE_PROVIDERS=1` (requires `NODE_ENV=development`; ignored with a
  warning otherwise) with an in-memory calendar, a logging notifier, and
  `BOOKING_FAKE_NOW` advancing clock (`src/lib/booking/clock.mjs`,
  `src/lib/booking/local/fake-providers.mjs`, `runtime.mjs`). Run it with real
  Google/Resend env vars overridden by dummy `x` values. Date picker and quick
  rail are capped at a promo's `appointmentsUntil`.
- Review: one adversarial review (general-purpose Opus standing in for Sol
  high) found no blockers. Applied: `/booking` calls `await connection()` so
  promo expiry can never be served from a static shell (pinned in the static
  contract test). Accepted nits, not changed: an expired-while-open promo shows
  the generic "slot taken" message; typed dates past the cap and the
  management reschedule rail show "no times" instead of a promo-specific note.
- Playwright click-through (fake mode, 2026-12-18): All/Hair/Makeup filters,
  grouping, odd-last `col-span-2`, Promo chip, no hydration warnings; package
  booking confirmed (notifier "not sent") and makeup-track blocking with hair
  unaffected. Fake now 2027-02-28 23:50 Skopje: rail starts 28 Feb, picker max
  2027-03-14, 13 package starts on 03-14 and 0 on 03-15 (makeup unaffected), a
  2 March package booking accepted. After the clock crossed midnight: package
  absent from `/booking` and from the `?service=` deep link; the existing
  2 March booking rescheduled to 4 March (200).
- Bug found in the click-through (pre-existing, also plausible in
  production): live `POST /api/booking` returned `503 CALENDAR_UNAVAILABLE` for
  every runtime error (expired promo, invalid email, unknown service) because
  the `globalThis`-cached runtime and the route handler came from different
  Next bundle copies and `instanceof BookingError` failed. Fixed with a shared
  marker + `Symbol.hasInstance` in `orchestration/errors.mjs` and a bumped
  runtime cache key; regression test `booking-runtime-bundles.test.mjs` loads
  two module copies. Live re-check: expired promo 409 (replay 409), invalid
  email 400.
- Validation (final): `pnpm test:booking` 186/188 (same 2 pre-existing
  stale-contract failures); ESLint clean on all changed/new src and test
  files; `pnpm build` passed with `/booking` dynamic.
- Price localization: Macedonian price chips rendered the English "from";
  added `localizedPriceLabel` in `booking-copy.js` (`from ` → `од ` for `mk`)
  at all three render sites, with `tests/booking/price-label.test.mjs`. Public
  `priceLabel` is unchanged; emails render no prices.
- Validation (final): `pnpm test:booking` 187/189 (same 2 pre-existing
  failures); ESLint clean; `pnpm build` passed.
- Transition: complete at 2026-12-18. Approved by: Owner (rendered review and
  push instruction relayed by the site maintainer). Deployment follows the
  push to `master`.
