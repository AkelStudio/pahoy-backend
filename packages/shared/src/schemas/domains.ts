import { z } from "zod";
import { currencySchema } from "../enums.js";
import { geoPointSchema, uuidSchema } from "./common.js";

/* --------------------- Profile (§5.5) --------------------- */

export const profileUpdateRequestSchema = z
  .object({
    firstName: z.string().trim().min(1).max(100).optional(),
    lastName: z.string().trim().min(1).max(100).optional(),
    birthDate: z.string().date().optional(),
    bio: z.string().max(2000).optional(),
    phoneNumber: z.string().max(30).optional(),
    documentId: z.string().max(25).optional(),
    profilePic: z.string().min(1).optional(),
  })
  .strict();

/** Onboarding-required fields for the first profile update. */
export const profileOnboardingSchema = z.object({
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  birthDate: z.string().date(),
  documentId: z.string().max(25),
});

export type ProfileUpdateRequest = z.infer<typeof profileUpdateRequestSchema>;

/* --------------------- Skills (§5.6) --------------------- */

export const skillCreateRequestSchema = z.object({
  name: z.string().trim().min(1).max(100),
  description: z.string().max(500).optional(),
  proficiency: z.number().int().min(1).max(5),
  years: z
    .number()
    .int()
    .refine((y) => [0, 1, 3, 5, 7].includes(y), {
      message: "years must be one of 0, 1, 3, 5, 7",
    }),
});
export type SkillCreateRequest = z.infer<typeof skillCreateRequestSchema>;

export const skillUpdateRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(100).optional(),
    description: z.string().max(500).optional(),
    proficiency: z.number().int().min(1).max(5).optional(),
    years: z
      .number()
      .int()
      .refine((y) => [0, 1, 3, 5, 7].includes(y), {
        message: "years must be one of 0, 1, 3, 5, 7",
      })
      .optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: "no fields to update",
    path: ["(root)"],
  });
export type SkillUpdateRequest = z.infer<typeof skillUpdateRequestSchema>;

export const skillRetrieveParamsSchema = z.object({
  skillId: uuidSchema,
});

/* --------------------- Gigs (§5.7) --------------------- */

export const gigCreateRequestSchema = z.object({
  name: z.string().trim().min(1).max(255),
  description: z.string().min(1).max(5000),
  gigFrontImg: z.string().optional(),
  gigSecondImg: z.string().optional(),
  gigThirdImg: z.string().optional(),
  price: z.string().regex(/^\d{1,10}(\.\d{1,2})?$/, "price must be a positive decimal string"),
  priceType: z.enum(["Fixed", "Hourly"]),
  currency: currencySchema.optional(),
  tags: z.array(z.string().trim().min(1).max(50)).max(20).optional(),
  isActive: z.boolean().optional(),
});
export type GigCreateRequest = z.infer<typeof gigCreateRequestSchema>;

export const gigUpdateRequestSchema = gigCreateRequestSchema
  .partial()
  .refine((d) => Object.keys(d).length > 0, { message: "no fields to update", path: ["(root)"] });
export type GigUpdateRequest = z.infer<typeof gigUpdateRequestSchema>;

export const gigRetrieveParamsSchema = z.object({
  gigId: uuidSchema,
});

/** Gigs geo search query (F-GIG-6): optional point, text, radius, price bounds. */
export const gigSearchQuerySchema = z.object({
  latitude: z.string().optional(),
  longitude: z.string().optional(),
  radiusMeters: z.string().optional(),
  text: z.string().optional(),
  page: z.string().optional(),
  pageSize: z.string().optional(),
});

/* --------------------- Reviews (§5.9) --------------------- */

export const reviewUpdateRequestSchema = z
  .object({
    clientReview: z.string().max(2000).optional(),
    clientSatisfaction: z.number().int().min(1).max(5).optional(),
    talentReview: z.string().max(2000).optional(),
    talentSatisfaction: z.number().int().min(1).max(5).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, {
    message: "no fields to update",
    path: ["(root)"],
  });
export type ReviewUpdateRequest = z.infer<typeof reviewUpdateRequestSchema>;

export const reviewRetrieveParamsSchema = z.object({
  reviewId: uuidSchema,
});

/* --------------------- Talents (§5.10) --------------------- */

export const talentSearchQuerySchema = z.object({
  latitude: z.string().optional(),
  longitude: z.string().optional(),
  radiusMeters: z.string().optional(),
  page: z.string().optional(),
  pageSize: z.string().optional(),
});

/** Skills geo search query (F-SKILL-1): optional point, text, proficiency. */
export const skillSearchQuerySchema = z.object({
  latitude: z.string().optional(),
  longitude: z.string().optional(),
  radiusMeters: z.string().optional(),
  text: z.string().optional(),
  proficiency: z.string().optional(),
  page: z.string().optional(),
  pageSize: z.string().optional(),
});

export { geoPointSchema };
