import { z } from "zod";
import { priceTypeSchema, contractStatusSchema, proficiencySchema, yearsExperienceSchema } from "../enums.js";

/**
 * Shared Zod primitives + per-domain schemas (design §3.2/§3.3, requirements
 * §5). All object keys are camelCase (JS-idiomatic contract); `price` is the
 * string-decimal money format (NFR-9); enum values are English.
 */

export const uuidSchema = z.string().uuid({ message: "must be a valid UUID" });

export const usernameSchema = z
  .string({ message: "username is required" })
  .trim()
  .min(3, "username must be at least 3 characters")
  .max(150, "username must be at most 150 characters")
  .regex(/^\S+$/, "username cannot contain whitespace");

export const emailSchema = z
  .string({ message: "email is required" })
  .trim()
  .toLowerCase()
  .email({ message: "must be a valid email address" })
  .max(254, "email must be at most 254 characters");

/** Password: 8–128 chars, must contain letter + number. */
export const passwordSchema = z
  .string({ message: "password is required" })
  .min(8, "password must be at least 8 characters")
  .max(128, "password must be at most 128 characters")
  .regex(/[a-zA-Z]/, "password must contain a letter")
  .regex(/[0-9]/, "password must contain a number");

/**
 * Money as a string: 1–10 integer digits, optional 2-decimal fraction,
 * always > 0. Example `"1500.00"`.
 */
export const priceSchema = z
  .string({ message: "price is required" })
  .regex(/^\d{1,10}(\.\d{1,2})?$/, "price must be a positive decimal string with at most 2 decimal places")
  .refine((s) => {
    const n = Number(s);
    return Number.isFinite(n) && n > 0;
  }, "price must be greater than zero");

/** Latitude −90..90 (accepts string or number). */
export const latitudeSchema = z.preprocess(
  (v) => (typeof v === "string" ? Number(v) : v),
  z.number().min(-90).max(90),
);

/** Longitude −180..180 (accepts string or number). */
export const longitudeSchema = z.preprocess(
  (v) => (typeof v === "string" ? Number(v) : v),
  z.number().min(-180).max(180),
);

/** Geo point: `[longitude, latitude]` (design §4.6). */
export const geoPointSchema = z.tuple([longitudeSchema, latitudeSchema]);

/** IANA-ish string or opaque short label for `scope`. */
export const mediaScopeSchema = z.enum(["profile", "gig", "message"]);
export type MediaScope = z.infer<typeof mediaScopeSchema>;

/* --------------------- Auth (§5.2, §5.3) --------------------- */

export const registerRequestSchema = z
  .object({
    username: usernameSchema,
    email: emailSchema,
    password: passwordSchema,
    passwordConfirm: passwordSchema,
  })
  .refine((d) => d.password === d.passwordConfirm, {
    message: "passwords do not match",
    path: ["passwordConfirm"],
  });
export type RegisterRequest = z.infer<typeof registerRequestSchema>;

export const loginRequestSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

export const refreshRequestSchema = z.object({
  refreshToken: z.string().min(1, "refreshToken is required"),
});

export const logoutRequestSchema = refreshRequestSchema;

export const changeEmailRequestSchema = z
  .object({
    password: passwordSchema,
    newEmail: emailSchema,
    newEmailConfirm: emailSchema,
  })
  .refine((d) => d.newEmail === d.newEmailConfirm, {
    message: "emails do not match",
    path: ["newEmailConfirm"],
  });
export type ChangeEmailRequest = z.infer<typeof changeEmailRequestSchema>;

export const changePasswordRequestSchema = z
  .object({
    currentPassword: passwordSchema,
    newPassword: passwordSchema,
    newPasswordConfirm: passwordSchema,
  })
  .refine((d) => d.newPassword === d.newPasswordConfirm, {
    message: "passwords do not match",
    path: ["newPasswordConfirm"],
  });
export type ChangePasswordRequest = z.infer<typeof changePasswordRequestSchema>;

export const deleteAccountRequestSchema = z.object({
  password: passwordSchema,
});
export type DeleteAccountRequest = z.infer<typeof deleteAccountRequestSchema>;

export const updateLocationRequestSchema = z.object({
  latitude: latitudeSchema,
  longitude: longitudeSchema,
});
export type UpdateLocationRequest = z.infer<typeof updateLocationRequestSchema>;

export const totpConfirmRequestSchema = z.object({
  code: z.string().trim().min(6).max(8),
});

export const totpVerifyRequestSchema = z
  .object({
    tempToken: z.string().min(1),
    code: z.string().trim().min(6).max(8).optional(),
    recoveryCode: z.string().trim().min(1).optional(),
  })
  .refine((d) => d.code || d.recoveryCode, {
    message: "either code or recoveryCode is required",
    path: ["recoveryCode"],
  });

export const totpDisableRequestSchema = z.object({
  password: passwordSchema,
  code: z.string().trim().min(6).max(8),
});

export const totpRecoveryRequestSchema = z.object({
  password: passwordSchema,
});

/* --------------------- Contracts (§5.8) --------------------- */

export const contractCreateRequestSchema = z.object({
  gig: uuidSchema,
  price: priceSchema.optional(),
  priceType: priceTypeSchema.optional(),
});
export type ContractCreateRequest = z.infer<typeof contractCreateRequestSchema>;

export const contractUpdateRequestSchema = z.object({
  status: contractStatusSchema.optional(),
  price: priceSchema.optional(),
  priceType: priceTypeSchema.optional(),
});
export type ContractUpdateRequest = z.infer<typeof contractUpdateRequestSchema>;

export const contractAcceptRequestSchema = z.object({}).passthrough();

/* --------------------- Chat (§5.13) --------------------- */

export const chatRoomCreateRequestSchema = z.object({
  gig: uuidSchema,
});
export type ChatRoomCreateRequest = z.infer<typeof chatRoomCreateRequestSchema>;

export const chatMessageSendRequestSchema = z.object({
  content: z.string().trim().min(1).max(10000),
  contract: uuidSchema.optional(),
  attachment: z.string().optional(),
  /** Client dedupe key (F-CHAT-4); defaults to a generated uuid. */
  messageId: z.string().uuid().optional(),
});
export type ChatMessageSendRequest = z.infer<typeof chatMessageSendRequestSchema>;

/** Messages cursor query (F-CHAT-3): `afterId` is the last seen message id. */
export const chatMessagesQuerySchema = z.object({
  afterId: z.string().uuid().optional(),
  pageSize: z.string().optional(),
});

/**
 * Socket.IO `message:send` payload (design §6): same validations as REST but
 * with the socket field name `contractId`.
 */
export const socketMessageSendSchema = z.object({
  messageId: z.string().uuid(),
  roomId: z.string().uuid(),
  content: z.string().trim().min(1).max(10000),
  contractId: z.string().uuid().optional(),
  attachment: z.string().optional(),
});
export type SocketMessageSend = z.infer<typeof socketMessageSendSchema>;

/** Socket.IO `room:join`/`room:leave` payload. */
export const socketRoomPayloadSchema = z.object({
  roomId: z.string().uuid(),
});

/* --------------------- Media (§5.4) --------------------- */

/** Absolute schema ceiling for a declared upload size; per-type caps live in the service. */
export const MAX_MEDIA_BYTES = 50 * 1024 * 1024;

export const mediaPresignRequestSchema = z.object({
  key: z.string().optional(),
  contentType: z.string().min(1),
  scope: mediaScopeSchema,
  /**
   * Exact byte size of the object to store. When present the presigned PUT is
   * signed with this `Content-Length`, so a larger body is rejected at storage
   * time. Optional during rollout; becomes required in the follow-up task.
   */
  size: z.number().int().positive().max(MAX_MEDIA_BYTES).optional(),
});

/* --------------------- TOTP setup (§5.3) --------------------- */

export const totpSetupResponseSchema = z.object({
  secret: z.string(),
  otpauthUrl: z.string(),
});

export const totpConfirmResponseSchema = z.object({
  recoveryCodes: z.array(z.string()),
});

export { priceTypeSchema, contractStatusSchema, proficiencySchema, yearsExperienceSchema };
