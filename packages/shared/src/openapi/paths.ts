import { z } from "zod";
import { registry } from "./registry.js";
import {
  pageEnvelopeSchema,
  cursorEnvelopeSchema,
  currencyListResponseSchema,
} from "../schemas/responses.js";
import type { RouteConfig } from "@asteasolutions/zod-to-openapi";

/** Bearer auth security requirement reference. */
type Security = NonNullable<RouteConfig["security"]>;
const auth: Security = [{ bearerAuth: [] }];

function register(
  method: "get" | "post" | "patch" | "delete",
  path: string,
  opts: {
    public?: boolean;
    summary?: string;
    request?: RouteConfig["request"];
    responses: Record<number, { description: string; schema?: z.ZodTypeAny }>;
  },
): void {
  registry.registerPath({
    method,
    path,
    summary: opts.summary,
    security: opts.public ? undefined : auth,
    request: opts.request,
    responses: Object.fromEntries(
      Object.entries(opts.responses).map(([status, r]) => [
        status,
        {
          description: r.description,
          content: r.schema ? { "application/json": { schema: r.schema } } : undefined,
        },
      ]),
    ),
  });
}

function jsonBody(schema: z.ZodTypeAny): RouteConfig["request"] {
  return { body: { content: { "application/json": { schema } } } };
}

/* --------------------- Health (public) --------------------- */
register("get", "/health/live", { public: true, responses: { 200: { description: "OK" } } });
register("get", "/health/ready", {
  public: true,
  responses: {
    200: { description: "Ready" },
    503: { description: "Dependency down" },
  },
});

/* --------------------- Currencies --------------------- */
register("get", "/currencies", {
  public: true,
  summary: "Available currencies for pricing",
  responses: { 200: { description: "Currency catalog", schema: currencyListResponseSchema } },
});

/* --------------------- Auth --------------------- */
import {
  registerRequestSchema,
  loginRequestSchema,
  refreshRequestSchema,
  logoutRequestSchema,
  changeEmailRequestSchema,
  changePasswordRequestSchema,
  deleteAccountRequestSchema,
  updateLocationRequestSchema,
  totpConfirmRequestSchema,
  totpVerifyRequestSchema,
  totpDisableRequestSchema,
  totpRecoveryRequestSchema,
  totpSetupResponseSchema,
  totpConfirmResponseSchema,
} from "../schemas/common.js";
import {
  authTokensResponseSchema,
  login2faResponseSchema,
  userResponseSchema,
  profileResponseSchema,
  skillResponseSchema,
  gigResponseSchema,
  gigRetrieveResponseSchema,
  contractResponseSchema,
  contractListItemSchema,
  reviewResponseSchema,
  chatRoomResponseSchema,
  messageResponseSchema,
  mediaPresignResponseSchema,
} from "../schemas/responses.js";
import {
  profileUpdateRequestSchema,
  skillCreateRequestSchema,
  skillUpdateRequestSchema,
  gigCreateRequestSchema,
  gigUpdateRequestSchema,
  reviewUpdateRequestSchema,
} from "../schemas/domains.js";
import {
  contractCreateRequestSchema,
  contractUpdateRequestSchema,
  contractAcceptRequestSchema,
  chatRoomCreateRequestSchema,
  chatMessageSendRequestSchema,
  mediaPresignRequestSchema,
} from "../schemas/common.js";

register("post", "/auth/register", {
  public: true,
  summary: "Register a user (creates User + Profile + ClientProfile + TalentProfile)",
  request: jsonBody(registerRequestSchema),
  responses: { 201: { description: "Tokens + user", schema: authTokensResponseSchema } },
});
register("post", "/auth/login", {
  public: true,
  request: jsonBody(loginRequestSchema),
  responses: {
    200: {
      description: "Tokens or 2FA interrupt",
      schema: z.union([authTokensResponseSchema, login2faResponseSchema]),
    },
    401: { description: "Invalid credentials" },
  },
});
register("post", "/auth/refresh", {
  public: true,
  request: jsonBody(refreshRequestSchema),
  responses: { 200: { description: "New tokens", schema: authTokensResponseSchema } },
});
register("post", "/auth/logout", {
  request: jsonBody(logoutRequestSchema),
  responses: { 204: { description: "Revoked" } },
});
register("get", "/auth/user", {
  responses: { 200: { description: "Authenticated user", schema: userResponseSchema } },
});
register("post", "/auth/change-email", {
  request: jsonBody(changeEmailRequestSchema),
  responses: { 200: { description: "Email changed", schema: userResponseSchema } },
});
register("post", "/auth/change-password", {
  request: jsonBody(changePasswordRequestSchema),
  responses: { 200: { description: "Password changed" } },
});
register("post", "/auth/delete-account", {
  request: jsonBody(deleteAccountRequestSchema),
  responses: { 204: { description: "Anonymized" } },
});
register("patch", "/auth/update-location", {
  request: jsonBody(updateLocationRequestSchema),
  responses: { 200: { description: "User with new location", schema: userResponseSchema } },
});
register("post", "/auth/totp/setup", {
  responses: { 200: { description: "Secret + otpauthUrl", schema: totpSetupResponseSchema } },
});
register("post", "/auth/totp/confirm", {
  request: jsonBody(totpConfirmRequestSchema),
  responses: { 200: { description: "Recovery codes", schema: totpConfirmResponseSchema } },
});
register("post", "/auth/totp/verify", {
  public: true,
  request: jsonBody(totpVerifyRequestSchema),
  responses: { 200: { description: "Tokens", schema: authTokensResponseSchema } },
});
register("post", "/auth/totp/disable", {
  request: jsonBody(totpDisableRequestSchema),
  responses: { 200: { description: "2FA disabled" } },
});
register("post", "/auth/totp/recovery", {
  request: jsonBody(totpRecoveryRequestSchema),
  responses: { 200: { description: "New recovery codes", schema: totpConfirmResponseSchema } },
});

/* --------------------- Media --------------------- */
register("post", "/media/presign", {
  request: jsonBody(mediaPresignRequestSchema),
  responses: { 200: { description: "Presigned PUT", schema: mediaPresignResponseSchema } },
});

// Media read path (ADR 0011): 302 to a short-lived presigned GET.
// `profile`/`gig` objects are public marketplace content; `message` attachments
// require a Bearer token.
register("get", "/media/:userId/:scope/:filename", {
  public: true,
  summary: "Redirect to a short-lived presigned GET for a stored object",
  responses: {
    302: { description: "Redirect to the presigned object URL" },
    401: { description: "Authentication required (`message` scope)" },
    404: { description: "Malformed key" },
  },
});

/* --------------------- Profile --------------------- */
register("get", "/profile/retrieve", {
  responses: { 200: { description: "Profile + gigCount", schema: profileResponseSchema } },
});
register("patch", "/profile/update", {
  request: jsonBody(profileUpdateRequestSchema),
  responses: { 200: { description: "Updated profile", schema: profileResponseSchema } },
});

/* --------------------- Skills --------------------- */
register("get", "/skills/search", {
  responses: { 200: { description: "Skills near a point", schema: pageEnvelopeSchema(skillResponseSchema) } },
});
register("get", "/skills/list", {
  responses: { 200: { description: "Skills for a talent", schema: pageEnvelopeSchema(skillResponseSchema) } },
});
register("get", "/skills/retrieve/:skillId", {
  responses: { 200: { description: "A skill", schema: skillResponseSchema } },
});
register("post", "/skills/create", {
  request: jsonBody(skillCreateRequestSchema),
  responses: { 201: { description: "Created skill", schema: skillResponseSchema } },
});
register("patch", "/skills/update/:skillId", {
  request: jsonBody(skillUpdateRequestSchema),
  responses: { 200: { description: "Updated skill", schema: skillResponseSchema } },
});
register("delete", "/skills/delete/:skillId", {
  responses: { 204: { description: "Deleted" } },
});
register("get", "/skills/my-skills", {
  responses: { 200: { description: "Own skills", schema: pageEnvelopeSchema(skillResponseSchema) } },
});

/* --------------------- Gigs --------------------- */
register("get", "/gigs/list", {
  responses: { 200: { description: "Gigs for a talent", schema: pageEnvelopeSchema(gigResponseSchema) } },
});
register("get", "/gigs/retrieve/:gigId", {
  responses: { 200: { description: "Gig + talentInfo", schema: gigRetrieveResponseSchema } },
});
register("post", "/gigs/create", {
  request: jsonBody(gigCreateRequestSchema),
  responses: { 201: { description: "Created gig", schema: gigResponseSchema } },
});
register("patch", "/gigs/update/:gigId", {
  request: jsonBody(gigUpdateRequestSchema),
  responses: { 200: { description: "Updated gig", schema: gigResponseSchema } },
});
register("delete", "/gigs/delete/:gigId", {
  responses: { 204: { description: "Deleted" } },
});
register("get", "/gigs/search", {
  responses: {
    200: { description: "Active gigs near a point", schema: pageEnvelopeSchema(gigResponseSchema) },
  },
});
register("get", "/gigs/my-gigs", {
  responses: { 200: { description: "Own gigs", schema: pageEnvelopeSchema(gigResponseSchema) } },
});

/* --------------------- Contracts --------------------- */
register("get", "/contracts/list", {
  responses: { 200: { description: "Contract list", schema: pageEnvelopeSchema(contractListItemSchema) } },
});
register("get", "/contracts/retrieve/:contractId", {
  responses: { 200: { description: "A contract", schema: contractResponseSchema } },
});
register("post", "/contracts/create", {
  request: jsonBody(contractCreateRequestSchema),
  responses: { 201: { description: "Proposal created", schema: contractResponseSchema } },
});
register("patch", "/contracts/update/:contractId", {
  request: jsonBody(contractUpdateRequestSchema),
  responses: { 200: { description: "Updated contract", schema: contractResponseSchema } },
});
register("delete", "/contracts/delete/:contractId", {
  responses: { 204: { description: "Deleted" } },
});
register("patch", "/contracts/accept/:contractId", {
  request: jsonBody(contractAcceptRequestSchema),
  responses: { 200: { description: "Accepted (Active)", schema: contractResponseSchema } },
});

/* --------------------- Reviews --------------------- */
register("get", "/reviews/list", {
  responses: { 200: { description: "Reviews for a gig", schema: pageEnvelopeSchema(reviewResponseSchema) } },
});
register("get", "/reviews/retrieve/:reviewId", {
  responses: { 200: { description: "A review", schema: reviewResponseSchema } },
});
register("patch", "/reviews/update/:reviewId", {
  request: jsonBody(reviewUpdateRequestSchema),
  responses: { 200: { description: "Updated review", schema: reviewResponseSchema } },
});
register("get", "/reviews/my-reviews", {
  responses: {
    200: { description: "Reviews involving the user", schema: pageEnvelopeSchema(reviewResponseSchema) },
  },
});

/* --------------------- Talents --------------------- */
register("get", "/talents/search", {
  responses: {
    200: { description: "Talent near a point", schema: pageEnvelopeSchema(z.object({ id: z.string() })) },
  },
});

/* --------------------- Chat --------------------- */
register("get", "/chat/rooms", {
  responses: {
    200: { description: "Rooms for the user", schema: pageEnvelopeSchema(chatRoomResponseSchema) },
  },
});
register("post", "/chat/rooms/create", {
  request: jsonBody(chatRoomCreateRequestSchema),
  responses: { 200: { description: "Existing or new room", schema: chatRoomResponseSchema } },
});
register("get", "/chat/rooms/:roomId/messages", {
  responses: {
    200: { description: "Messages (cursor)", schema: cursorEnvelopeSchema(messageResponseSchema) },
  },
});
register("post", "/chat/rooms/:roomId/messages", {
  request: jsonBody(chatMessageSendRequestSchema),
  responses: { 201: { description: "Sent message", schema: messageResponseSchema } },
});
