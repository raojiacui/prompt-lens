import { isUserProvider } from "@/lib/ai/providers";
import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth";
import { createVideoProvider } from "@/lib/ai/video-provider";
import { resolveGenerationStatusKey } from "@/lib/billing/generation-key";
import { db, videoGeneration } from "@/lib/db";
import { and, eq } from "drizzle-orm";
import { kieErrorResponse } from "@/lib/reference-video/kie-veo";
import { hiapiErrorResponse } from "@/lib/ai/hiapi-client";
import { reconcileVideoDelivery, publicVideoRecord } from "@/lib/safety/video-output-delivery";
import { requiresVideoOutputModeration } from "@/lib/safety/video-output-moderation";

export async function GET(request: NextRequest) {
  try {
    const session = await auth.api.getSession({ headers: request.headers });
    if (!session?.user) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const taskId = request.nextUrl.searchParams.get("taskId");
    if (!taskId) {
      return NextResponse.json({ error: "Missing taskId" }, { status: 400 });
    }

    const record = await db.query.videoGeneration.findFirst({
      where: and(
        eq(videoGeneration.userId, session.user.id),
        eq(videoGeneration.taskId, taskId)
      ),
    });

    if (!record) {
      return NextResponse.json({ error: "Record not found" }, { status: 404 });
    }
    if (record.status === "completed" && publicVideoRecord(record).videoUrl) return NextResponse.json({ status: "completed", videoUrl: record.videoUrl, record: publicVideoRecord(record) });
    if (requiresVideoOutputModeration() && record.status === "review") return NextResponse.json({ status: "review", stage: "reviewing_output", error: record.error, record: publicVideoRecord(record) });

    const provider = record.provider || "kie";
    if (!isUserProvider(provider)) {
      return NextResponse.json({ status: "failed", error: "Unsupported video provider" }, { status: 400 });
    }

    const apiKey = await resolveGenerationStatusKey(session.user.id, record.rawResponse, provider);
    if (!apiKey) {
      return NextResponse.json({ error: "视频生成状态查询需要先在设置里配置此任务原供应商的 API Key。", code: "KIE_BYOK_REQUIRED" }, { status: 402 });
    }

    const videoProvider = createVideoProvider(provider, apiKey);
    const status = await videoProvider.getStatus(taskId, record.model);
    if (requiresVideoOutputModeration()) {
      const delivery = await reconcileVideoDelivery(record, {
        state: status.status === "completed" ? "success" : status.status === "failed" ? "fail" : "generating",
        videoUrl: status.videoUrl, error: status.error, raw: status.raw,
      });
      const updated = await db.query.videoGeneration.findFirst({ where: and(eq(videoGeneration.userId, session.user.id), eq(videoGeneration.taskId, taskId)) });
      return NextResponse.json({ ...delivery, status: delivery.status === "success" ? "completed" : delivery.status === "fail" ? "failed" : delivery.status === "review" ? "review" : "processing", record: updated ? publicVideoRecord(updated) : undefined });
    }
    const progress = status.progress === undefined ? undefined : String(status.progress);

    const records = await db
      .update(videoGeneration)
      .set({
        status: status.status,
        progress,
        videoUrl: status.videoUrl,
        error: status.error,
        rawResponse: { ...(status.raw as Record<string, unknown>), billing: (record.rawResponse as Record<string, unknown> | null)?.billing },
        updatedAt: new Date(),
      })
      .where(and(
        eq(videoGeneration.userId, session.user.id),
        eq(videoGeneration.taskId, taskId)
      ))
      .returning();

    return NextResponse.json({
      ...status,
      record: records[0],
    });
  } catch (error: unknown) {
    console.error("[video-generate/status] Error:", error);
    const kieError = kieErrorResponse(error);
    if (kieError) return NextResponse.json({ ...kieError.body, status: "unknown" }, { status: kieError.status });
    const hiapiError = hiapiErrorResponse(error);
    if (hiapiError) return NextResponse.json({ ...hiapiError.body, status: "unknown" }, { status: hiapiError.status });
    const message = error instanceof Error ? error.message : "Video generation status query failed";
    const status = message.includes("KIE_API_KEY") ? 500 : 502;
    return NextResponse.json(
      { status: "unknown", error: message },
      { status }
    );
  }
}

