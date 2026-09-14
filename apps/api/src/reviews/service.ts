import { prisma, type Prisma } from "@pahoy/db";
import { NotFound, Forbidden, PreconditionFailed, ValidationError } from "@pahoy/shared";
import { buildPageResult, normalizePage, type PageResult } from "@pahoy/shared/pagination";
import type { ReviewUpdateRequest } from "@pahoy/shared/schemas";

export interface ReviewResponse {
  id: string;
  contractId: string;
  clientReview: string | null;
  clientSatisfaction: number | null;
  talentReview: string | null;
  talentSatisfaction: number | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

type ReviewRow = {
  id: string;
  contractId: string;
  clientReview: string | null;
  clientSatisfaction: number | null;
  talentReview: string | null;
  talentSatisfaction: number | null;
  createdAt: Date;
  updatedAt: Date;
  version: number;
};

function serialize(r: ReviewRow): ReviewResponse {
  return {
    id: r.id,
    contractId: r.contractId,
    clientReview: r.clientReview,
    clientSatisfaction: r.clientSatisfaction,
    talentReview: r.talentReview,
    talentSatisfaction: r.talentSatisfaction,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    version: r.version,
  };
}

/** F-REV-1: reviews for a gig (page-number). */
export async function listReviews(
  gigId: string,
  page = 1,
  pageSize?: number,
): Promise<PageResult<ReviewResponse>> {
  const { page: p, pageSize: size, offset } = normalizePage({ page, pageSize });
  const where: Prisma.ContractCrossReviewWhereInput = { contract: { gigId } };
  const total = await prisma.contractCrossReview.count({ where });
  const rows = await prisma.contractCrossReview.findMany({
    where,
    orderBy: { createdAt: "desc" },
    skip: offset,
    take: size,
  });
  return buildPageResult(rows.map(serialize), total, p, size);
}

/** F-REV-2: retrieve a single review. */
export async function getReview(reviewId: string): Promise<ReviewResponse> {
  const review = await prisma.contractCrossReview.findUnique({ where: { id: reviewId } });
  if (!review) throw new NotFound("Review not found");
  return serialize(review);
}

export interface MyReviewsFilters {
  contractId?: string;
  minClientSatisfaction?: number;
  minTalentSatisfaction?: number;
}

/** F-REV-4: reviews involving the user (as client or as the gig's talent). */
export async function myReviews(
  userId: string,
  filters: MyReviewsFilters = {},
  page = 1,
  pageSize?: number,
): Promise<PageResult<ReviewResponse>> {
  const { page: p, pageSize: size, offset } = normalizePage({ page, pageSize });

  const where: Prisma.ContractCrossReviewWhereInput = {
    AND: [
      {
        OR: [
          { contract: { clientId: userId } },
          { contract: { gig: { talent: { profile: { userId } } } } },
        ],
      },
      ...(filters.contractId ? [{ contractId: filters.contractId }] : []),
      ...(filters.minClientSatisfaction !== undefined
        ? [{ clientSatisfaction: { gte: filters.minClientSatisfaction } }]
        : []),
      ...(filters.minTalentSatisfaction !== undefined
        ? [{ talentSatisfaction: { gte: filters.minTalentSatisfaction } }]
        : []),
    ],
  };

  const total = await prisma.contractCrossReview.count({ where });
  const rows = await prisma.contractCrossReview.findMany({
    where,
    orderBy: { createdAt: "desc" },
    skip: offset,
    take: size,
  });
  return buildPageResult(rows.map(serialize), total, p, size);
}

/**
 * F-REV-3: update ONLY the caller's side of the review (client fields for the
 * contract's client, talent fields for the gig's talent). `If-Match` version via
 * the caller; OCC-guarded. Anyone else → 403; cross-side writes → 403.
 */
export async function updateReview(
  userId: string,
  reviewId: string,
  version: number,
  input: ReviewUpdateRequest,
): Promise<ReviewResponse> {
  const review = await prisma.contractCrossReview.findUnique({
    where: { id: reviewId },
    include: {
      contract: {
        select: {
          clientId: true,
          gig: { select: { talent: { select: { profile: { select: { userId: true } } } } } },
        },
      },
    },
  });
  if (!review) throw new NotFound("Review not found");

  const isClient = review.contract.clientId === userId;
  const isTalent = review.contract.gig.talent.profile.userId === userId;
  if (!isClient && !isTalent) throw new Forbidden("Not a party to this review");

  const touchesClientSide = input.clientReview !== undefined || input.clientSatisfaction !== undefined;
  const touchesTalentSide = input.talentReview !== undefined || input.talentSatisfaction !== undefined;

  if (isClient && touchesTalentSide && !isTalent) {
    throw new Forbidden("The client may only update their own review fields");
  }
  if (isTalent && touchesClientSide && !isClient) {
    throw new Forbidden("The talent may only update their own review fields");
  }

  // Apply only the fields the caller is entitled to.
  const data: Record<string, unknown> = {};
  if (isClient) {
    if (input.clientReview !== undefined) data.clientReview = input.clientReview;
    if (input.clientSatisfaction !== undefined) data.clientSatisfaction = input.clientSatisfaction;
  }
  if (isTalent) {
    if (input.talentReview !== undefined) data.talentReview = input.talentReview;
    if (input.talentSatisfaction !== undefined) data.talentSatisfaction = input.talentSatisfaction;
  }

  if (Object.keys(data).length === 0) {
    throw new ValidationError({ "(root)": ["no fields to update for your side"] });
  }

  const result = await prisma.contractCrossReview.updateMany({
    where: { id: reviewId, version },
    data: { ...data, version: { increment: 1 } },
  });
  if (result.count === 0) {
    const current = await prisma.contractCrossReview.findUnique({ where: { id: reviewId } });
    if (!current) throw new NotFound("Review not found");
    throw new PreconditionFailed(current.version);
  }

  const updated = await prisma.contractCrossReview.findUnique({ where: { id: reviewId } });
  if (!updated) throw new NotFound("Review not found");
  return serialize(updated);
}