import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { getUserCredential } from "@/lib/byok/credentials";
import { checkRateLimit } from "@/lib/utils/rate-limit";
import { assertPromptAllowed, promptModerationHttpFailure } from "@/lib/safety/waffo-prompt-scan";
import { isModerationProject } from "@/lib/safety/moderation-project";
import { createHiapiImage, getHiapiImageStatus } from "@/lib/ai/adapters/hiapi-image";
import { createHiapiImageTaskSigner, verifyHiapiImageTaskReceipt } from "@/lib/ai/hiapi-image-receipt";
import { hiapiErrorResponse } from "@/lib/ai/hiapi-client";

export const runtime = "nodejs";

const IMAGE_GENERATE_LIMIT = { limit: 6, windowMs: 60_000 };
const optionalString = (value: unknown) => typeof value === "string" && value.trim() ? value.trim() : undefined;

/**
 * Text-to-image and image-to-image with the user's own HiAPI Key (BYOK only).
 * A signed receipt binds each task to our user and the original Key; HiAPI itself
 * isolates provider accounts, not this site's users. Results are copied to our storage.
 */
async function hiapiCredential(request: NextRequest) {
  const session = await auth.api.getSession({ headers: request.headers });
  if (!session?.user) return { response: NextResponse.json({ error: "Unauthorized" }, { status: 401 }) } as const;
  const credential = await getUserCredential(session.user.id, "hiapi");
  if (!credential) return { response: NextResponse.json({ error: "图片生成需要先在设置里配置你自己的 HiAPI API Key。", code: "HIAPI_BYOK_REQUIRED" }, { status: 402 }) } as const;
  return { userId: session.user.id, apiKey: credential.apiKey } as const;
}

function errorResponse(error: unknown, fallback: string) {
  if (error instanceof Error && error.message === "HIAPI_IMAGE_RECEIPT_UNAVAILABLE") return NextResponse.json({ error: "图片生成暂时不可用。", code: "IMAGE_GENERATION_UNAVAILABLE" }, { status: 503 });
  const hiapiError = hiapiErrorResponse(error);
  if (hiapiError) return NextResponse.json(hiapiError.body, { status: hiapiError.status });
  return NextResponse.json({ error: fallback }, { status: 502 });
}

export async function POST(request: NextRequest) {
  try {
    // Generated images have no output review yet; deployments that require one stay closed.
    if (isModerationProject()) return NextResponse.json({ error: "当前站点尚未开放图片生成。", code: "IMAGE_OUTPUT_MODERATION_UNAVAILABLE" }, { status: 403 });
    const access = await hiapiCredential(request);
    if (access.response) return access.response;
    const { allowed, resetIn } = await checkRateLimit(`image-generate:${access.userId}`, IMAGE_GENERATE_LIMIT.limit, IMAGE_GENERATE_LIMIT.windowMs);
    if (!allowed) return NextResponse.json({ error: "请求过于频繁，请稍后再试", retryAfter: Math.ceil(resetIn / 1000) }, { status: 429 });

    const body = await request.json().catch(() => null) as Record<string, unknown> | null;
    const prompt = optionalString(body?.prompt);
    if (!prompt) return NextResponse.json({ error: "Missing prompt" }, { status: 400 });
    const imageUrls = Array.isArray(body?.imageUrls) ? body.imageUrls.filter((url): url is string => typeof url === "string" && /^https?:\/\//i.test(url)) : [];
    const model = optionalString(body?.model);

    const signTask = createHiapiImageTaskSigner(access.userId, access.apiKey);
    await assertPromptAllowed(prompt, { userId: access.userId });
    const result = await createHiapiImage({
      prompt, model, imageUrls,
      aspectRatio: optionalString(body?.aspectRatio), resolution: optionalString(body?.resolution),
    }, access.apiKey, { userId: access.userId, projectId: optionalString(body?.projectId) });
    return NextResponse.json({ success: true, provider: "hiapi", taskId: result.taskId, receipt: signTask(result.taskId), status: "generating" });
  } catch (error) {
    const moderation = promptModerationHttpFailure(error);
    if (moderation) return NextResponse.json(moderation.body, { status: moderation.status });
    console.error("[image-generate] Error:", error instanceof Error ? error.name : "unknown");
    return errorResponse(error, "图片生成任务创建失败，请稍后重试。");
  }
}

export async function GET(request: NextRequest) {
  try {
    if (isModerationProject()) return NextResponse.json({ error: "当前站点尚未开放图片生成。", code: "IMAGE_OUTPUT_MODERATION_UNAVAILABLE" }, { status: 403 });
    const taskId = request.nextUrl.searchParams.get("taskId") || "";
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(taskId)) return NextResponse.json({ error: "Missing taskId" }, { status: 400 });
    const access = await hiapiCredential(request);
    if (access.response) return access.response;
    const receipt = request.nextUrl.searchParams.get("receipt") || "";
    if (!verifyHiapiImageTaskReceipt(receipt, access.userId, access.apiKey, taskId)) return NextResponse.json({ error: "无权查询此图片任务。", code: "HIAPI_INVALID_TASK_RECEIPT" }, { status: 403 });
    const { allowed } = await checkRateLimit(`image-generate-status:${access.userId}`, 60, 60_000);
    if (!allowed) return NextResponse.json({ error: "查询过于频繁，请稍后再试。" }, { status: 429 });
    const status = await getHiapiImageStatus(taskId, access.apiKey);
    return NextResponse.json({ provider: "hiapi", taskId, status: status.state, imageUrls: status.imageUrls, error: status.error },
      { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    console.error("[image-generate/status] Error:", error instanceof Error ? error.name : "unknown");
    return errorResponse(error, "图片任务状态查询失败，请稍后重试。");
  }
}
