const {
  S3Client, PutObjectCommand, HeadBucketCommand, HeadObjectCommand, GetObjectCommand,
  DeleteObjectCommand, ListObjectsV2Command,
} = require("@aws-sdk/client-s3");
const { createHash } = require("node:crypto");
const { storageConfig, objectPrefix } = require("../../config/storage");
const digestOf = (bytes) => createHash("sha256").update(bytes).digest("hex");
const mismatch = () => Object.assign(new Error("Managed object identity could not be verified"), { code: "OBJECT_IDENTITY" });
let client;

function send(Command, parameters, signal) {
  const { endpoint, region, bucket, accessKeyId, secretAccessKey } = storageConfig();
  client ??= new S3Client({
    endpoint, region, credentials: { accessKeyId, secretAccessKey },
    forcePathStyle: true, maxAttempts: 1,
    requestChecksumCalculation: "WHEN_REQUIRED", responseChecksumValidation: "WHEN_REQUIRED",
  });
  const deadline = AbortSignal.timeout(8000);
  return client.send(new Command({ Bucket: bucket, ...parameters }), {
    abortSignal: signal ? AbortSignal.any([deadline, signal]) : deadline,
  });
}

function verifyIdentity(result, row) {
  if (result.Metadata?.["upload-id"] !== row.id || result.Metadata?.sha256 !== row.sha256 ||
      result.ContentLength !== Number(row.byte_count) || !result.ETag ||
      (row.etag && result.ETag !== row.etag)) throw mismatch();
  return result.ETag;
}

async function inspect(row) {
  try {
    return verifyIdentity(await send(HeadObjectCommand, { Key: row.object_key }), row);
  } catch (error) {
    if (error.$metadata?.httpStatusCode === 404) return null;
    throw error;
  }
}

async function put(row, bytes) {
  const result = await send(PutObjectCommand, {
    Key: row.object_key, Body: bytes, ContentLength: bytes.length, ContentType: "application/pdf",
    CacheControl: "private, no-store", Metadata: { "upload-id": row.id, sha256: row.sha256 },
  });
  if (!result.ETag) throw mismatch();
  const etag = await inspect({ ...row, etag: result.ETag });
  if (!etag) throw mismatch();
  return etag;
}

async function read(row) {
  const timeout = AbortSignal.timeout(8000);
  const result = await send(GetObjectCommand, { Key: row.object_key, IfMatch: row.etag }, timeout);
  const stop = () => result.Body.destroy();
  timeout.addEventListener("abort", stop, { once: true });
  try {
    if (timeout.aborted) throw mismatch();
    verifyIdentity(result, row);
    const bytes = Buffer.alloc(Number(row.byte_count));
    let offset = 0;
    for await (const chunk of result.Body) {
      if (offset + chunk.length > bytes.length) throw mismatch();
      chunk.copy(bytes, offset);
      offset += chunk.length;
    }
    if (offset !== bytes.length || digestOf(bytes) !== row.sha256) throw mismatch();
    return bytes;
  } finally {
    timeout.removeEventListener("abort", stop);
    stop();
  }
}

const remove = (row) => send(DeleteObjectCommand, { Key: row.object_key });
async function verifyBucket() {
  const { endpoint, bucket } = storageConfig();
  await send(HeadBucketCommand, {});
  const probe = "printsafe-private-probe.pdf";
  await send(HeadObjectCommand, { Key: probe });
  const base = new URL(endpoint);
  // Supabase exposes a separate public object route, even for S3-created objects.
  const publicPath = base.pathname.replace(/\/$/, "").endsWith("/storage/v1/s3")
    ? "/storage/v1/object/public/" : "/";
  const response = await fetch(new URL(publicPath + encodeURIComponent(bucket) + "/" + probe, base), {
    method: "GET", redirect: "error", signal: AbortSignal.timeout(2500),
  });
  await response.body?.cancel();
  if (![400, 401, 403, 404].includes(response.status)) throw mismatch();
}
const list = (cursor) => send(ListObjectsV2Command, {
  Prefix: objectPrefix, MaxKeys: 100, ...(cursor && { ContinuationToken: cursor }),
});

module.exports = { objectPrefix, digestOf, put, inspect, read, remove, list, verifyBucket };
