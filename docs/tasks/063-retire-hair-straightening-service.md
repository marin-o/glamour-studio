# Retire the hair straightening/ironing service

Status: DONE
Depends on: None
Owner: AI-assisted implementation
Approver: Owner

## Goal

Stop offering "Пеглање" / Hair straightening/ironing (`hair-straightening-ironing`,
500 MKD, 30 min) for online booking, while existing bookings for it keep working.

## Owner decisions

- 2026-12-18, relayed by the maintainer: "in the hair part, we don't have
  фенирање for 500den". The maintainer confirmed this means removing the
  500 MKD Пеглање service.

## Current repo notes

- Review posture: `none`. Catalogue change on the existing model; the risk is
  breaking existing bookings that reference the ID, covered by tests below.
- Existing Calendar bookings, management links, and emails resolve the service
  by ID, so the ID must stay resolvable (retired, not deleted).

## Acceptance criteria

- [x] The service no longer appears in the booking list, filters, or homepage
  copy, and `?service=hair-straightening-ironing` is ignored.
- [x] New availability/booking requests for it are refused like an expired promo
  (empty starts / `409 SLOT_UNAVAILABLE`).
- [x] Existing bookings for it still render, cancel, and reschedule in
  `/booking/manage` and emails keep their name.
- [x] Other services, IDs, prices, durations, order, and work tracks unchanged.
- [x] Booking tests, targeted lint, and production build pass.

## Completion notes

- Transition: start at 2026-12-18
- Completed: `retiredServiceIds` in `services.mjs` marks the entry
  `retired: true` (load-time validated); `OFFERED_SERVICES` and
  `isServiceBookableAt` exclude it, so `/booking`, filters, `?service=`, public
  availability (empty) and create (`409 SLOT_UNAVAILABLE`) refuse it through
  the existing promo path. `SERVICES`, names, and email labels still resolve it
  for existing bookings; management reschedule/cancel tested. Homepage hair
  copy now "фризура и виткање" / "styling and curling".
- Validation: `pnpm test:booking` 197/199 (same 2 pre-existing failures); ESLint
  clean; `pnpm build` passed. No rendered check (conservative policy).
- Transition: complete at 2026-12-18. Approved by: Owner (push instruction
  relayed by the maintainer).
- Reverted by task 064 on 2026-12-24: the owner wanted Пеглање kept and a
  missing Фенирање service added.
