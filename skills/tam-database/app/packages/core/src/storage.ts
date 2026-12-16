import { createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import type { Readable } from "node:stream";
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import { z } from "zod";
import { envSlice } from "./config";

// Graphed project object storage (S3-compatible, private to this project).
// Credentials are injected by hosted services/jobs and `graphed dev run`.
const storageEnv = z.object({
  GRAPHED_STORAGE_ENDPOINT: z.string().optional(),
  GRAPHED_STORAGE_BUCKET: z.string().optional(),
  GRAPHED_STORAGE_ACCESS_KEY_ID: z.string().optional(),
  GRAPHED_STORAGE_SECRET_ACCESS_KEY: z.string().optional(),
});

function client(): { s3: S3Client; bucket: string } | null {
  const env = envSlice(storageEnv);
  if (!env.GRAPHED_STORAGE_ENDPOINT || !env.GRAPHED_STORAGE_BUCKET || !env.GRAPHED_STORAGE_ACCESS_KEY_ID || !env.GRAPHED_STORAGE_SECRET_ACCESS_KEY) return null;
  return {
    bucket: env.GRAPHED_STORAGE_BUCKET,
    s3: new S3Client({
      region: "us-west-2",
      endpoint: env.GRAPHED_STORAGE_ENDPOINT,
      forcePathStyle: true,
      credentials: { accessKeyId: env.GRAPHED_STORAGE_ACCESS_KEY_ID, secretAccessKey: env.GRAPHED_STORAGE_SECRET_ACCESS_KEY },
    }),
  };
}

export function storageConfigured(): boolean {
  return client() !== null;
}

export async function storageExists(key: string): Promise<boolean> {
  const c = client();
  if (!c) return false;
  try {
    await c.s3.send(new HeadObjectCommand({ Bucket: c.bucket, Key: key }));
    return true;
  } catch {
    return false;
  }
}

/** Multipart upload of a local file (large files go through the public storage gateway). */
export async function uploadFile(localPath: string, key: string): Promise<void> {
  const c = client();
  if (!c) throw new Error("Project storage is not configured (run inside Graphed or `graphed dev run`).");
  await new Upload({ client: c.s3, params: { Bucket: c.bucket, Key: key, Body: createReadStream(localPath) } }).done();
}

export async function downloadFile(key: string, localPath: string): Promise<void> {
  const c = client();
  if (!c) throw new Error("Project storage is not configured (run inside Graphed or `graphed dev run`).");
  const obj = await c.s3.send(new GetObjectCommand({ Bucket: c.bucket, Key: key }));
  await pipeline(obj.Body as Readable, createWriteStream(localPath));
}

export async function downloadText(key: string): Promise<string> {
  const c = client();
  if (!c) throw new Error("Project storage is not configured (run inside Graphed or `graphed dev run`).");
  const obj = await c.s3.send(new GetObjectCommand({ Bucket: c.bucket, Key: key }));
  return obj.Body!.transformToString();
}

export async function uploadText(key: string, body: string, contentType = "application/json"): Promise<void> {
  const c = client();
  if (!c) throw new Error("Project storage is not configured (run inside Graphed or `graphed dev run`).");
  await c.s3.send(new PutObjectCommand({ Bucket: c.bucket, Key: key, Body: body, ContentType: contentType }));
}
