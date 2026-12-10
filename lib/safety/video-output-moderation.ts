/**
 * Generated-video review using Google Cloud Video Intelligence.
 * The Video Intelligence API is asynchronous, so never publish a video while
 * the Google operation is still pending. This API detects adult content only.
 * https://cloud.google.com/video-intelligence/docs/feature-explicit-content
 */
import { createHash, createSign, randomUUID } from "node:crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isModerationProject } from "./moderation-project";

import { checkedResponse, googleFailure, ModerationError, moderationContext, moderationStage, type ModerationContext, type ModerationFailure } from "./video-moderation-diagnostics";

const API = "https://videointelligence.googleapis.com/v1";
const TOKEN = "https://oauth2.googleapis.com/token";
const STORAGE = "https://storage.googleapis.com";
const INLINE_LIMIT = 8 * 1024 * 1024;
const MAX_DOWNLOAD = 50 * 1024 * 1024;
const SCOPE = "https://www.googleapis.com/auth/cloud-platform";

export const requiresVideoOutputModeration = isModerationProject;
export type OutputDecision = "checking" | "approved" | "review" | "blocked" | "unavailable";
export type OutputVerdict = {
  state: OutputDecision;
  provider: "google_video_intelligence";
  operationName?: string;
  stagedObject?: string;
  videoBytes?: number;
  submissionMode?: "inline" | "gcs";
  failure?: ModerationFailure;
  code?: "not_configured" | "invalid_url" | "video_too_large" | "transport" | "provider_error" | "invalid_response";
};

const verdict = (state: OutputDecision, extra: Omit<OutputVerdict, "state" | "provider"> = {}): OutputVerdict =>
  ({ state, provider: "google_video_intelligence", ...extra });

type ServiceAccount = { type: "service_account"; client_email: string; private_key: string };
function credentials(): ServiceAccount | null {
  try {
    const value: unknown = JSON.parse(process.env.GOOGLE_VIDEO_MODERATION_SERVICE_ACCOUNT_JSON || "null");
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const item = value as Partial<ServiceAccount>;
    if (item.type !== "service_account" || typeof item.private_key !== "string" ||
        typeof item.client_email !== "string" || !item.client_email.endsWith(".gserviceaccount.com")) return null;
    return item as ServiceAccount;
  } catch { return null; }
}

// Per-fetcher cache prevents test/custom transports from sharing credentials; production
// fetch has a single bounded slot. Fingerprinting invalidates cache on key rotation.
const tokenCaches = new WeakMap<typeof fetch, { key: string; expiresAt: number; pending: Promise<string> }>();
async function accessToken(account: ServiceAccount, fetcher: typeof fetch): Promise<string> {
  const key = createHash("sha256").update(account.client_email).update(account.private_key).digest("hex");
  const cached = tokenCaches.get(fetcher);
  if (cached?.key === key && cached.expiresAt > Date.now()) return cached.pending;
  const entry = { key, expiresAt: Date.now() + 30_000, pending: Promise.resolve("") };
  entry.pending = requestToken(account, fetcher).then(({ token, expiresIn }) => {
    entry.expiresAt = Date.now() + Math.max(0, Math.min(expiresIn, 3500) - 60) * 1000;
    return token;
  }).catch(error => { if (tokenCaches.get(fetcher) === entry) tokenCaches.delete(fetcher); throw error; });
  tokenCaches.set(fetcher, entry);
  return entry.pending;
}
async function requestToken(account: ServiceAccount, fetcher: typeof fetch): Promise<{ token: string; expiresIn: number }> {
  const now = Math.floor(Date.now() / 1000);
  const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const unsigned = b64({ alg: "RS256", typ: "JWT" }) + "." +
    b64({ iss: account.client_email, scope: SCOPE, aud: TOKEN, iat: now, exp: now + 3500 });
  const signer = createSign("RSA-SHA256");
  signer.update(unsigned);
  let jwt: string;
  try { jwt = unsigned + "." + signer.sign(account.private_key, "base64url"); }
  catch { throw new ModerationError({ stage: "token", reason: "INVALID_CREDENTIALS", retryable: false }); }
  const response = await fetcher(TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
    cache: "no-store",
    signal: AbortSignal.timeout(20_000),
  });
  await checkedResponse(response, "token");
  const data = await response.json() as { access_token?: unknown; expires_in?: unknown };
  if (typeof data.access_token !== "string" || !data.access_token)
    throw new ModerationError({ stage: "token", reason: "INVALID_TOKEN_RESPONSE", retryable: false });
  return { token: data.access_token, expiresIn: typeof data.expires_in === "number" && Number.isFinite(data.expires_in) ? data.expires_in : 0 };
}

const publicIp = (value: string) => {
  // Refuse local and special address ranges; the generation result is a remote URL.
  const v = value.toLowerCase();
  if (isIP(v) === 4) {
    const n = v.split(".").map(Number);
    return !(n[0] === 0 || n[0] === 10 || n[0] === 127 || n[0] >= 224 ||
      (n[0] === 169 && n[1] === 254) || (n[0] === 172 && n[1] >= 16 && n[1] <= 31) ||
      (n[0] === 192 && n[1] === 168) || (n[0] === 100 && n[1] >= 64 && n[1] <= 127) ||
      (n[0] === 192 && n[1] === 0) || (n[0] === 198 && [18, 19].includes(n[1])));
  }
  if (isIP(v) === 6) return !(v === "::1" || v === "::" || v.startsWith("fe80:") ||
    v.startsWith("fc") || v.startsWith("fd") || v.startsWith("::ffff:"));
  return false;
};

async function safeVideoUrl(input: string): Promise<URL | null> {
  try {
    const url = new URL(input);
    const hostname = url.hostname.toLowerCase();
    if (url.protocol !== "https:" || url.username || url.password || url.port && url.port !== "443" ||
      !hostname.includes(".") || isIP(hostname) || hostname === "localhost" ||
      /(?:^|\.)(?:localhost|local|internal|test)$/.test(hostname)) return null;
    // Block DNS names that currently resolve to private/reserved IP addresses.
    const addresses = await lookup(hostname, { all: true });
    if (!addresses.length || addresses.some(item => !publicIp(item.address))) return null;
    return url;
  } catch { return null; }
}

async function downloadVideo(url: URL, fetcher: typeof fetch): Promise<Buffer> {
  const response = await fetcher(url.toString(), {
    method: "GET", redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(45_000),
  });
  await checkedResponse(response, "download");
  if (!response.body || response.status >= 300) throw new ModerationError({ stage: "download", reason: "INVALID_DOWNLOAD", httpStatus: response.status, retryable: false });
  const advertised = Number(response.headers.get("content-length"));
  if (advertised > MAX_DOWNLOAD) throw Error("too_large");
  const chunks: Uint8Array[] = [];
  const reader = response.body.getReader();
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_DOWNLOAD) throw Error("too_large");
      chunks.push(value);
    }
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  finally { reader.releaseLock(); }
  if (!total) throw Error("download");
  return Buffer.concat(chunks, total);
}

function bucketName(): string | null {
  const name = process.env.GOOGLE_VIDEO_MODERATION_GCS_BUCKET?.trim();
  return name && /^(?!goog)[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/.test(name) ? name : null;
}
async function uploadVideo(buffer: Buffer, token: string, fetcher: typeof fetch): Promise<{ uri: string; stagedObject: string }> {
  const bucket = bucketName();
  if (!bucket) throw new ModerationError({ stage: "gcs_upload", reason: "GCS_BUCKET_NOT_CONFIGURED", retryable: false });
  const object = "prompt-lens-test-output-review/" + randomUUID() + ".mp4";
  const url = `${STORAGE}/upload/storage/v1/b/${encodeURIComponent(bucket)}/o?uploadType=media&name=${encodeURIComponent(object)}`;
  const response = await fetcher(url, {
    method: "POST", headers: {
      Authorization: `Bearer ${token}`, "Content-Type": "video/mp4",
    }, body: new Uint8Array(buffer), cache: "no-store", signal: AbortSignal.timeout(45_000),
  });
  await checkedResponse(response, "gcs_upload");
  return { uri: `gs://${bucket}/${object}`, stagedObject: `${bucket}/${object}` };
}

function safeOperationName(name: unknown): string | undefined {
  return typeof name === "string" &&
    /^(?:(?:projects\/[a-zA-Z0-9_-]+\/locations\/[a-zA-Z0-9_-]+\/)?operations\/[a-zA-Z0-9_.-]+)$/.test(name)
    ? name : undefined;
}

export function parseVideoOutputVerdict(value: unknown): OutputVerdict {
  if (!value || typeof value !== "object" || Array.isArray(value)) return verdict("unavailable", { code: "invalid_response" });
  const response = value as {
    done?: unknown; name?: unknown; error?: unknown;
    response?: { annotationResults?: { explicitAnnotation?: { frames?: { pornographyLikelihood?: unknown }[] }; error?: unknown }[] };
  };
  const operationName = safeOperationName(response.name);
  if (response.error) return verdict("unavailable", { operationName, code: "provider_error", failure: googleFailure("poll", response.error) });
  // Google omits the default false `done` field on pending REST operations.
  if (response.done === false || response.done === undefined) return operationName && response.response === undefined
    ? verdict("checking", { operationName })
    : verdict("unavailable", { code: "invalid_response" });
  if (response.done !== true) return verdict("unavailable", { code: "invalid_response" });
  const results = response.response?.annotationResults;
  if (Array.isArray(results) && results[0]?.error) return verdict("unavailable", { operationName, code: "provider_error", failure: googleFailure("poll", results[0].error) });
  if (!Array.isArray(results) || results.length !== 1) {
    return verdict("unavailable", { operationName, code: "invalid_response" });
  }
  const frames = results[0]?.explicitAnnotation?.frames;
  if (!Array.isArray(frames) || !frames.length) return verdict("review", { operationName });
  const likelihoods = frames.map(frame => frame.pornographyLikelihood);
  if (likelihoods.some(v => v === "VERY_LIKELY" || v === "LIKELY" || v === 5 || v === 4))
    return verdict("blocked", { operationName });
  if (likelihoods.some(v => !["VERY_UNLIKELY", "UNLIKELY", 1, 2].includes(v as string | number)))
    return verdict("review", { operationName });
  return verdict("approved", { operationName });
}

export async function moderateVideoOutput(videoUrl: string, fetcher: typeof fetch = fetch, input: ModerationContext & { stagedObject?: string } = {}): Promise<OutputVerdict> {
  const context = moderationContext(input);
  const account = credentials();
  let stagedObject = validStagedObject(input.stagedObject) ? input.stagedObject : undefined;
  try {
    if (!requiresVideoOutputModeration() || !account) await moderationStage("token", context, async () => {
      throw new ModerationError({ stage: "token", reason: "CREDENTIALS_NOT_CONFIGURED", retryable: false });
    });
    const token = await moderationStage("token", context, () => accessToken(account!, fetcher));
    let body: object;
    if (stagedObject) {
      context.submissionMode = "gcs";
      body = { inputUri: `gs://${stagedObject}`, features: ["EXPLICIT_CONTENT_DETECTION"] };
    } else {
      const content = await moderationStage("download", context, async () => {
        const url = await safeVideoUrl(videoUrl);
        if (!url) throw new ModerationError({ stage: "download", reason: "INVALID_VIDEO_URL", retryable: false });
        const buffer = await downloadVideo(url, fetcher);
        context.videoBytes = buffer.byteLength;
        context.submissionMode = buffer.byteLength > INLINE_LIMIT ? "gcs" : "inline";
        return buffer;
      });
      const upload = content.byteLength > INLINE_LIMIT
        ? await moderationStage("gcs_upload", context, () => uploadVideo(content, token, fetcher)) : undefined;
      stagedObject = upload?.stagedObject;
      body = upload ? { inputUri: upload.uri, features: ["EXPLICIT_CONTENT_DETECTION"] }
        : { inputContent: content.toString("base64"), features: ["EXPLICIT_CONTENT_DETECTION"] };
    }
    const result = await moderationStage("submit", context, async () => {
      const response = await fetcher(`${API}/videos:annotate`, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body), cache: "no-store", signal: AbortSignal.timeout(25_000),
      });
      await checkedResponse(response, "submit");
      const result = parseVideoOutputVerdict(await response.json());
      if (result.state === "unavailable") throw new ModerationError(result.failure
        ? { ...result.failure, stage: "submit", retryable: false }
        : { stage: "submit", reason: "SUBMISSION_OUTCOME_UNKNOWN", retryable: false });
      return result;
    });
    return { ...result, stagedObject, videoBytes: context.videoBytes, submissionMode: context.submissionMode };
  } catch (error) {
    const failure = error instanceof ModerationError ? error.diagnostic : { stage: "submit" as const, reason: "SUBMISSION_OUTCOME_UNKNOWN", retryable: false };
    return verdict("unavailable", { code: "provider_error", failure, stagedObject, videoBytes: context.videoBytes, submissionMode: context.submissionMode });
  }
}

export async function pollVideoOutputModeration(operationName: string, fetcher: typeof fetch = fetch, input: ModerationContext = {}): Promise<OutputVerdict> {
  const context = moderationContext(input);
  const account = credentials();
  const name = safeOperationName(operationName);
  if (!requiresVideoOutputModeration() || !account || !name) return verdict("unavailable", { code: "not_configured", operationName: name, failure: { stage: "poll", reason: "INVALID_POLL_CONFIGURATION", retryable: false } });
  try {
    const token = await moderationStage("token", context, () => accessToken(account, fetcher));
    return await moderationStage("poll", context, async () => {
      const response = await fetcher(`${API}/${name}`, {
        headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(20_000),
      });
      await checkedResponse(response, "poll");
      const result = parseVideoOutputVerdict(await response.json());
      if (result.state === "unavailable") throw new ModerationError(result.failure ?? { stage: "poll", reason: "INVALID_OPERATION_RESPONSE", retryable: false });
      return result;
    });
  } catch (error) {
    const failure = error instanceof ModerationError ? error.diagnostic : { stage: "poll" as const, reason: "INVALID_OPERATION_RESPONSE", retryable: false };
    return verdict("unavailable", { code: "provider_error", operationName: name, failure });
  }
}

function validStagedObject(value: string | undefined): value is string {
  const bucket = bucketName();
  return !!(value && bucket && value.startsWith(bucket + "/prompt-lens-test-output-review/") && /^[a-z0-9._/-]+$/i.test(value));
}

export async function removeStagedModerationVideo(stagedObject: string | undefined, fetcher: typeof fetch = fetch, input: ModerationContext = {}): Promise<void> {
  if (!stagedObject || !requiresVideoOutputModeration()) return;
  const bucket = bucketName();
  if (!bucket || !validStagedObject(stagedObject)) return;
  const account = credentials();
  if (!account) return;
  try {
    const context = moderationContext(input);
    const token = await moderationStage("token", context, () => accessToken(account, fetcher));
    const object = stagedObject.slice(bucket.length + 1);
    await moderationStage("gcs_cleanup", context, async () => {
    const response = await fetcher(`${STORAGE}/storage/v1/b/${encodeURIComponent(bucket)}/o/${encodeURIComponent(object)}`, {
      method: "DELETE", headers: { Authorization: `Bearer ${token}` },
      cache: "no-store", signal: AbortSignal.timeout(10_000),
    });
    if (response.status !== 404) await checkedResponse(response, "gcs_cleanup");
    });
  } catch { /* Failure is logged by stage; bucket lifecycle is the cleanup backstop. */ }
}
