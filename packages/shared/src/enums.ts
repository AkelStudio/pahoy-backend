import { z } from "zod";

/**
 * English enum values used across the API. Mirrors the Prisma schema enum
 * definitions (project convention: all enum values and schema properties in
 * English). Same field names as the generated Prisma client.
 */

export const contractStatusSchema = z.enum([
  "Proposal",
  "Active",
  "Concluded",
  "Confirmed",
  "Dispute",
  "Canceled",
]);
export type ContractStatus = z.infer<typeof contractStatusSchema>;

export const priceTypeSchema = z.enum(["Fixed", "Hourly"]);
export type PriceType = z.infer<typeof priceTypeSchema>;

/** Currencies available for pricing (ISO 4217 codes). */
export const currencySchema = z.enum(["USD", "VES", "PEN"]);
export type Currency = z.infer<typeof currencySchema>;

/** Skill `proficiency`, 1..5 (Zod-validated at the API boundary). */
export const proficiencySchema = z.number().int().min(1).max(5);
export type Proficiency = z.infer<typeof proficiencySchema>;

/** Skill `years`, one of {0,1,3,5,7} (Zod-validated at the API boundary). */
export const yearsExperienceSchema = z
  .number()
  .int()
  .refine((y) => [0, 1, 3, 5, 7].includes(y), { message: "years must be one of 0, 1, 3, 5, 7" });
export type YearsExperience = z.infer<typeof yearsExperienceSchema>;

/** Map of enum values for iteration/lookup. */
export const CONTRACT_STATUSES: readonly ContractStatus[] = contractStatusSchema.options;
export const PRICE_TYPES: readonly PriceType[] = priceTypeSchema.options;
export const CURRENCIES: readonly Currency[] = currencySchema.options;
