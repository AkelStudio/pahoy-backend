import { describe, expect, it } from "vitest";
import {
  registerRequestSchema,
  loginRequestSchema,
  changeEmailRequestSchema,
  changePasswordRequestSchema,
  updateLocationRequestSchema,
  contractCreateRequestSchema,
  contractUpdateRequestSchema,
  chatMessageSendRequestSchema,
  mediaPresignRequestSchema,
  gigCreateRequestSchema,
  gigUpdateRequestSchema,
  skillCreateRequestSchema,
  reviewUpdateRequestSchema,
  totpVerifyRequestSchema,
  priceSchema,
  emailSchema,
  geoPointSchema,
} from "../schemas/index.js";
import { contractStatusSchema, priceTypeSchema, currencySchema } from "../enums.js";
import { CURRENCY_CATALOG } from "../currencies.js";
import { currencyListResponseSchema } from "./responses.js";

describe("auth schemas", () => {
  it("register accepts valid credentials", () => {
    const ok = registerRequestSchema.safeParse({
      username: "johndoe",
      email: "joe@example.com",
      password: "password123",
      passwordConfirm: "password123",
    });
    expect(ok.success).toBe(true);
  });

  it("register rejects mismatched passwordConfirm", () => {
    const bad = registerRequestSchema.safeParse({
      username: "johndoe",
      email: "joe@example.com",
      password: "password123",
      passwordConfirm: "different",
    });
    expect(bad.success).toBe(false);
    if (!bad.success) expect(bad.error.issues[0]!.path).toContain("passwordConfirm");
  });

  it("register rejects username with whitespace", () => {
    const bad = registerRequestSchema.safeParse({
      username: "john doe",
      email: "joe@example.com",
      password: "password123",
      passwordConfirm: "password123",
    });
    expect(bad.success).toBe(false);
  });

  it("login requires email + password", () => {
    const ok = loginRequestSchema.safeParse({ email: "a@b.com", password: "password123" });
    expect(ok.success).toBe(true);
    const bad = loginRequestSchema.safeParse({ email: "a@b.com" });
    expect(bad.success).toBe(false);
  });

  it("changeEmail requires confirm match", () => {
    const ok = changeEmailRequestSchema.safeParse({
      password: "password123",
      newEmail: "new@b.com",
      newEmailConfirm: "new@b.com",
    });
    expect(ok.success).toBe(true);
  });

  it("changePassword requires confirm match", () => {
    const bad = changePasswordRequestSchema.safeParse({
      currentPassword: "password123",
      newPassword: "newpassword456",
      newPasswordConfirm: "mismatch",
    });
    expect(bad.success).toBe(false);
  });

  it("updateLocation accepts lat/lon within range", () => {
    const ok = updateLocationRequestSchema.safeParse({ latitude: 19.43, longitude: -99.13 });
    expect(ok.success).toBe(true);
    const bad = updateLocationRequestSchema.safeParse({ latitude: 91, longitude: -99.13 });
    expect(bad.success).toBe(false);
  });

  it("totpVerify requires code or recoveryCode", () => {
    const withCode = totpVerifyRequestSchema.safeParse({ tempToken: "t", code: "123456" });
    expect(withCode.success).toBe(true);
    const withRecovery = totpVerifyRequestSchema.safeParse({ tempToken: "t", recoveryCode: "AAAA-BBBB" });
    expect(withRecovery.success).toBe(true);
    const none = totpVerifyRequestSchema.safeParse({ tempToken: "t" });
    expect(none.success).toBe(false);
  });
});

describe("price as string-decimal (NFR-9)", () => {
  it("accepts positive decimals with ≤2 dp", () => {
    expect(priceSchema.safeParse("1500.00").success).toBe(true);
    expect(priceSchema.safeParse("0.01").success).toBe(true);
    expect(priceSchema.safeParse("1500").success).toBe(true);
  });

  it("rejects non-positive, >2dp, or non-string", () => {
    expect(priceSchema.safeParse("0").success).toBe(false);
    expect(priceSchema.safeParse("-5").success).toBe(false);
    expect(priceSchema.safeParse("1.234").success).toBe(false);
    // non-string input rejected by the base schema
    expect(priceSchema.safeParse(1500).success).toBe(false);
  });

  it("rejects gig price outside decimal string format", () => {
    const ok = gigCreateRequestSchema.safeParse({
      name: "Logo",
      description: "A logo",
      price: "1500.00",
      priceType: "Fixed",
      currency: "USD",
    });
    expect(ok.success).toBe(true);
    const bad = gigCreateRequestSchema.safeParse({
      name: "Logo",
      price: 1500, // number, not string
      priceType: "Fixed",
      currency: "USD",
    });
    expect(bad.success).toBe(false);
  });

  it("requires a known currency on gig create and rejects unknown ones", () => {
    const base = { name: "Logo", description: "A logo", price: "10", priceType: "Fixed" };
    expect(gigCreateRequestSchema.safeParse({ ...base, currency: "VES" }).success).toBe(true);
    expect(gigCreateRequestSchema.safeParse(base).success).toBe(false); // required
    expect(gigCreateRequestSchema.safeParse({ ...base, currency: "EUR" }).success).toBe(false);
    expect(currencySchema.safeParse("PEN").success).toBe(true);
    expect(currencySchema.safeParse("USD").success).toBe(true);
  });
});

describe("enums are English", () => {
  it("contract status accepts only the English set", () => {
    expect(contractStatusSchema.safeParse("Proposal").success).toBe(true);
    expect(contractStatusSchema.safeParse("Propuesta").success).toBe(false);
    expect(contractStatusSchema.safeParse("Canceled").success).toBe(true);
    expect(priceTypeSchema.safeParse("Fixed").success).toBe(true);
    expect(priceTypeSchema.safeParse("Horas").success).toBe(false);
  });

  it("contract update rejects an invalid status", () => {
    const bad = contractUpdateRequestSchema.safeParse({ status: "Activo" });
    expect(bad.success).toBe(false);
  });

  it("contract update strips currency (immutable)", () => {
    const parsed = contractUpdateRequestSchema.parse({ status: "Active", currency: "USD" });
    expect("currency" in parsed).toBe(false);
  });

  it("the currency catalog describes every enum value and matches the response schema", () => {
    expect(CURRENCY_CATALOG.map((c) => c.code)).toEqual(["USD", "VES", "PEN"]);
    expect(currencyListResponseSchema.safeParse({ data: CURRENCY_CATALOG }).success).toBe(true);
  });
});

describe("domain schemas reject snake_case / wrong types", () => {
  it("contract create requires gig UUID", () => {
    const ok = contractCreateRequestSchema.safeParse({
      gig: "1c6c9f31-2b47-4c4e-9f1e-1234567890ab",
      price: "100.00",
    });
    expect(ok.success).toBe(true);
    const bad = contractCreateRequestSchema.safeParse({ gig_id: "12ab" });
    expect(bad.success).toBe(false);
  });

  it("chat message send constrains content length + optional contract", () => {
    const ok = chatMessageSendRequestSchema.safeParse({
      content: "hello",
      contract: "1c6c9f31-2b47-4c4e-9f1e-1234567890ab",
    });
    expect(ok.success).toBe(true);
    const longContent = chatMessageSendRequestSchema.safeParse({ content: "x".repeat(10001) });
    expect(longContent.success).toBe(false);
    const badContract = chatMessageSendRequestSchema.safeParse({ content: "hi", contract: "not-a-uuid" });
    expect(badContract.success).toBe(false);
  });

  it("media presign validates scope enum and requires size", () => {
    const ok = mediaPresignRequestSchema.safeParse({
      contentType: "image/png",
      scope: "gig",
      size: 1024,
    });
    expect(ok.success).toBe(true);

    const badScope = mediaPresignRequestSchema.safeParse({
      contentType: "image/png",
      scope: "avatar",
      size: 1024,
    });
    expect(badScope.success).toBe(false);

    const missingSize = mediaPresignRequestSchema.safeParse({
      contentType: "image/png",
      scope: "gig",
    });
    expect(missingSize.success).toBe(false);
  });

  it("gig update accepts partial but rejects empty", () => {
    const ok = gigUpdateRequestSchema.safeParse({ name: "New name" });
    expect(ok.success).toBe(true);
    const empty = gigUpdateRequestSchema.safeParse({});
    expect(empty.success).toBe(false);
  });

  it("skill create validates proficiency + years", () => {
    const ok = skillCreateRequestSchema.safeParse({
      name: "Postgres",
      description: "SQL",
      proficiency: 4,
      years: 3,
    });
    expect(ok.success).toBe(true);
    const badYears = skillCreateRequestSchema.safeParse({
      name: "Postgres",
      description: "SQL",
      proficiency: 4,
      years: 2,
    });
    expect(badYears.success).toBe(false);
    const badProf = skillCreateRequestSchema.safeParse({
      name: "Postgres",
      description: "SQL",
      proficiency: 6,
      years: 3,
    });
    expect(badProf.success).toBe(false);
  });

  it("review update validates satisfaction bounds", () => {
    const ok = reviewUpdateRequestSchema.safeParse({ clientSatisfaction: 5, clientReview: "great" });
    expect(ok.success).toBe(true);
    const bad = reviewUpdateRequestSchema.safeParse({ clientSatisfaction: 6 });
    expect(bad.success).toBe(false);
  });
});

describe("primitives", () => {
  it("email is case-insensitive-normalized", () => {
    const parsed = emailSchema.parse("JOE@Example.com");
    expect(parsed).toBe("joe@example.com");
  });

  it("geoPoint is [longitude, latitude]", () => {
    expect(geoPointSchema.safeParse([-99.13, 19.43]).success).toBe(true);
    expect(geoPointSchema.safeParse([19.43, -99.13]).success).toBe(false);
  });
});
