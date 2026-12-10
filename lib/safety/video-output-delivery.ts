import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { appendModerationRecord } from "./moderation-controls";
import { db, videoGeneration, workflowJobs, sceneVersions } from "@/lib/db";
import { moderateVideoOutput, pollVideoOutputModeration, removeStagedModerationVideo, requiresVideoOutputModeration, type OutputVerdict } from "./video-output-moderation";

import { moderationRetry, type ModerationFailure } from "./video-moderation-diagnostics";

type VideoRecord = typeof videoGeneration.$inferSelect;
export type VideoDeliveryStatus = { status: "success" | "generating" | "fail" | "review"; videoUrl?: string; error?: string; stage?: "reviewing_output"; retryAfter?: number };
type ProviderStatus = { state: string; videoUrl?: string; error?: string; raw?: unknown };
type Review = {
  state: "checking" | "approved" | "review" | "blocked" | "unavailable";
  startedAt?: number; checkedAt?: number; retryAfter?: number; requestId?: string;
  provider?: "google_video_intelligence"; operationName?: string; stagedObject?: string; code?: string;
  retryCount?: number; lastFailure?: ModerationFailure; videoBytes?: number; submissionMode?: "inline" | "gcs";
};
const LEASE_MS = 5 * 60_000;


function meta(record: VideoRecord): Record<string, unknown> {
  return record.rawResponse && typeof record.rawResponse === "object" && !Array.isArray(record.rawResponse)
    ? record.rawResponse as Record<string, unknown> : {};
}
function readReview(record: VideoRecord): Review | undefined {
  const x = meta(record).outputReview;
  return x && typeof x === "object" && !Array.isArray(x) ? x as Review : undefined;
}
function safeRaw(record: VideoRecord, review?: Review): Record<string, unknown> {
  const old = meta(record);
  return { ...(old.billing ? { billing: old.billing } : {}), ...(review ? { outputReview: review } : {}) };
}
function inProgress(message = "视频已生成，正在进行输出内容审核。"): VideoDeliveryStatus {
  return { status: "generating", stage: "reviewing_output", error: message };
}
function held(state: "review" | "blocked"): VideoDeliveryStatus {
  return { status: "review", stage: "reviewing_output", error: state === "blocked"
    ? "视频未通过输出安全审核，暂不展示。如需申诉请联系客服。"
    : "视频需要进一步内容审核，暂不展示。" };
}

export function publicVideoRecord(record: VideoRecord): VideoRecord {
  if (!requiresVideoOutputModeration()) return record;
  const review = readReview(record);
  const approved = review?.state === "approved";
  return {
    ...record, videoUrl: approved ? record.videoUrl : null,
    rawResponse: safeRaw(record, review),
    ...(record.status === "completed" && !approved ? { status: "processing" } : {}),
  };
}

/** A durable snapshot CAS serializes cron and client status requests, including polling. */
export async function reconcileVideoDelivery(record: VideoRecord, status: ProviderStatus): Promise<VideoDeliveryStatus> {
  if (!requiresVideoOutputModeration()) throw Error("Video output moderation is not enabled for this deployment");
  const review = readReview(record);
  if (review?.state === "approved" && record.videoUrl) return { status: "success", videoUrl: record.videoUrl };
  if (review?.state === "review" || review?.state === "blocked") return held(review.state);
  const now = Date.now();
  if ((review?.retryAfter || 0) > now) return { ...inProgress(), retryAfter: review!.retryAfter };
  if (review?.state === "checking" && !review.operationName && (review.startedAt || 0) + LEASE_MS > now)
    return { ...inProgress(), retryAfter: (review.startedAt || now) + LEASE_MS };
  if (status.state === "fail" && !review) {
    await db.update(videoGeneration).set({ status: "failed", videoUrl: null, error: status.error || "视频生成失败。",
      rawResponse: safeRaw(record), updatedAt: new Date() }).where(and(eq(videoGeneration.id, record.id),
        sql`${videoGeneration.rawResponse}->'outputReview' IS NULL`));
    return { status: "fail", error: status.error };
  }
  if (status.state !== "success" || !status.videoUrl) return { status: "generating" };

  const requestId = randomUUID();
  const retryCount = (review?.retryCount ?? 0) + (review?.lastFailure ? 1 : 0);
  const checking: Review = { ...review, state: "checking", startedAt: review?.operationName ? review.startedAt : now,
    requestId, retryCount, retryAfter: now + LEASE_MS, provider: "google_video_intelligence" };
  const claimed = await db.update(videoGeneration).set({ status: "processing", videoUrl: null, error: null,
    rawResponse: safeRaw(record, checking), updatedAt: new Date() }).where(and(
      eq(videoGeneration.id, record.id),
      sql`COALESCE(${videoGeneration.rawResponse}->'outputReview', 'null'::jsonb) = ${JSON.stringify(review ?? null)}::jsonb`,
    )).returning({ id: videoGeneration.id });
  if (!claimed.length) return inProgress();

  const context = { requestId, taskId: record.id, retryCount, videoBytes: review?.videoBytes, submissionMode: review?.submissionMode };
  let result: OutputVerdict;
  if (review?.state === "checking" && !review.operationName) {
    // A dead submitter may have reached Google before it lost its lease.
    result = { state: "review", provider: "google_video_intelligence", code: "provider_error" };
  } else if (review?.operationName && (review.startedAt || 0) < now - 30 * 60_000) {
    result = { state: "review", provider: "google_video_intelligence", code: "provider_error" };
  } else if (review?.lastFailure && (!review.lastFailure.retryable || (review.retryCount ?? 0) >= 3)) {
    result = { state: "review", provider: "google_video_intelligence", code: "provider_error" };
  } else {
    try {
      result = review?.operationName
        ? await pollVideoOutputModeration(review.operationName, fetch, context)
        : await moderateVideoOutput(status.videoUrl, fetch, { ...context, stagedObject: review?.stagedObject });
    } catch {
      result = { state: "unavailable", provider: "google_video_intelligence", code: "transport",
        failure: { stage: review?.operationName ? "poll" : "submit", reason: "OUTCOME_UNKNOWN", retryable: !!review?.operationName } };
    }
  }
  const policy = result.state === "unavailable" ? moderationRetry(result.failure, retryCount, Date.now())
    : { retryAllowed: false, retryAfter: undefined };
  const state = result.state === "unavailable" && !policy.retryAllowed ? "review" : result.state;
  const next: Review = {
    ...checking, state, checkedAt: Date.now(),
    operationName: result.operationName ?? review?.operationName,
    stagedObject: result.stagedObject ?? review?.stagedObject,
    videoBytes: result.videoBytes ?? review?.videoBytes, submissionMode: result.submissionMode ?? review?.submissionMode,
    code: result.code, lastFailure: result.failure,
    retryAfter: state === "checking" ? Date.now() + 60_000 : policy.retryAfter,
  };
  context.videoBytes = next.videoBytes;
  context.submissionMode = next.submissionMode;
  const pending = state === "checking" || state === "unavailable";
  const allowed = state === "approved";
  const completed = await db.update(videoGeneration).set({
    status: allowed ? "completed" : pending ? "processing" : "review",
    videoUrl: allowed ? status.videoUrl : null,
    error: pending || allowed ? null : held(state as "review" | "blocked").error,
    rawResponse: safeRaw(record, next), updatedAt: new Date(),
  }).where(and(eq(videoGeneration.id, record.id),
    sql`${videoGeneration.rawResponse}->'outputReview'->>'requestId' = ${requestId}`,
    sql`${videoGeneration.rawResponse}->'outputReview'->>'state' = 'checking'`,
  )).returning({ id: videoGeneration.id });
  if (!completed.length) return inProgress();
  if (result.state === "unavailable" || state === "review") console.warn("[output-moderation] retry_decision", {
    ...context, ...result.failure, state, code: result.code,
    retryAllowed: policy.retryAllowed, nextRetryAt: next.retryAfter ? new Date(next.retryAfter).toISOString() : null,
  });
  if (!pending && next.stagedObject) await removeStagedModerationVideo(next.stagedObject, fetch, context);
  if (state !== "checking") await appendModerationRecord({
    eventKey: `output:${record.id}:${requestId}:${state}`,
    userId: record.userId, taskId: record.taskId, stage: "output", provider: "google_video_intelligence",
    verdict: state, reasonCode: result.code ?? "google_operation", providerRequestId: next.operationName?.split("/").pop(),
  });
  if (allowed) {
    if (record.projectId) await db.update(workflowJobs).set({
      status: "completed", resultUrl: status.videoUrl,
      output: { providerTaskId: record.taskId, videoUrl: status.videoUrl, outputReview: next },
      completedAt: new Date(), updatedAt: new Date(),
    }).where(and(eq(workflowJobs.externalTaskId, record.taskId), eq(workflowJobs.projectId, record.projectId)));
    if (record.sceneId && record.projectVersionId) await db.update(sceneVersions).set({
      generatedVideoUrl: status.videoUrl, updatedAt: new Date(),
    }).where(and(eq(sceneVersions.originalSceneId, record.sceneId), eq(sceneVersions.projectVersionId, record.projectVersionId)));
    return { status: "success", videoUrl: status.videoUrl };
  }
  if (!pending) return held(state as "review" | "blocked");
  return { ...inProgress(), retryAfter: next.retryAfter };
}
