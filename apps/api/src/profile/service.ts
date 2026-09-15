import { prisma } from "@pahoy/db";
import { NotFound, PreconditionFailed, ValidationError } from "@pahoy/shared";
import type { ProfileUpdateRequest } from "@pahoy/shared/schemas";

/** Public profile shape (design §3.3) + gigCount. */
export interface ProfileResponse {
  id: string;
  userId: string;
  firstName: string | null;
  lastName: string | null;
  birthDate: string | null;
  bio: string | null;
  phoneNumber: string | null;
  documentId: string | null;
  profilePic: string | null;
  kycVerified: boolean;
  kycVerifiedDate: string | null;
  onboardingComplete: boolean;
  gigCount: number;
  createdAt: string;
  updatedAt: string;
  version: number;
}

/** Read the authenticated profile + talent gig count (F-PROF-1). */
export async function retrieveProfile(userId: string): Promise<ProfileResponse> {
  const profile = await prisma.profile.findUnique({
    where: { userId },
    include: {
      clientProfile: { select: { id: true } },
      talentProfile: { select: { id: true } },
    },
  });
  if (!profile) throw new NotFound("Profile not found");

  const gigCount = profile.talentProfile
    ? await prisma.gig.count({ where: { talentId: profile.talentProfile.id } })
    : 0;

  return serializeProfile(profile, gigCount);
}

/**
 * Partial update (F-PROF-2). OCC-guarded: `If-Match` version → atomic
 * `updateMany({ where: { id, version }, data: { ..., version: increment } })`.
 * First update must include onboarding fields (firstName/lastName/birthDate/documentId).
 */
export async function updateProfile(
  userId: string,
  version: number,
  input: ProfileUpdateRequest,
): Promise<ProfileResponse> {
  const profile = await prisma.profile.findUnique({ where: { userId } });
  if (!profile) throw new NotFound("Profile not found");

  // Determine if this is the onboarding (first) update — require the fields.
  const data: Record<string, unknown> = {};
  if (input.firstName !== undefined) data.firstName = input.firstName;
  if (input.lastName !== undefined) data.lastName = input.lastName;
  if (input.birthDate !== undefined) data.birthDate = new Date(`${input.birthDate}T00:00:00Z`);
  if (input.bio !== undefined) data.bio = input.bio;
  if (input.phoneNumber !== undefined) data.phoneNumber = input.phoneNumber;
  if (input.documentId !== undefined) data.documentId = input.documentId;
  if (input.profilePic !== undefined) data.profilePic = input.profilePic;

  // Onboarding: first update (onboardingComplete=false or missing required) needs all 4.
  if (!profile.onboardingComplete) {
    const required = ["firstName", "lastName", "birthDate", "documentId"] as const;
    const missing = required.filter((k) => input[k] === undefined);
    if (missing.length > 0) {
      throw new ValidationError({
        [missing.join(", ")]: ["is required for the onboarding profile update"],
      });
    }
  }

  if (Object.keys(data).length === 0) {
    throw new ValidationError({ "(root)": ["no fields to update"] });
  }

  // Success → onboarding complete (has all required fields now).
  const result = await prisma.profile.updateMany({
    where: { id: profile.id, version },
    data: { ...data, version: { increment: 1 }, onboardingComplete: true },
  });
  if (result.count === 0) {
    const current = await prisma.profile.findUnique({ where: { userId } });
    if (!current) throw new NotFound("Profile not found");
    throw new PreconditionFailed(current.version);
  }

  // Re-read + gigCount.
  const updated = await prisma.profile.findUnique({
    where: { userId },
    include: { talentProfile: { select: { id: true } } },
  });
  if (!updated) throw new NotFound("Profile not found");
  const gigCount = updated.talentProfile
    ? await prisma.gig.count({ where: { talentId: updated.talentProfile.id } })
    : 0;
  return serializeProfile(updated, gigCount);
}

/** Serialize a Profile row (with an optional talentProfile id) to the response. */
function serializeProfile(
  profile: {
    id: string;
    userId: string;
    firstName: string | null;
    lastName: string | null;
    birthDate: Date | null;
    bio: string | null;
    phoneNumber: string | null;
    documentId: string | null;
    profilePic: string | null;
    kycVerified: boolean;
    kycVerifiedDate: Date | null;
    onboardingComplete: boolean;
    createdAt: Date;
    updatedAt: Date;
    version: number;
  },
  gigCount: number,
): ProfileResponse {
  return {
    id: profile.id,
    userId: profile.userId,
    firstName: profile.firstName,
    lastName: profile.lastName,
    birthDate: profile.birthDate ? profile.birthDate.toISOString().slice(0, 10) : null,
    bio: profile.bio,
    phoneNumber: profile.phoneNumber,
    documentId: profile.documentId,
    profilePic: profile.profilePic,
    kycVerified: profile.kycVerified,
    kycVerifiedDate: profile.kycVerifiedDate ? profile.kycVerifiedDate.toISOString() : null,
    onboardingComplete: profile.onboardingComplete,
    gigCount,
    createdAt: profile.createdAt.toISOString(),
    updatedAt: profile.updatedAt.toISOString(),
    version: profile.version,
  };
}
