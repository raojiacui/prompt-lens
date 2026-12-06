import { and, eq, sql } from "drizzle-orm";
import { db, commercialTasks, workflowJobs } from "@/lib/db";
import { getPlatformKieApiKey } from "@/lib/billing/platform-access";
import { generationKeyFingerprint } from "@/lib/billing/generation-key";
import { commercialConsumptionEnabled } from "@/lib/billing/commercial-analysis";
import { confirmCommercialTask } from "@/lib/billing/commercial-task-runner";
import { reconcileCommercialGeneration } from "@/lib/billing/commercial-generation";
import { estimateGeneration } from "@/lib/billing/pricing-v6";
import { assertPromptAllowed } from "@/lib/safety/waffo-prompt-scan";
import { buildMarketGenerationPayload } from "@/lib/ai/generation-payload";
import { lockedScriptVersion } from "./full-video-script-store";
import { SCRIPT_VIDEO_MODEL } from "./script-video-compiler";
import type { ScriptVideoSnapshot } from "./script-video-preview";

function assertOwned(task: typeof commercialTasks.$inferSelect, userId: string, projectId: string) {
  const input = task.input as { purpose?: string; projectId?: string };
  if (task.userId !== userId || task.kind !== "generation" || input.purpose !== "full_script_video" || input.projectId !== projectId) throw new Error("SCRIPT_VIDEO_JOB_NOT_FOUND");
}
export async function readPlatformScriptVideo(userId: string, projectId: string, id: string) {
  let task = await db.query.commercialTasks.findFirst({ where: eq(commercialTasks.id, id) });
  if (!task) return null;
  assertOwned(task, userId, projectId);
  if (["running", "review"].includes(task.state) && task.providerTaskId) {
    await reconcileCommercialGeneration(id);
    task = (await db.query.commercialTasks.findFirst({ where: eq(commercialTasks.id, id) }))!;
  }
  const result = task.result as { videoUrl?: string; failureCode?: string; chargedCredits?: number };
  return { generationId: task.id, commercialTaskId: task.id, providerTaskId: task.providerTaskId,
    status: task.state === "completed" ? "completed" : task.state === "failed" ? "failed" : "processing",
    stage: task.state === "review" ? "review" : task.state,
    videoUrl: task.state === "completed" ? result.videoUrl : undefined, failureCode: result.failureCode,
    credits: task.credits, chargedCredits: result.chargedCredits };
}
export async function submitPlatformScriptVideo(userId: string, projectId: string, snapshot: ScriptVideoSnapshot) {
  if (!commercialConsumptionEnabled()) throw new Error("COMMERCIAL_NOT_ENABLED");
  const existing = await db.query.commercialTasks.findFirst({ where: eq(commercialTasks.id, snapshot.generationId) });
  if (existing) {
    assertOwned(existing, userId, projectId);
    // A quote may exist after an interrupted/insufficient-balance confirmation.
    if (existing.state === "quoted") await confirmCommercialTask(userId, existing.id);
    return (await readPlatformScriptVideo(userId, projectId, existing.id))!;
  }
  if (snapshot.expiresAt <= Date.now()) throw new Error("SCRIPT_VIDEO_PREVIEW_EXPIRED");
  const price = estimateGeneration({ modelId: SCRIPT_VIDEO_MODEL, resolution: snapshot.settings.resolution, durationSeconds: snapshot.settings.duration, audio: snapshot.settings.generateAudio });
  if (snapshot.billing?.credits !== price.credits || snapshot.billing.pricingVersion !== price.version) throw new Error("SCRIPT_VIDEO_PREVIEW_EXPIRED");
  const key = getPlatformKieApiKey();
  if (!key) throw new Error("KIE_KEY_REQUIRED");
  await assertPromptAllowed(snapshot.prompt, { userId });
  await db.transaction(async tx => {
    await lockedScriptVersion(tx, userId, projectId, snapshot.versionId);
    const duplicate = await tx.query.commercialTasks.findFirst({ where: eq(commercialTasks.id, snapshot.generationId) });
    if (duplicate) { assertOwned(duplicate, userId, projectId); return; }
    const active = await tx.select({ id: commercialTasks.id }).from(commercialTasks).where(and(eq(commercialTasks.userId, userId),
      sql`${commercialTasks.input}->>'projectId' = ${projectId}`, sql`${commercialTasks.input}->>'purpose' = 'full_script_video'`,
      sql`${commercialTasks.state} IN ('queued','running','review')`));
    const byok = await tx.select({ id: workflowJobs.id }).from(workflowJobs).where(and(eq(workflowJobs.projectId, projectId), eq(workflowJobs.status, "processing"), sql`${workflowJobs.input}->>'kind' = 'full_script_video'`));
    if (active.length + byok.length >= 2) throw new Error("SCRIPT_VIDEO_CONCURRENCY_LIMIT");
    await tx.insert(commercialTasks).values({ id: snapshot.generationId, userId, kind: "generation", credits: price.credits,
      expiresAt: new Date(snapshot.expiresAt), input: { purpose: "full_script_video", scriptSnapshot: snapshot, projectId, projectVersionId: snapshot.versionId,
        costEstimate: { microUsd: price.microUsd, fixedCnyPerUsd: 7, perOutputOverheadMicroCny: 150000 },
        pricingVersion: price.version, keyFingerprint: generationKeyFingerprint(key), durationSeconds: snapshot.settings.duration, resolution: snapshot.settings.resolution,
        payload: buildMarketGenerationPayload({ modelId: SCRIPT_VIDEO_MODEL, prompt: snapshot.prompt, ...snapshot.settings }) } });
  });
  await confirmCommercialTask(userId, snapshot.generationId);
  return (await readPlatformScriptVideo(userId, projectId, snapshot.generationId))!;
}
