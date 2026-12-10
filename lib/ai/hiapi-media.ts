import { createHash } from "node:crypto";
import { extractR2Key, getSignedUrlFromR2, uploadToR2 } from "@/lib/cloudflare/r2";
import { db, mediaCleanupJobs } from "@/lib/db";
import { assertReferenceMediaAccess, type ReferenceMediaContext } from "./reference-media-access";
import { HiapiRequestError, type HiapiTaskOutput } from "./hiapi-client";

// HiAPI may wait in a queue before it fetches reference media, so links outlive the queue.
const REFERENCE_URL_TTL_SECONDS = 6 * 60 * 60;
const MAX_OUTPUT_BYTES = { image: 30 * 1024 * 1024, video: 200 * 1024 * 1024 } as const;
// Whole download (headers and body), not just the time to first byte.
const OUTPUT_DOWNLOAD_TIMEOUT_MS = 120_000;

/** Result links are only fetched from HiAPI's own result host (verified 2026-12-07: temp.hiapi.sh). */
export function hiapiOutputHosts() {
  return (process.env.HIAPI_OUTPUT_HOSTS || "temp.hiapi.sh").split(",").map(host => host.trim().toLowerCase()).filter(Boolean);
}

/**
 * HiAPI reads reference media by URL. Only media the user owns in our storage is
 * accepted, and it is shared through a short-lived signed link, never a public one.
 */
export async function hiapiReferenceUrl(url: string, kind: "image" | "video", context: ReferenceMediaContext | undefined) {
  if (!context) throw new HiapiRequestError("invalid_request", undefined, "not_sent", undefined, "缺少参考素材的账户上下文。");
  const key = extractR2Key(url);
  if (!key) throw new HiapiRequestError("invalid_request", undefined, "not_sent", undefined, "请使用当前站点上传的参考素材。");
  try { await assertReferenceMediaAccess(context, url, kind); }
  catch (error) { throw new HiapiRequestError("invalid_request", undefined, "not_sent", error, "参考素材不属于当前账户。"); }
  return getSignedUrlFromR2(key, REFERENCE_URL_TTL_SECONDS);
}

function outputExtension(contentType: string, kind: "image" | "video") {
  if (contentType === "image/jpeg") return "jpg";
  if (contentType === "image/webp") return "webp";
  if (contentType === "video/quicktime") return "mov";
  return kind === "image" ? "png" : "mp4";
}

/**
 * HiAPI result links expire, so successful outputs are copied into our storage.
 * The storage key is derived from the task, so repeated polls overwrite one object
 * and register one cleanup job instead of accumulating copies.
 */
export async function persistHiapiOutput(taskId: string, output: HiapiTaskOutput, index: number, kind: "image" | "video") {
  let source: URL;
  try { source = new URL(output.url); } catch { throw new HiapiRequestError("upstream_error", undefined, "unknown"); }
  // Never follow redirects or other hosts: a result URL must not reach internal services.
  if (source.protocol !== "https:" || source.username || source.password || source.port || !hiapiOutputHosts().includes(source.hostname.toLowerCase())) {
    throw new HiapiRequestError("upstream_error", undefined, "unknown", undefined, "HiAPI 返回了非预期的结果地址，已拒绝下载。");
  }
  let response: Response;
  try { response = await fetch(source, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(OUTPUT_DOWNLOAD_TIMEOUT_MS) }); }
  catch (error) { throw new HiapiRequestError("upstream_error", undefined, "unknown", error, `HiAPI ${kind === "image" ? "图片" : "视频"}结果暂时无法下载，请稍后再查询任务。`); }
  const contentType = response.headers.get("content-type")?.split(";")[0].trim() || "";
  const maxBytes = MAX_OUTPUT_BYTES[kind];
  if (!response.ok || !response.body || !contentType.startsWith(`${kind}/`) || Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new HiapiRequestError("upstream_error", response.status, "unknown", undefined, `HiAPI ${kind === "image" ? "图片" : "视频"}结果暂时无法下载，请稍后再查询任务。`);
  }
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0;
  try {
    while (true) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try { chunk = await reader.read(); }
      catch (error) { throw new HiapiRequestError("upstream_error", undefined, "unknown", error, `HiAPI ${kind === "image" ? "图片" : "视频"}结果下载中断或超时，请稍后再查询任务。`); }
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxBytes) throw new HiapiRequestError("upstream_error", undefined, "unknown", undefined, "HiAPI 返回的结果超过存储大小限制。");
      chunks.push(chunk.value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  const taskHash = createHash("sha256").update(taskId).digest("hex").slice(0, 32);
  const storageKey = `generated/hiapi/${taskHash}-${index}.${outputExtension(contentType, kind)}`;
  // Register deletion before uploading so even an interrupted save has a cleanup path.
  await db.insert(mediaCleanupJobs).values({ storageKey, nextAttemptAt: new Date(Date.now() + 7 * 86400000) }).onConflictDoNothing();
  return uploadToR2(Buffer.concat(chunks), storageKey, contentType);
}
