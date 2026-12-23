import { createHash } from "node:crypto";
import { KieEmptyResultError, KieRequestError } from "./kie-client";

export function hiapiBaseUrl() {
  return (process.env.HIAPI_API_BASE_URL || "https://api.hiapi.sh/v1").replace(/\/$/, "");
}

/**
 * Analysis model IDs in the shared registry are KIE-style IDs. Map them to the
 * HiAPI chat model. The Gemini alias is retained for previously saved analysis
 * tasks. New HiAPI analysis rejects this selection before creating a task.
 */
const HIAPI_CHAT_MODELS: Record<string, string> = {
  "deepseek-v4-1-flash": "deepseek-v4.1-flash",
  "gemini-3-6-flash": "gemini-3.8-flash",
};
export function hiapiChatModel(modelId: string) {
  const normalized = modelId.replace(/^analysis-/, "").replace(/-openai$/, "");
  return HIAPI_CHAT_MODELS[normalized] ?? normalized;
}

export type HiapiErrorKind =
  | "invalid_key" | "insufficient_balance" | "rate_limited" | "timeout"
  | "model_unavailable" | "invalid_request" | "content_rejected" | "task_not_found" | "upstream_error";

const friendlyMessages: Record<HiapiErrorKind, string> = {
  invalid_key: "HiAPI API Key 无效或无权访问，请在设置里检查或重新保存 HiAPI Key。",
  insufficient_balance: "HiAPI 账户余额不足，请到 HiAPI 控制台充值或更换有余额的 Key 后再试。",
  rate_limited: "HiAPI 请求过于频繁，请稍后再试。",
  timeout: "HiAPI 请求超时，请先核对任务状态再重试，避免重复提交。",
  model_unavailable: "当前 HiAPI Key 无法调用所选模型，请选择其他模型或检查 Key 的模型权限。",
  invalid_request: "HiAPI 不接受本次参数，请调整时长、画质、比例或参考素材后重试。",
  content_rejected: "HiAPI 判定本次内容不符合内容安全要求，请修改提示词或素材后重试。",
  task_not_found: "HiAPI 未找到该任务，请确认任务是用当前 Key 提交的。",
  upstream_error: "HiAPI 服务暂时异常，请稍后重试或在 HiAPI 控制台核对任务。",
};
const httpStatusForKind: Record<HiapiErrorKind, number> = {
  invalid_key: 401, insufficient_balance: 402, rate_limited: 429, timeout: 504,
  model_unavailable: 400, invalid_request: 400, content_rejected: 400, task_not_found: 404, upstream_error: 502,
};

export class HiapiRequestError extends KieRequestError {
  constructor(readonly kind: HiapiErrorKind, status?: number, outcome?: "unknown" | "confirmed_failure" | "not_sent", cause?: unknown, message = friendlyMessages[kind]) {
    super(message, status, outcome, cause);
    this.name = "HiapiRequestError";
  }
}

/** Upstream codes are stable identifiers (see HiAPI public error contract). Messages are never echoed. */
export function classifyHiapiError(status: number, code: unknown): HiapiErrorKind {
  const value = typeof code === "string" ? code.toLowerCase() : "";
  if (status === 401 || status === 403 || /^(api_key_invalid|api_key_required|permission_denied|invalid_api_key)$/.test(value)) return "invalid_key";
  if (status === 402 || value === "insufficient_quota") return "insufficient_balance";
  if (status === 429 || value === "rate_limited" || value === "rate_limit_exceeded") return "rate_limited";
  if (value === "task_not_found") return "task_not_found";
  if (/^(model_unavailable|model_not_found|api_key_model_not_allowed|model_pricing_unavailable)$/.test(value)) return "model_unavailable";
  if (value === "content_policy_violation") return "content_rejected";
  if (value === "task_timeout") return "timeout";
  if (status === 404) return "task_not_found";
  if (status >= 400 && status < 500) return "invalid_request";
  return "upstream_error";
}

/** Route helper: user-safe body plus a stable HIAPI_* code for frontend handling. */
export function hiapiErrorResponse(error: unknown) {
  if (!(error instanceof HiapiRequestError)) return null;
  return { status: httpStatusForKind[error.kind], body: { error: error.message, code: `HIAPI_${error.kind.toUpperCase()}`, outcome: error.outcome } };
}

export async function hiapiJson(path: string, apiKey: string, body?: unknown, timeoutMs = 30_000) {
  let response: Response;
  try {
    response = await fetch(`${hiapiBaseUrl()}${path}`, {
      method: body === undefined ? "GET" : "POST", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(timeoutMs),
      headers: { Authorization: `Bearer ${apiKey}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    // A POST may have reached HiAPI before the connection failed; never assume it was not sent.
    throw new HiapiRequestError(timedOut ? "timeout" : "upstream_error", undefined, body === undefined ? "not_sent" : "unknown", error);
  }
  const payload = await response.json().catch(() => null);
  // Task API envelope: { code, data, error_code, message }. OpenAI API: { error: { code, message } }.
  const envelopeFailed = typeof payload?.code === "number" && payload.code !== 200;
  if (!response.ok || envelopeFailed || (payload?.error && !payload?.data)) {
    const status = response.ok && envelopeFailed ? payload.code : response.status;
    const kind = classifyHiapiError(status, payload?.error_code ?? payload?.error?.code);
    throw new HiapiRequestError(kind, status, status >= 500 ? "unknown" : "confirmed_failure");
  }
  if (!payload) throw new HiapiRequestError("upstream_error", response.status, "unknown");
  return payload;
}

type HiapiModel = { id: string; supported_endpoint_types?: string[] };
const catalogCache = new Map<string, { expiresAt: number; models: HiapiModel[] }>();
/** GET /models is free and authenticated, so it doubles as the Key validity check. */
export async function listHiapiModels(apiKey: string, options: { refresh?: boolean } = {}): Promise<HiapiModel[]> {
  const cacheKey = createHash("sha256").update(hiapiBaseUrl() + apiKey).digest("hex");
  const cached = catalogCache.get(cacheKey);
  if (!options.refresh && cached && cached.expiresAt > Date.now()) return cached.models;
  const body = await hiapiJson("/models", apiKey, undefined, 15_000);
  if (!Array.isArray(body.data)) throw new HiapiRequestError("upstream_error", 200, "not_sent");
  const models = body.data.filter((model: HiapiModel) => typeof model?.id === "string");
  if (catalogCache.size >= 100) catalogCache.clear();
  catalogCache.set(cacheKey, { models, expiresAt: Date.now() + 60_000 });
  return models;
}

export async function requestHiapiChat(input: {
  apiKey: string; modelId: string; messages: Array<{ role: string; content: unknown }>; timeoutMs?: number;
}) {
  const payload = await hiapiJson("/chat/completions", input.apiKey, { model: hiapiChatModel(input.modelId), messages: input.messages, stream: false }, input.timeoutMs ?? 180_000);
  const content = payload.choices?.[0]?.message?.content;
  const text = typeof content === "string" ? content : Array.isArray(content) ? content.map(part => typeof part?.text === "string" ? part.text : "").join("") : "";
  if (!text.trim()) throw new KieEmptyResultError(200);
  return text;
}

// ============ Async tasks (images and videos) ============

export type HiapiTaskState = "queued" | "processing" | "success" | "fail";
export type HiapiTaskOutput = { type: string; url: string; expireAt?: unknown };
export type HiapiTask = { taskId: string; state: HiapiTaskState; outputs: HiapiTaskOutput[]; errorCode?: string; raw: Record<string, unknown> };

export async function submitHiapiTask(apiKey: string, model: string, input: Record<string, unknown>) {
  const raw = await hiapiJson("/tasks", apiKey, { model, input });
  const taskId = raw.data?.taskId;
  // Never resubmit automatically: a missing ID does not prove the task was not created.
  if (typeof taskId !== "string" || !taskId) throw new HiapiRequestError("upstream_error", 200, "unknown");
  return { taskId, raw: raw as Record<string, unknown> };
}

/** Stop waiting on tasks that never reach a terminal state, including unknown future statuses. */
export const HIAPI_TASK_DEADLINE_MS = 2 * 60 * 60 * 1000;
export const HIAPI_CLIENT_TIMEOUT = "CLIENT_TIMEOUT";

export function hiapiTaskState(status: unknown): HiapiTaskState {
  if (status === "success") return "success";
  if (status === "fail") return "fail";
  if (status === "queued") return "queued";
  return "processing"; // handling, archiving, or a future intermediate state
}

export async function getHiapiTask(apiKey: string, taskId: string): Promise<HiapiTask> {
  const raw = await hiapiJson(`/tasks/${encodeURIComponent(taskId)}`, apiKey, undefined, 20_000);
  const data = raw.data && typeof raw.data === "object" && !Array.isArray(raw.data) ? raw.data as Record<string, unknown> : {};
  if (typeof data.taskId === "string" && data.taskId !== taskId) throw new HiapiRequestError("upstream_error", 200, "unknown");
  const outputs = Array.isArray(data.output)
    ? data.output.filter((item): item is HiapiTaskOutput => typeof item?.url === "string" && typeof item?.type === "string")
    : [];
  const error = data.error && typeof data.error === "object" ? data.error as { code?: unknown } : undefined;
  let state = hiapiTaskState(data.status);
  let errorCode = typeof error?.code === "string" ? error.code : undefined;
  // data.created is Unix seconds. A missing timestamp falls back to HiAPI's own TASK_TIMEOUT.
  const createdMs = typeof data.created === "number" ? data.created * 1000 : NaN;
  if ((state === "queued" || state === "processing") && Date.now() - createdMs > HIAPI_TASK_DEADLINE_MS) {
    state = "fail"; errorCode = HIAPI_CLIENT_TIMEOUT;
  }
  return { taskId, state, outputs, errorCode, raw };
}

/** Bounded, user-safe failure text. Upstream failure messages are not forwarded. */
export function hiapiTaskFailureMessage(errorCode: string | undefined, media: "image" | "video") {
  const label = media === "image" ? "图片" : "视频";
  if (errorCode === "CONTENT_POLICY_VIOLATION") return `HiAPI 判定${label}内容不符合内容安全要求，已终止此任务。请修改提示词或素材后重试。`;
  if (errorCode === "TASK_TIMEOUT") return `HiAPI ${label}生成超时，请稍后重试。`;
  if (errorCode === HIAPI_CLIENT_TIMEOUT) return `HiAPI ${label}任务超过 2 小时仍未完成，已停止等待。若之后在 HiAPI 控制台看到结果，可在那里查看。`;
  return `HiAPI ${label}生成失败，可在 HiAPI 控制台查看任务详情。`;
}
