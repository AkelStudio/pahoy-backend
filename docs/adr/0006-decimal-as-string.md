# ADR 0006 — Money stored as `Decimal(12,2)`, serialized as a string

## Status

Accepted.

## Context

Prices must not suffer binary floating-point rounding. The legacy API returned
`price` as a JSON number (`format: decimal`), which forces the client into
floating-point arithmetic.

## Decision

- Storage: Prisma `Decimal @db.Decimal(12, 2)`.
- Wire format: **string** (e.g. `"1500"`), never a JSON number.
- Inputs accept a decimal string matching `^\d{1,10}(\.\d{1,2})?$` and `> 0`.
  A number is rejected (`422`).
- No zero-padding is applied: a value stored as `1500.00` serializes as `"1500"`
  (Prisma `Decimal.toString()` semantics).

## Consequences

- Clients should treat prices as strings (or parse to a decimal library), format
  for display themselves, and never use `parseFloat` for arithmetic on money.
- Contract `price` may be `null` (until accepted/priced); gig `price` is always
  present.
