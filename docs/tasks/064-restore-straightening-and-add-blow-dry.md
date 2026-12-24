# Restore straightening and add blow-dry

Status: DONE
Depends on: None
Owner: AI-assisted implementation
Approver: Owner

## Goal

Undo task 063's retirement of "Пеглање" and add a separate "Фенирање" service.

## Owner decisions

- 2026-12-24, relayed by the maintainer: Пеглање should be returned, and
  Фенирање added at 500 MKD with the same 30-minute duration as Пеглање.
  Task 063 misread the earlier message "we don't have фенирање for 500den" as
  a removal; it meant the blow-dry service was missing.
- New service: `blow-dry`, "Фенирање" / "Blow-dry", 500 MKD, 30 min, hair
  track, listed directly after Пеглање.
- Emails previously named Hairstyling "Фенирање"; it now says "Фризура" to
  match the site and avoid two services with one name.

## Current repo notes

- Review posture: `none`. Additive catalogue change plus un-retiring an ID on
  the existing model; covered by tests.
- Keep the reusable retired-service mechanism from 063 with an empty list.

## Acceptance criteria

- [x] `hair-straightening-ironing` is offered and bookable again.
- [x] `blow-dry` is bookable at 500 MKD / 30 min on the hair track, after Пеглање.
- [x] Names are correct in both languages in the booking flow and emails, and
  Hairstyling's email name is "Фризура".
- [x] Homepage hair copy mentions straightening and blow-dry again.
- [x] Booking tests, targeted lint, and production build pass.

## Completion notes

- Transition: start at 2026-12-24
- Completed: `retiredServiceIds` is empty (mechanism kept); added `blow-dry`
  after `hair-straightening-ironing`; bilingual site and email names; email
  Hairstyling now "Фризура"; homepage hair copy "пеглање, фенирање и виткање".
  Hair group has 10 services, so no lone full-width card there.
- Validation: `pnpm test:booking` 195/197 (same 2 pre-existing failures);
  ESLint clean; `pnpm build` passed. No rendered check.
- Follow-up: retirement is now tested only via `buildServiceCatalog` fixtures,
  because orchestration/HTTP/management read the real catalogue.
- Transition: complete at 2026-12-24. Approved by: Owner (push instruction
  relayed by the maintainer).
