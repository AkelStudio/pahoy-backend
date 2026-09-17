import { z } from "zod";
import { contractStatusSchema, priceTypeSchema, currencySchema } from "../enums.js";

/* --------------------- Currency catalog --------------------- */

export const currencyInfoSchema = z.object({
  code: currencySchema,
  label: z.string(),
  symbol: z.string(),
  inlineName: z.string(),
});

export const currencyListResponseSchema = z.object({ data: z.array(currencyInfoSchema) });

/** JSON envelope used by all list endpoints (page-number). */
export const pageMetaSchema = z.object({
  page: z.number().int(),
  pageSize: z.number().int(),
  total: z.number().int(),
  totalPages: z.number().int(),
});

/** Chat cursor envelope. */
export const cursorMetaSchema = z.object({
  nextCursor: z.string().nullable(),
});

export const pageEnvelopeSchema = <T extends z.ZodTypeAny>(item: T) =>
  z.object({
    data: z.array(item),
    meta: pageMetaSchema,
  });

export const cursorEnvelopeSchema = <T extends z.ZodTypeAny>(item: T) =>
  z.object({
    data: z.array(item),
    meta: cursorMetaSchema,
  });

/* --------------------- Auth responses --------------------- */

export const userResponseSchema = z.object({
  id: z.string().uuid(),
  username: z.string(),
  email: z.string(),
  location: z.tuple([z.number(), z.number()]).nullable(),
  isStaff: z.boolean(),
  isActive: z.boolean(),
  // `isAnonymous` withheld from responses (F-ANON-1 / §3.3).
  createdAt: z.string().datetime(),
  version: z.number().int(),
});

export const authTokensResponseSchema = z.object({
  accessToken: z.string(),
  refreshToken: z.string(),
  user: userResponseSchema,
});

export const login2faResponseSchema = z.object({
  requires2fa: z.literal(true),
  tempToken: z.string(),
});

/* --------------------- Profile response --------------------- */

export const profileResponseSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  birthDate: z.string().date().nullable(),
  bio: z.string().nullable(),
  phoneNumber: z.string().nullable(),
  documentId: z.string().nullable(),
  profilePic: z.string().nullable(),
  kycVerified: z.boolean(),
  kycVerifiedDate: z.string().datetime().nullable(),
  onboardingComplete: z.boolean(),
  gigCount: z.number().int(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  version: z.number().int(),
});

/* --------------------- Skill response --------------------- */

export const skillResponseSchema = z.object({
  id: z.string().uuid(),
  talentId: z.string().uuid(),
  name: z.string(),
  description: z.string(),
  proficiency: z.number().int(),
  years: z.number().int(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  version: z.number().int(),
});

/* --------------------- Gig response --------------------- */

export const talentInfoSchema = z.object({
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  bio: z.string().nullable(),
  profilePic: z.string().nullable(),
  location: z.tuple([z.number(), z.number()]).nullable(),
});

export const gigResponseSchema = z.object({
  id: z.string().uuid(),
  talentId: z.string().uuid(),
  name: z.string(),
  description: z.string(),
  gigFrontImg: z.string().nullable(),
  gigSecondImg: z.string().nullable(),
  gigThirdImg: z.string().nullable(),
  price: z.string(), // Decimal serialized as string (NFR-9)
  priceType: priceTypeSchema,
  currency: currencySchema,
  isActive: z.boolean(),
  tags: z.array(z.string()).nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  version: z.number().int(),
});

export const gigRetrieveResponseSchema = gigResponseSchema.extend({
  talentInfo: talentInfoSchema,
});

/* --------------------- Contract response --------------------- */

export const contractResponseSchema = z.object({
  id: z.string().uuid(),
  gigId: z.string().uuid(),
  clientId: z.string().uuid().nullable(),
  status: contractStatusSchema,
  price: z.string().nullable(),
  priceType: priceTypeSchema,
  currency: currencySchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  version: z.number().int(),
});

export const contractListItemSchema = contractResponseSchema.extend({
  gigName: z.string(),
  gigFrontImage: z.string().nullable(),
  counterpartyName: z.string().nullable(),
  counterpartyVerified: z.boolean().nullable(),
  counterpartyProfilePic: z.string().nullable(),
});

/* --------------------- Review response --------------------- */

export const reviewResponseSchema = z.object({
  id: z.string().uuid(),
  contractId: z.string().uuid(),
  clientReview: z.string().nullable(),
  clientSatisfaction: z.number().int().max(5).nullable(),
  talentReview: z.string().nullable(),
  talentSatisfaction: z.number().int().max(5).nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  version: z.number().int(),
});

/* --------------------- Chat responses --------------------- */

export const chatRoomResponseSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  gigId: z.string().uuid().nullable(),
  clientUserId: z.string().uuid().nullable(),
  isActive: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const messageResponseSchema = z.object({
  id: z.string().uuid(),
  roomId: z.string().uuid(),
  contractId: z.string().uuid().nullable(),
  senderId: z.string().uuid(),
  senderUsername: z.string(),
  content: z.string(),
  attachment: z.string().nullable(),
  createdAt: z.string().datetime(),
});

/* --------------------- Media response --------------------- */

export const mediaPresignResponseSchema = z.object({
  url: z.string(),
  key: z.string(),
  headers: z.record(z.string(), z.string()),
});

/* --------------------- Search responses --------------------- */

export const talentSearchItemSchema = z.object({
  id: z.string().uuid(),
  firstName: z.string().nullable(),
  lastName: z.string().nullable(),
  bio: z.string().nullable(),
  profilePic: z.string().nullable(),
  location: z.tuple([z.number(), z.number()]).nullable(),
  distanceMeters: z.number().nullable(),
  skills: z.array(skillResponseSchema),
  gigCount: z.number().int(),
});

/** Standard error envelope (NFR-2). */
export const errorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
    currentVersion: z.number().int().optional(),
    requestId: z.string().optional(),
  }),
});
