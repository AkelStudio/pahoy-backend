import { describe, expect, it } from "vitest";
import {
  AppError,
  BadRequest,
  Conflict,
  Forbidden,
  fromZodError,
  NotFound,
  PreconditionFailed,
  PreconditionRequired,
  RateLimited,
  Unauthorized,
  ValidationError,
  zodFieldErrors,
  ERROR_CODES,
} from "./index.js";
import { mapPrismaError } from "./prisma.js";
import type { AppErrorDetails } from "./index.js";

// Prisma error classes are subtly id'd by `code` — build minimal fakes.
function fakeKnownRequestError(code: string, message: string): Error {
  const err = new Error(message) as Error & { code: string };
  (err as unknown as { name: string }).name = "PrismaClientKnownRequestError";
  Object.defineProperty(err, "code", { value: code, enumerable: true });
  return err;
}

describe("AppError hierarchy", () => {
  it("constructs with status + code + message", () => {
    const err = new NotFound("Gig not found");
    expect(err).toBeInstanceOf(AppError);
    expect(err).toBeInstanceOf(NotFound);
    expect(err.status).toBe(404);
    expect(err.code).toBe("NOT_FOUND");
    expect(err.message).toBe("Gig not found");
    expect(err.name).toBe("NotFound");
  });

  it("carries an English error code", () => {
    expect(ERROR_CODES).toMatchObject({
      badRequest: "BAD_REQUEST",
      unauthorized: "UNAUTHORIZED",
      forbidden: "FORBIDDEN",
      notFound: "NOT_FOUND",
      conflict: "CONFLICT",
      preconditionFailed: "PRECONDITION_FAILED",
      validationError: "VALIDATION_ERROR",
      preconditionRequired: "PRECONDITION_REQUIRED",
      rateLimited: "RATE_LIMITED",
      internalError: "INTERNAL_ERROR",
    });
  });

  it("all factory classes set correct status/code", () => {
    expect(new BadRequest().status).toBe(400);
    expect(new Unauthorized().status).toBe(401);
    expect(new Forbidden().status).toBe(403);
    expect(new NotFound().status).toBe(404);
    expect(new Conflict().status).toBe(409);
    expect(new PreconditionRequired().status).toBe(428);
    expect(new RateLimited().status).toBe(429);
  });

  it("PreconditionFailed carries currentVersion", () => {
    const err = new PreconditionFailed(7);
    expect(err.status).toBe(412);
    expect(err.code).toBe("PRECONDITION_FAILED");
    expect(err.currentVersion).toBe(7);
  });

  it("ValidationError carries the field-map details", () => {
    const details: AppErrorDetails = { email: ["must be a valid email"] };
    const err = new ValidationError(details);
    expect(err.status).toBe(422);
    expect(err.code).toBe("VALIDATION_ERROR");
    expect(err.details).toEqual(details);
  });

  it("allows requestId assignment", () => {
    const err = new NotFound();
    err.requestId = "req_123";
    expect(err.requestId).toBe("req_123");
  });
});

describe("Zod bug handling", () => {
  it("zodFieldErrors flattens nested paths into dotted keys", () => {
    // Build a minimal ZodError-shaped object.
    const zerr = {
      issues: [
        { path: ["email"], message: "must be a valid email" },
        { path: ["profile", "bio"], message: "too long" },
      ],
    } as unknown as Parameters<typeof zodFieldErrors>[0];
    expect(zodFieldErrors(zerr)).toEqual({
      email: ["must be a valid email"],
      "profile.bio": ["too long"],
    });
  });

  it("fromZodError returns a ValidationError with the flattened map", () => {
    const zerr = {
      issues: [{ path: ["name"], message: "required" }],
    } as unknown as Parameters<typeof fromZodError>[0];
    const err = fromZodError(zerr);
    expect(err).toBeInstanceOf(ValidationError);
    expect(err.status).toBe(422);
    expect(err.code).toBe("VALIDATION_ERROR");
    expect(err.details).toEqual({ name: ["required"] });
  });
});

describe("mapPrismaError", () => {
  it("maps P2002 unique violation → 409 Conflict", () => {
    const err = mapPrismaError(fakeKnownRequestError("P2002", "Unique constraint failed"));
    expect(err).toBeInstanceOf(Conflict);
    expect((err as AppError).status).toBe(409);
    expect((err as AppError).code).toBe("CONFLICT");
  });

  it("maps P2025 not-found → 404 NotFound by default", () => {
    const err = mapPrismaError(fakeKnownRequestError("P2025", "Record not found"));
    expect(err).toBeInstanceOf(NotFound);
    expect((err as AppError).status).toBe(404);
    expect((err as AppError).code).toBe("NOT_FOUND");
  });

  it("maps P2025 → 409 Conflict when context says so", () => {
    const err = mapPrismaError(fakeKnownRequestError("P2025", "missing"), { p2025: "conflict" });
    expect(err).toBeInstanceOf(Conflict);
    expect((err as AppError).status).toBe(409);
  });

  it("passes through non-Prisma errors", () => {
    const original = new Error("boom");
    expect(mapPrismaError(original)).toBe(original);
  });
});
