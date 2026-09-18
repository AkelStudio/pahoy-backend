import { prisma, type Prisma } from "@pahoy/db";
import { NotFound, Forbidden, Conflict, PreconditionFailed, ValidationError } from "@pahoy/shared";
import { buildPageResult, normalizePage, type PageResult } from "@pahoy/shared/pagination";
import { executeIdempotent, computeRequestHash } from "@pahoy/shared/idempotency";
import { prismaIdempotencyAdapter } from "../idempotency/prisma-adapter.js";
import type { ContractCreateRequest, ContractUpdateRequest } from "@pahoy/shared/schemas";

type ContractStatus = "Proposal" | "Active" | "Concluded" | "Confirmed" | "Dispute" | "Canceled";

/**
 * Legal status transitions (F-CTR-7): Proposal → Active → Concluded, plus the
 * Confirmed/Dispute/Canceled branches. Any unlisted transition → 409.
 */
const TRANSITIONS: Record<ContractStatus, ContractStatus[]> = {
  Proposal: ["Active", "Canceled"],
  Active: ["Concluded", "Dispute", "Canceled"],
  Concluded: ["Confirmed", "Dispute"],
  Confirmed: [],
  Dispute: ["Concluded", "Canceled"],
  Canceled: [],
};

export interface ContractResponse {
  id: string;
  gigId: string;
  clientId: string | null;
  status: ContractStatus;
  price: string | null;
  priceType: "Fixed" | "Hourly";
  currency: "USD" | "VES" | "PEN";
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface ContractListItemResponse extends ContractResponse {
  gigName: string;
  gigFrontImage: string | null;
  counterpartyName: string | null;
  counterpartyVerified: boolean | null;
  counterpartyProfilePic: string | null;
}

/** Client profile attached to the single-contract retrieve response. */
export interface ContractClientInfo {
  firstName: string | null;
  lastName: string | null;
  profilePic: string | null;
  kycVerified: boolean;
}

export interface ContractDetailResponse extends ContractResponse {
  client: ContractClientInfo | null;
}

/**
 * Access-control predicate (F-CTR access control): the user may see a contract
 * if they are (1) the assigned client, (2) the gig's talent, or (3) a
 * participant in a ChatRoom associated with the contract's gig.
 */
function accessFilter(userId: string): Prisma.ContractWhereInput {
  return {
    OR: [
      { clientId: userId },
      { gig: { talent: { profile: { userId } } } },
      { gig: { rooms: { some: { participants: { some: { userId } } } } } },
    ],
  };
}

function serialize(c: {
  id: string;
  gigId: string;
  clientId: string | null;
  status: string;
  price: unknown;
  priceType: string;
  currency: string;
  createdAt: Date;
  updatedAt: Date;
  version: number;
}): ContractResponse {
  return {
    id: c.id,
    gigId: c.gigId,
    clientId: c.clientId,
    status: c.status as ContractStatus,
    price: c.price === null || c.price === undefined ? null : String(c.price),
    priceType: c.priceType as "Fixed" | "Hourly",
    currency: c.currency as "USD" | "VES" | "PEN",
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
    version: c.version,
  };
}

/** Full include used for list enrichment. */
const ENRICH_INCLUDE = {
  gig: {
    select: {
      name: true,
      gigFrontImg: true,
      talent: {
        select: {
          profile: {
            select: {
              firstName: true,
              lastName: true,
              profilePic: true,
              kycVerified: true,
              userId: true,
            },
          },
        },
      },
    },
  },
  client: {
    select: {
      profile: { select: { firstName: true, lastName: true, profilePic: true, kycVerified: true } },
    },
  },
} as const;

type EnrichedContract = Parameters<typeof serialize>[0] & {
  gig: {
    name: string;
    gigFrontImg: string | null;
    talent: {
      profile: {
        firstName: string | null;
        lastName: string | null;
        profilePic: string | null;
        kycVerified: boolean;
        userId: string;
      };
    };
  };
  client: {
    profile: {
      firstName: string | null;
      lastName: string | null;
      profilePic: string | null;
      kycVerified: boolean;
    } | null;
  } | null;
};

function fullName(first: string | null, last: string | null): string | null {
  const n = [first, last].filter(Boolean).join(" ").trim();
  return n.length > 0 ? n : null;
}

/** Compute the counterparty (the "other" party) for the requesting user. */
function enrich(c: EnrichedContract, userId: string): ContractListItemResponse {
  const isTalent = c.gig.talent.profile.userId === userId;

  if (isTalent) {
    // Counterparty is the client (if assigned).
    const p = c.client?.profile;
    return {
      ...serialize(c),
      gigName: c.gig.name,
      gigFrontImage: c.gig.gigFrontImg,
      counterpartyName: p ? (fullName(p.firstName, p.lastName) ?? "Client") : null,
      counterpartyVerified: p?.kycVerified ?? null,
      counterpartyProfilePic: p?.profilePic ?? null,
    };
  }

  // Counterparty is the talent (gig owner).
  const t = c.gig.talent.profile;
  return {
    ...serialize(c),
    gigName: c.gig.name,
    gigFrontImage: c.gig.gigFrontImg,
    counterpartyName: fullName(t.firstName, t.lastName),
    counterpartyVerified: t.kycVerified,
    counterpartyProfilePic: t.profilePic,
  };
}

export interface ContractListFilters {
  status?: string;
  minPrice?: string;
  maxPrice?: string;
  minCreatedAt?: string;
  maxCreatedAt?: string;
  minUpdatedAt?: string;
  maxUpdatedAt?: string;
}

/** F-CTR-1: list + filter + enrich the user's contracts (page-number). */
export async function listContracts(
  userId: string,
  filters: ContractListFilters = {},
  page = 1,
  pageSize?: number,
): Promise<PageResult<ContractListItemResponse>> {
  const { page: p, pageSize: size, offset } = normalizePage({ page, pageSize });

  const where: Prisma.ContractWhereInput = {
    AND: [
      accessFilter(userId),
      ...(filters.status ? [{ status: filters.status as ContractStatus }] : []),
      ...(filters.minPrice || filters.maxPrice
        ? [
            {
              price: {
                ...(filters.minPrice ? { gte: filters.minPrice } : {}),
                ...(filters.maxPrice ? { lte: filters.maxPrice } : {}),
              },
            },
          ]
        : []),
      ...(filters.minCreatedAt || filters.maxCreatedAt
        ? [
            {
              createdAt: {
                ...(filters.minCreatedAt ? { gte: new Date(filters.minCreatedAt) } : {}),
                ...(filters.maxCreatedAt ? { lte: new Date(filters.maxCreatedAt) } : {}),
              },
            },
          ]
        : []),
      ...(filters.minUpdatedAt || filters.maxUpdatedAt
        ? [
            {
              updatedAt: {
                ...(filters.minUpdatedAt ? { gte: new Date(filters.minUpdatedAt) } : {}),
                ...(filters.maxUpdatedAt ? { lte: new Date(filters.maxUpdatedAt) } : {}),
              },
            },
          ]
        : []),
    ],
  };

  const total = await prisma.contract.count({ where });
  const rows = (await prisma.contract.findMany({
    where,
    include: ENRICH_INCLUDE,
    orderBy: { createdAt: "desc" },
    skip: offset,
    take: size,
  })) as unknown as EnrichedContract[];

  return buildPageResult(
    rows.map((c) => enrich(c, userId)),
    total,
    p,
    size,
  );
}

/** F-CTR-2: retrieve a single contract (access-controlled). */
export async function getContract(userId: string, contractId: string): Promise<ContractDetailResponse> {
  const contract = (await prisma.contract.findFirst({
    where: { AND: [{ id: contractId }, accessFilter(userId)] },
    include: ENRICH_INCLUDE,
  })) as unknown as EnrichedContract | null;
  if (!contract) {
    // Distinguish "exists but forbidden" from "missing" for clearer errors.
    const exists = await prisma.contract.findUnique({ where: { id: contractId } });
    if (exists) throw new Forbidden("Not a participant in this contract");
    throw new NotFound("Contract not found");
  }

  const clientProfile = contract.client?.profile ?? null;
  return {
    ...serialize(contract),
    client: clientProfile
      ? {
          firstName: clientProfile.firstName,
          lastName: clientProfile.lastName,
          profilePic: clientProfile.profilePic,
          kycVerified: clientProfile.kycVerified,
        }
      : null,
  };
}

export interface CreateContractResult {
  statusCode: number;
  body: ContractResponse;
}

/**
 * F-CTR-3: create a `Proposal` for a gig (price defaults from the gig).
 * When an `Idempotency-Key` is supplied, replay is handled by the shared
 * idempotency service (design §4.4).
 */
export async function createContract(
  userId: string,
  input: ContractCreateRequest,
  idempotencyKey?: string,
): Promise<CreateContractResult> {
  const run = async (): Promise<CreateContractResult> => {
    const gig = await prisma.gig.findUnique({ where: { id: input.gig } });
    if (!gig) throw new NotFound("Gig not found");

    const contract = await prisma.contract.create({
      data: {
        gigId: gig.id,
        // clientId stays null until accept (F-CTR-6).
        status: "Proposal",
        price: input.price ?? gig.price,
        priceType: input.priceType ?? gig.priceType,
        currency: input.currency ?? gig.currency,
      },
    });
    return { statusCode: 201, body: serialize(contract) };
  };

  if (!idempotencyKey) {
    return run();
  }

  const result = await executeIdempotent({
    key: idempotencyKey,
    userId,
    operation: "contracts.create",
    requestHash: computeRequestHash(input),
    adapter: prismaIdempotencyAdapter,
    run: async () => {
      const r = await run();
      return { statusCode: r.statusCode, body: r.body };
    },
  });

  return { statusCode: result.statusCode, body: result.body as ContractResponse };
}

/** F-CTR-4: update status/price (access-controlled, OCC, state machine). */
export async function updateContract(
  userId: string,
  contractId: string,
  version: number,
  input: ContractUpdateRequest,
): Promise<ContractResponse> {
  const contract = await prisma.contract.findFirst({
    where: { AND: [{ id: contractId }, accessFilter(userId)] },
  });
  if (!contract) {
    const exists = await prisma.contract.findUnique({ where: { id: contractId } });
    if (exists) throw new Forbidden("Not a participant in this contract");
    throw new NotFound("Contract not found");
  }

  // State-machine validation (F-CTR-7): illegal transition → 409.
  if (input.status && input.status !== contract.status) {
    const allowed = TRANSITIONS[contract.status as ContractStatus] ?? [];
    if (!allowed.includes(input.status as ContractStatus)) {
      throw new Conflict(`Illegal status transition ${contract.status} → ${input.status}`);
    }
  }

  const data: Record<string, unknown> = {};
  if (input.status !== undefined) data.status = input.status;
  if (input.price !== undefined) data.price = input.price;
  if (input.priceType !== undefined) data.priceType = input.priceType;

  if (Object.keys(data).length === 0) {
    throw new ValidationError({ "(root)": ["no fields to update"] });
  }

  const result = await prisma.contract.updateMany({
    where: { id: contractId, version },
    data: { ...data, version: { increment: 1 } },
  });
  if (result.count === 0) {
    const current = await prisma.contract.findUnique({ where: { id: contractId } });
    if (!current) throw new NotFound("Contract not found");
    throw new PreconditionFailed(current.version);
  }

  const updated = await prisma.contract.findUnique({ where: { id: contractId } });
  if (!updated) throw new NotFound("Contract not found");
  return serialize(updated);
}

/** F-CTR-5: delete a contract (access-controlled, OCC, 204). */
export async function deleteContract(userId: string, contractId: string, version: number): Promise<void> {
  const contract = await prisma.contract.findFirst({
    where: { AND: [{ id: contractId }, accessFilter(userId)] },
  });
  if (!contract) {
    const exists = await prisma.contract.findUnique({ where: { id: contractId } });
    if (exists) throw new Forbidden("Not a participant in this contract");
    throw new NotFound("Contract not found");
  }

  const result = await prisma.contract.deleteMany({ where: { id: contractId, version } });
  if (result.count === 0) {
    const current = await prisma.contract.findUnique({ where: { id: contractId } });
    if (!current) throw new NotFound("Contract not found");
    throw new PreconditionFailed(current.version);
  }
}

export interface AcceptContractResult {
  statusCode: number;
  body: ContractResponse;
}

/**
 * F-CTR-6 / design §5.5: accept a Proposal (concurrency-safe). The current user
 * becomes the client and status → Active, guarded by BOTH the version and the
 * `status: Proposal, clientId: null` state predicate so exactly one client can
 * ever claim it. On success, a `ContractCrossReview` lifecycle record is created.
 */
export async function acceptContract(
  userId: string,
  contractId: string,
  version: number,
  idempotencyKey?: string,
): Promise<AcceptContractResult> {
  const run = async (): Promise<AcceptContractResult> => {
    const contract = await prisma.contract.findUnique({
      where: { id: contractId },
      include: { gig: { select: { talent: { select: { profile: { select: { userId: true } } } } } } },
    });
    if (!contract) throw new NotFound("Contract not found");

    // A talent cannot accept their own gig's contract as client (F-CTR-6).
    if (contract.gig.talent.profile.userId === userId) {
      throw new Forbidden("A talent cannot accept their own gig's contract");
    }

    // The claim and the lifecycle record must succeed or fail together: the
    // contract cannot become Active without its ContractCrossReview (§5.5).
    // Throwing inside the transaction rolls back the state change.
    const updated = await prisma.$transaction(async (tx) => {
      // Atomic conditional claim (design §5.5 step 3).
      const result = await tx.contract.updateMany({
        where: { id: contractId, version, status: "Proposal", clientId: null },
        data: { clientId: userId, status: "Active", version: { increment: 1 } },
      });

      if (result.count === 0) {
        const current = await tx.contract.findUnique({ where: { id: contractId } });
        if (!current) throw new NotFound("Contract not found");
        // Distinguish: stale version → 412; already claimed/transitioned → 409.
        if (current.version !== version) throw new PreconditionFailed(current.version);
        throw new Conflict("Contract is no longer open for acceptance");
      }

      // Lifecycle signal (design §5.5 step 5) — same transaction as the claim.
      try {
        await tx.contractCrossReview.create({ data: { contractId } });
      } catch (err) {
        if (err && typeof err === "object" && "code" in err && (err as { code?: string }).code === "P2002") {
          // Review already exists (inconsistent prior state) → roll back + 409.
          throw new Conflict("Contract already accepted");
        }
        throw err;
      }

      const row = await tx.contract.findUnique({ where: { id: contractId } });
      if (!row) throw new NotFound("Contract not found");
      return row;
    });

    return { statusCode: 200, body: serialize(updated) };
  };

  if (!idempotencyKey) {
    return run();
  }

  const result = await executeIdempotent({
    key: idempotencyKey,
    userId,
    operation: "contracts.accept",
    requestHash: computeRequestHash({ contractId }),
    adapter: prismaIdempotencyAdapter,
    run: async () => {
      const r = await run();
      return { statusCode: r.statusCode, body: r.body };
    },
  });

  return { statusCode: result.statusCode, body: result.body as ContractResponse };
}

export { serialize as serializeContract, accessFilter as contractAccessFilter };
