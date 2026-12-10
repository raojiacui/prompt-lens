import { randomUUID } from "node:crypto";

export type ModerationStage = "token" | "download" | "gcs_upload" | "submit" | "poll" | "gcs_cleanup";
export type ModerationContext = { requestId?: string; taskId?: string; retryCount?: number; videoBytes?: number; submissionMode?: "inline" | "gcs" };
export type ModerationFailure = { stage: ModerationStage; httpStatus?: number; googleStatus?: string; googleCode?: number; reason: string; retryable: boolean; providerRequestId?: string };
const statuses = new Set(["INVALID_ARGUMENT", "UNAUTHENTICATED", "PERMISSION_DENIED", "NOT_FOUND", "RESOURCE_EXHAUSTED", "FAILED_PRECONDITION", "DEADLINE_EXCEEDED", "UNAVAILABLE", "INTERNAL", "ABORTED", "UNKNOWN"]);
const reasons = new Set(["SERVICE_DISABLED", "BILLING_DISABLED", "BILLING_NOT_ACTIVE", "ACCESS_TOKEN_SCOPE_INSUFFICIENT", "IAM_PERMISSION_DENIED", "RATE_LIMIT_EXCEEDED", "QUOTA_EXCEEDED", "CONSUMER_INVALID", "USER_PROJECT_DENIED", "CREDENTIALS_MISSING", "API_KEY_INVALID"]);
export class ModerationError extends Error {
  constructor(readonly diagnostic: ModerationFailure) { super(diagnostic.reason); }
}

// Never forward free-form provider messages, metadata, URLs or response bodies.
// Map useful known causes to fixed labels; unfamiliar messages stay redacted.
export function googleFailure(stage: ModerationStage, raw: unknown, httpStatus?: number): ModerationFailure {
  const root = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const e = root.error && typeof root.error === "object" ? root.error as Record<string, unknown> : root;
  const googleStatus = typeof e.status === "string" && statuses.has(e.status) ? e.status : undefined;
  const googleCode = typeof e.code === "number" && Number.isInteger(e.code) ? e.code : undefined;
  const detail = Array.isArray(e.details) ? e.details.find(d => d && typeof d === "object" && reasons.has(d.reason)) : undefined;
  const message = typeof e.message === "string" ? e.message : typeof root.error_description === "string" ? root.error_description : "";
  const reason = detail?.reason ?? (
    /disabled|has not been used/i.test(message) ? "SERVICE_DISABLED" :
    /billing/i.test(message) ? "BILLING_NOT_ACTIVE" :
    /permission|access denied/i.test(message) ? "IAM_PERMISSION_DENIED" :
    /invalid.*jwt|invalid.*signature|invalid_grant/i.test(message + " " + root.error) ? "INVALID_CREDENTIALS" :
    /size|too large|exceed.*bytes/i.test(message) ? "PAYLOAD_LIMIT" :
    /video.*format|decode|encoding/i.test(message) ? "VIDEO_FORMAT_REJECTED" : "PROVIDER_MESSAGE_REDACTED");
  const retryable = httpStatus !== undefined ? [408, 429, 500, 502, 503, 504].includes(httpStatus)
    : [4, 8, 10, 13, 14].includes(googleCode ?? -1);
  return { stage, httpStatus, googleStatus, googleCode, reason, retryable };
}
export async function checkedResponse(response: Response, stage: ModerationStage): Promise<Response> {
  if (response.ok) return response;
  const failure = googleFailure(stage, await response.json().catch(() => null), response.status);
  const requestId = response.headers.get("x-goog-request-id") || response.headers.get("x-request-id");
  if (requestId && /^[a-zA-Z0-9_-]{1,128}$/.test(requestId)) failure.providerRequestId = requestId;
  throw new ModerationError(failure);
}
export async function moderationStage<T>(stage: ModerationStage, context: ModerationContext, action: () => Promise<T>): Promise<T> {
  const start = Date.now();
  try {
    const result = await action();
    console.info("[output-moderation] stage", { ...context, stage, outcome: "success", elapsedMs: Date.now() - start });
    return result;
  } catch (error) {
    const failure = error instanceof ModerationError ? error.diagnostic : {
      stage, reason: error instanceof Error && error.message === "too_large" ? "VIDEO_TOO_LARGE" : "TRANSPORT_OR_INVALID_RESPONSE",
      // A POST with an unknown outcome must never be submitted again automatically.
      retryable: stage !== "submit" && !(error instanceof Error && error.message === "too_large"),
    };
    console.warn("[output-moderation] stage", { ...context, ...failure, outcome: "failure", elapsedMs: Date.now() - start });
    throw new ModerationError(failure);
  }
}
export const moderationContext = (context: ModerationContext): ModerationContext => ({
  requestId: context.requestId || randomUUID(), taskId: context.taskId, retryCount: context.retryCount ?? 0,
  videoBytes: context.videoBytes, submissionMode: context.submissionMode,
});

export const MODERATION_RETRY_DELAYS = [60_000, 5 * 60_000, 15 * 60_000] as const;
export function moderationRetry(failure: Pick<ModerationFailure, "retryable"> | undefined, retryCount: number, now: number) {
  const retryAllowed = failure?.retryable === true && retryCount < MODERATION_RETRY_DELAYS.length;
  return { retryAllowed, retryAfter: retryAllowed ? now + MODERATION_RETRY_DELAYS[retryCount] : undefined };
}
