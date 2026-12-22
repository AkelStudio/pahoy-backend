import { randomUUID } from "node:crypto";
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { config } from "@pahoy/config";
import { ValidationError, Forbidden, NotFound } from "@pahoy/shared";
import type { MediaScope } from "@pahoy/shared/schemas";

/**
 * S3/MinIO abstraction (design §4.5, F-MEDIA-1). Presigns PUT URLs scoped to
 * the authenticated user's namespace (`<userId>/<scope>/...`) with a short TTL,
 * enforced type/size allow-list, and key-ownership verification.
 */

export const ALLOWED_CONTENT_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "application/pdf",
  "video/mp4",
  "text/plain",
]);

/** Max object size in bytes (10 MiB images/docs, 50 MiB video). */
const MAX_SIZE_IMG = 10 * 1024 * 1024;
const MAX_SIZE_VIDEO = 50 * 1024 * 1024;

/**
 * Presigned URLs are consumed by external clients, so they must be signed for
 * the **public** endpoint (ADR 0009), not the internal one the server would use
 * for its own S3 calls. Falls back to `S3_ENDPOINT` when unset (local/CI).
 */
const presignEndpoint = config.S3_PUBLIC_ENDPOINT ?? config.S3_ENDPOINT;

/** S3 client for presigning — omit path-style restriction for AWS; MinIO needs path-style. */
const s3 = new S3Client({
  region: config.S3_REGION,
  endpoint: presignEndpoint,
  credentials: {
    accessKeyId: config.S3_ACCESS_KEY_ID,
    secretAccessKey: config.S3_SECRET_ACCESS_KEY,
  },
  forcePathStyle: !presignEndpoint.includes("amazonaws.com"),
  // Presigned PUTs: the client uploads afterwards, so it cannot supply the
  // CRC32 the SDK would otherwise embed (checksum of an empty body) in the
  // signed URL — strict S3 stores reject that mismatch (BadDigest).
  requestChecksumCalculation: "WHEN_REQUIRED",
});

/** Build the S3 object key for a user's upload (design §4.5: `<userId>/<scope>/<name>`). */
function buildObjectKey(
  userId: string,
  scope: MediaScope,
  clientKey: string | undefined,
  contentType: string,
): string {
  const prefix = `${userId}/${scope}/`;
  if (clientKey && clientKey.trim().length > 0) {
    // Client suggestion: sanitize to a bare filename and keep it inside the
    // user's namespace. Never allow path escapes or a foreign prefix.
    const base = clientKey.split("/").pop() ?? "";
    const safe = base.replace(/[^\w.-]/g, "").slice(0, 120);
    if (safe.length > 0) return `${prefix}${safe}`;
  }
  return `${prefix}${randomUUID()}.${extensionFor(contentType)}`;
}

function extensionFor(contentType: string): string {
  const map: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
    "application/pdf": "pdf",
    "video/mp4": "mp4",
    "text/plain": "txt",
  };
  return map[contentType] ?? "bin";
}

function maxSizeFor(contentType: string): number {
  return contentType.startsWith("video/") ? MAX_SIZE_VIDEO : MAX_SIZE_IMG;
}

/** Validate that a caller-supplied key belongs to this user's namespace. */
export function assertOwnedKey(key: string, userId: string): void {
  const prefix = `${userId}/`;
  if (!key.startsWith(prefix)) {
    throw new Forbidden("Key does not belong to your upload namespace");
  }
}

/** Validate that a full upload URL resolves to this user's namespace. */
export function isOwnedUrl(url: string, userId: string): boolean {
  try {
    const u = new URL(url);
    // Path is /<bucket>/<userId>/<scope>/<name> — strip the bucket segment.
    const segments = u.pathname.split("/").filter(Boolean);
    // [bucket, userId, ...]
    if (segments.length < 3) return false;
    const key = segments.slice(1).join("/");
    return decodeURIComponent(key).startsWith(`${userId}/`);
  } catch {
    return false;
  }
}

export interface MediaUploadRef {
  url: string;
  key: string;
  headers: Record<string, string>;
}

/**
 * Presign a PUT upload (F-MEDIA-1): validate type/scope, build a user-scoped
 * key, presign with a short TTL. `key?` lets the client suggest a name but it
 * is ALWAYS namespaced under the user's prefix.
 */
export async function presignUpload(
  userId: string,
  input: { key?: string; contentType: string; scope: MediaScope; size?: number },
): Promise<MediaUploadRef> {
  // Allow-list + size gating.
  if (!ALLOWED_CONTENT_TYPES.has(input.contentType)) {
    throw new ValidationError({
      contentType: [input.contentType, "is not an allowed content type"],
    });
  }
  const maxSize = maxSizeFor(input.contentType);

  // A declared size is checked against the per-type cap and signed into the PUT
  // (authoritative storage ceiling); without it, behaviour is unchanged.
  if (input.size !== undefined && input.size > maxSize) {
    throw new ValidationError({
      size: [`must be ≤ ${maxSize} bytes for ${input.contentType}`],
    });
  }

  // Build the object key: user-namespaced, client key sanitized if provided.
  const objectKey = buildObjectKey(userId, input.scope, input.key, input.contentType);

  const command = new PutObjectCommand({
    Bucket: config.S3_BUCKET,
    Key: objectKey,
    ContentType: input.contentType,
    // S3/MinIO reject a body whose Content-Length differs from the signed value.
    ...(input.size !== undefined ? { ContentLength: input.size } : {}),
  });

  const url = await getSignedUrl(s3, command, { expiresIn: config.S3_PRESIGN_TTL });

  return {
    url,
    key: objectKey,
    headers: {
      "content-type": input.contentType,
      // Max-size ceiling enforced by the client + validated later via metadata.
      "x-amz-content-sha256": "UNSIGNED-PAYLOAD",
      "X-Presigned-Size-Limit": String(maxSize),
    },
  };
}

/** Scopes whose objects are readable without authentication (marketplace content). */
export const PUBLIC_READ_SCOPES: ReadonlySet<string> = new Set(["profile", "gig"]);

const MEDIA_SCOPES: ReadonlySet<string> = new Set(["profile", "gig", "message"]);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FILENAME_RE = /^[\w.-]{1,120}$/;

/**
 * Whether the key matches our own object-key shape
 * (`<userUuid>/<profile|gig|message>/<safe-filename>`). Bounds media reads so
 * the API cannot act as an open proxy to arbitrary bucket keys.
 */
export function isMediaKey(input: { userId: string; scope: string; filename: string }): boolean {
  return UUID_RE.test(input.userId) && MEDIA_SCOPES.has(input.scope) && FILENAME_RE.test(input.filename);
}

export interface DownloadTarget {
  url: string;
  expiresIn: number;
}

/**
 * Build a short-lived presigned GET URL for a stored object (ADR 0011).
 * Malformed keys → 404 (no shape oracle).
 */
export async function presignDownload(input: {
  userId: string;
  scope: string;
  filename: string;
}): Promise<DownloadTarget> {
  if (!isMediaKey(input)) {
    throw new NotFound("Media not found");
  }

  const key = `${input.userId}/${input.scope}/${input.filename}`;
  const url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: config.S3_BUCKET, Key: key }), {
    expiresIn: config.S3_PRESIGN_TTL,
  });
  return { url, expiresIn: config.S3_PRESIGN_TTL };
}
