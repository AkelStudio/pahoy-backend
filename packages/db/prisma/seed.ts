import { prisma } from "../src/client.js";

/**
 * Fixed UUID for the reserved anonymous replacement User (design §2.4, §5.7).
 * During account anonymization, messages and contract clients that referenced
 * the former user are reassigned to this row.
 *
 * NOTE: T04 centralizes this constant in packages/shared as
 * `ANONYMOUS_USER_ID`; keep the values in sync until then.
 */
export const ANONYMOUS_USER_ID = "00000000-0000-4000-8000-000000000001";

const ANONYMOUS_USERNAME = "anonymous";
const ANONYMOUS_EMAIL = "anonymous@pahoy.local";

async function seed(): Promise<void> {
  // Idempotent upsert by the fixed primary key.
  await prisma.user.upsert({
    where: { id: ANONYMOUS_USER_ID },
    update: {},
    create: {
      id: ANONYMOUS_USER_ID,
      username: ANONYMOUS_USERNAME,
      email: ANONYMOUS_EMAIL,
      // Inert account: unusable password + inactive flags. Never listed in
      // talent search (excluded by `isAnonymous`), never logs in (`isActive`).
      passwordHash: "!", // deliberately unusable
      isStaff: false,
      isActive: false,
      isAnonymous: true,
    },
  });
}

seed()
  .then(async () => {
    await prisma.$disconnect();
    console.info(`DB seed OK: anonymous user ${ANONYMOUS_USER_ID}`);
  })
  .catch(async (error: unknown) => {
    await prisma.$disconnect();
    console.error("DB seed failed:", error);
    process.exitCode = 1;
  });
