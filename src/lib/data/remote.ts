// Server side: in production the derived data lives in a private S3 bucket, not in the
// deployment (its licences forbid redistribution, so it is never committed). On first use
// each file is downloaded into the function's temp folder and then read like a local file.
// Locally, with data/derived/ on disk, nothing is fetched.
//
//   FLOOD_DATA_BUCKET    bucket name (unset = local files only)
//   FLOOD_DATA_REGION    bucket region (default us-east-1)
//   FLOOD_DATA_ROLE_ARN  IAM role the Vercel project assumes through OIDC (no stored keys);
//                        without it the default AWS credential chain is used (aws login)
//
// python scripts/build_derived.py && npm run data:upload   refreshes the bucket.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { S3Client } from "@aws-sdk/client-s3";

const PREFIX = "derived/";
/** Downloaded files land here, mirroring the repo layout (…/data/derived/<name>). */
export const MIRROR = join(tmpdir(), "flood-data");

export const remoteBucket = () => process.env.FLOOD_DATA_BUCKET || null;

let client: Promise<S3Client> | null = null;
function s3(): Promise<S3Client> {
  client ??= (async () => {
    const { S3Client } = await import("@aws-sdk/client-s3");
    const region = process.env.FLOOD_DATA_REGION || "us-east-1";
    const roleArn = process.env.FLOOD_DATA_ROLE_ARN;
    if (!roleArn) return new S3Client({ region });
    const { awsCredentialsProvider } = await import("@vercel/oidc-aws-credentials-provider");
    return new S3Client({ region, credentials: awsCredentialsProvider({ roleArn }) });
  })();
  return client;
}

const local = (name: string) => join(/*turbopackIgnore: true*/ process.cwd(), "data/derived", name);
const mirrored = (name: string) => join(MIRROR, "data/derived", name);
const inflight = new Map<string, Promise<boolean>>();

/** Is data/derived/<name> readable now? Fetches it from the bucket when it isn't on disk. */
export function ensureDerived(name: string): Promise<boolean> {
  if (existsSync(local(name)) || existsSync(mirrored(name))) return Promise.resolve(true);
  const bucket = remoteBucket();
  if (!bucket) return Promise.resolve(false);
  let p = inflight.get(name);
  if (!p) {
    p = (async () => {
      const { GetObjectCommand } = await import("@aws-sdk/client-s3");
      try {
        const res = await (await s3()).send(new GetObjectCommand({ Bucket: bucket, Key: PREFIX + name }));
        const bytes = await res.Body!.transformToByteArray();
        const dest = mirrored(name);
        mkdirSync(dirname(dest), { recursive: true });
        writeFileSync(dest, bytes);
        return true;
      } catch (e) {
        const code = (e as { name?: string }).name;
        if (code === "NoSuchKey" || code === "NotFound") return false;
        throw e;
      } finally {
        inflight.delete(name);
      }
    })();
    inflight.set(name, p);
  }
  return p;
}

/** Fetch several derived files in parallel; a missing one just stays missing. */
export const ensureAll = (names: string[]) => Promise.all(names.map((n) => ensureDerived(n).catch(() => false)));

/** The bucket's top-level derived files, for the Sources tab (null when there's no bucket). */
export async function listRemote(): Promise<{ name: string; bytes: number; modified: string }[] | null> {
  const bucket = remoteBucket();
  if (!bucket) return null;
  const { ListObjectsV2Command } = await import("@aws-sdk/client-s3");
  const out: { name: string; bytes: number; modified: string }[] = [];
  let token: string | undefined;
  do {
    const res = await (await s3()).send(new ListObjectsV2Command({ Bucket: bucket, Prefix: PREFIX, Delimiter: "/", ContinuationToken: token }));
    for (const o of res.Contents ?? []) {
      if (!o.Key || o.Key === PREFIX) continue;
      out.push({ name: o.Key.slice(PREFIX.length), bytes: o.Size ?? 0, modified: (o.LastModified ?? new Date()).toISOString() });
    }
    token = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (token);
  return out;
}
