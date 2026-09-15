import { expect } from "vitest";

/**
 * Server-internal field names that must never appear in an HTTP response
 * (ADR 0010). Keys intentionally exposed — `userId`, `isActive`, `version`,
 * `documentId`, `attachment`, `secret` (TOTP setup) — are NOT listed.
 */
export const INTERNAL_FIELD_NAMES: readonly string[] = [
  // credentials / secrets
  "passwordHash",
  "secretEncrypted",
  "rawRefresh",
  "refreshHash",
  "tokenHash",
  "codeHash",
  // session internals
  "familyId",
  "replacedById",
  "rotatedFromId",
  "revokedAt",
  "expiresAt",
  // 2FA anti-bruteforce internals
  "failedAttempts",
  "lockedUntil",
  "usedAt",
  // idempotency internals
  "keyHash",
  "requestHash",
  "responseBody",
  // chat dedupe key (the public field is `id`)
  "messageId",
  // anonymity flag
  "isAnonymous",
];

/** Recursively collect every object key reachable in a JSON-ish value. */
function collectKeys(value: unknown, acc: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, acc);
    return acc;
  }
  if (value !== null && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      acc.add(key);
      collectKeys(nested, acc);
    }
  }
  return acc;
}

/**
 * Assert a response body exposes no internal fields, at any nesting depth
 * (covers list envelopes, `data[]`, nested `user`/`talentInfo`, etc.).
 */
export function expectNoInternalFields(body: unknown): void {
  const keys = [...collectKeys(body)];
  const leaked = keys.filter((key) => INTERNAL_FIELD_NAMES.includes(key));
  expect(leaked, `response leaked internal field(s): ${leaked.join(", ")}`).toEqual([]);
}

/** Assert the exact top-level keys of an object response. */
export function expectExactKeys(body: unknown, keys: string[]): void {
  expect(Object.keys(body as object).sort()).toEqual([...keys].sort());
}
