export type ScriptRewriteStage = "generating" | "validating" | "reviewing";
export type ScriptRewriteReason = "SCRIPT_REWRITE_TIMEOUT" | "SCRIPT_REWRITE_PROVIDER_FAILED" | "SCRIPT_REWRITE_INVALID_JSON"
  | "SCRIPT_REWRITE_INVALID_RESULT" | "SCRIPT_REWRITE_BOUNDARIES" | "SCRIPT_REWRITE_FORMAT"
  | "SCRIPT_REWRITE_STORY_MISSING" | "SCRIPT_REWRITE_UNCHANGED" | "SCRIPT_REWRITE_REVIEW_FAILED";

export class ScriptRewriteFailure extends Error {
  requestId?: string;
  constructor(readonly reasonCode: ScriptRewriteReason, readonly stage: ScriptRewriteStage, cause?: unknown) {
    super("SCRIPT_REWRITE_FAILED", cause === undefined ? undefined : { cause });
    this.name = "ScriptRewriteFailure";
  }
}

// Deliberately omit messages, response bodies, Zod issues and stacks: any of
// them can contain script text, credentials or upstream request details.
export function scriptRewriteDiagnostic(error: ScriptRewriteFailure) {
  const cause = error.cause as { status?: unknown; providerCode?: unknown } | undefined;
  return { reasonCode: error.reasonCode, stage: error.stage,
    ...(typeof cause?.status === "number" && Number.isFinite(cause.status) ? { httpStatus: cause.status } : {}),
    ...(typeof cause?.providerCode === "number" && Number.isFinite(cause.providerCode) ? { providerCode: cause.providerCode } : {}) };
}
