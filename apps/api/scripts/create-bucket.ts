import { S3Client, CreateBucketCommand, HeadBucketCommand } from "@aws-sdk/client-s3";
import { config } from "@pahoy/config";

/**
 * Idempotently ensure the configured S3/MinIO bucket exists.
 * Used by CI (and local bootstrap) before the media integration tests.
 */
const s3 = new S3Client({
  region: config.S3_REGION,
  endpoint: config.S3_ENDPOINT,
  credentials: {
    accessKeyId: config.S3_ACCESS_KEY_ID,
    secretAccessKey: config.S3_SECRET_ACCESS_KEY,
  },
  forcePathStyle: !config.S3_ENDPOINT.includes("amazonaws.com"),
});

async function main(): Promise<void> {
  try {
    await s3.send(new HeadBucketCommand({ Bucket: config.S3_BUCKET }));
    console.info(`S3 bucket "${config.S3_BUCKET}" already exists`);
  } catch {
    await s3.send(new CreateBucketCommand({ Bucket: config.S3_BUCKET }));
    console.info(`S3 bucket "${config.S3_BUCKET}" created`);
  }
}

main().catch((err: unknown) => {
  console.error("Failed to ensure S3 bucket:", err);
  process.exitCode = 1;
});
