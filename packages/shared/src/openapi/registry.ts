import { OpenAPIRegistry, extendZodWithOpenApi } from "@asteasolutions/zod-to-openapi";
import { z } from "zod";

// Patch Zod schemas with `.openapi()` (required before registering/register).
extendZodWithOpenApi(z);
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
  contractCreateRequestSchema,
  contractUpdateRequestSchema,
  contractAcceptRequestSchema,
  chatRoomCreateRequestSchema,
  chatMessageSendRequestSchema,
  mediaPresignRequestSchema,
  profileUpdateRequestSchema,
  skillCreateRequestSchema,
  skillUpdateRequestSchema,
  gigCreateRequestSchema,
  gigUpdateRequestSchema,
  reviewUpdateRequestSchema,
} from "../schemas/index.js";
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
  pageMetaSchema,
  errorEnvelopeSchema,
} from "../schemas/responses.js";

export const registry = new OpenAPIRegistry();

// Register reusable schemas under stable component names.
const componentSchemas = {
  RegisterRequest: registerRequestSchema,
  LoginRequest: loginRequestSchema,
  RefreshRequest: refreshRequestSchema,
  LogoutRequest: logoutRequestSchema,
  ChangeEmailRequest: changeEmailRequestSchema,
  ChangePasswordRequest: changePasswordRequestSchema,
  DeleteAccountRequest: deleteAccountRequestSchema,
  UpdateLocationRequest: updateLocationRequestSchema,
  TotpConfirmRequest: totpConfirmRequestSchema,
  TotpVerifyRequest: totpVerifyRequestSchema,
  TotpDisableRequest: totpDisableRequestSchema,
  TotpRecoveryRequest: totpRecoveryRequestSchema,
  TotpSetupResponse: totpSetupResponseSchema,
  TotpConfirmResponse: totpConfirmResponseSchema,
  ContractCreateRequest: contractCreateRequestSchema,
  ContractUpdateRequest: contractUpdateRequestSchema,
  ContractAcceptRequest: contractAcceptRequestSchema,
  ChatRoomCreateRequest: chatRoomCreateRequestSchema,
  ChatMessageSendRequest: chatMessageSendRequestSchema,
  MediaPresignRequest: mediaPresignRequestSchema,
  ProfileUpdateRequest: profileUpdateRequestSchema,
  SkillCreateRequest: skillCreateRequestSchema,
  SkillUpdateRequest: skillUpdateRequestSchema,
  GigCreateRequest: gigCreateRequestSchema,
  GigUpdateRequest: gigUpdateRequestSchema,
  ReviewUpdateRequest: reviewUpdateRequestSchema,
  AuthTokensResponse: authTokensResponseSchema,
  Login2faResponse: login2faResponseSchema,
  UserResponse: userResponseSchema,
  ProfileResponse: profileResponseSchema,
  SkillResponse: skillResponseSchema,
  GigResponse: gigResponseSchema,
  GigRetrieveResponse: gigRetrieveResponseSchema,
  ContractResponse: contractResponseSchema,
  ContractListItem: contractListItemSchema,
  ReviewResponse: reviewResponseSchema,
  ChatRoomResponse: chatRoomResponseSchema,
  MessageResponse: messageResponseSchema,
  MediaPresignResponse: mediaPresignResponseSchema,
  PageMeta: pageMetaSchema,
  ErrorEnvelope: errorEnvelopeSchema,
};

for (const [name, schema] of Object.entries(componentSchemas)) {
  registry.register(name, schema);
}

/** Bearer security scheme for authed routes. */
registry.registerComponent("securitySchemes", "bearerAuth", {
  type: "http",
  scheme: "bearer",
  bearerFormat: "JWT",
});
