import { logServerFailure } from "@/lib/server-logging";
import { isUserProvider } from "@/lib/ai/providers";
import { getUserCredential } from "@/lib/byok/credentials";
import type { UserProvider } from "@/lib/ai/providers";
import { randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { commercialTasks, creditLedger, db, operationLogs, projects, projectVersions, referenceVideos, sceneVersions, trialAnalysisReservations, trialAnalysisUsage, userCredits, videoScenes } from "@/lib/db";
import { assertCanStartVideoAnalysis, getWorkflowAnalysisEntitlement, FREE_TRIAL_ANALYSIS_MODEL, getVideoAnalysisChargeUnits, type VideoAnalysisBillingMode } from "@/lib/billing/video-analysis";
import { getPlatformKieApiKey, resolveApiKeyForFeature } from "@/lib/billing/platform-access";
import { assertOwnedUploadedVideo, commercialMediaRequest, type MediaPreview } from "@/lib/billing/commercial-media";
import { generationKeyFingerprint } from "@/lib/billing/generation-key";
import { InsufficientCreditsError } from "@/lib/billing/credits";
import { reserveTrialAnalysis, releaseTrialAnalysis } from "@/lib/usage/trial-quota";
import { resolveModelSelection } from "@/lib/ai/model-registry";
import type { FfmpegBreakdownResult } from "@/lib/ffmpeg-worker/client";
import { analyzeImageBlueprint, analyzeSceneBlueprint, buildFallbackSceneBlueprint, type SceneBlueprintDraft } from "./scene-analysis";
import { assertHiapiAnalysisModel } from "@/lib/ai/hiapi-analysis-models";
import { parseWorkflowModelSelection } from "./model-selection";
import { buildSceneAudioContexts, transcribeMedia, type TranscriptionResult } from "./transcription";
import { recognizeBackgroundMusic, type BackgroundMusicRecognition } from "./music-recognition";
import { requiresAnalysisQuote } from "./analysis-routing";
import { attachBackgroundMusicToBlueprint, deriveProjectTitle } from "./service";
import { AnalysisExecutionLost, executionCondition, lockAnalysisExecution } from "@/lib/billing/analysis-execution";
import { dispatchQueuedAnalysis } from "./analysis-dispatch";
import { safeDiagnosticText, taskErrorDetails } from "@/lib/billing/task-diagnostics";
import { analysisSaveTimeouts, retryableAnalysisSaveError, ANALYSIS_RESULT_RECOVERY_MS } from "@/lib/billing/analysis-save-policy";
import { hasUsablePrompt } from "./scene-analysis-result";
import { imageAnalysisPrice } from "@/lib/billing/image-analysis-pricing";
import { settleCommercialTaskInTransaction } from "@/lib/billing/commercial-wallet";
import { copyR2Object, getR2ObjectSize } from "@/lib/cloudflare/r2";
import { mediaCleanupJobs } from "@/lib/db";

type Task = typeof commercialTasks.$inferSelect;
type Input = {
  projectId: string; mediaUrl: string; mediaName?: string; mediaType: "image" | "video";
  mode: VideoAnalysisBillingMode; modelId: string; provider?: UserProvider; keySource: "user" | "platform"; keyFingerprint: string;
  outputLanguage: "zh" | "en"; longVideoAllowed: boolean; trialReservationId: string | null;
  commercialImage?: ReturnType<typeof imageAnalysisPrice>;
  originalImageUrl?: string;
};
type Progress = {
  phase: "prepare" | "assets" | "transcription" | "music" | "scenes" | "settle";
  preview?: MediaPreview; assets?: FfmpegBreakdownResult; versionId?: string; sceneIds?: string[];
  cursor: number; successful: number; failed: number; heldCredits: number; chargedCredits?: number;
  transcription?: TranscriptionResult | null; transcriptionError?: string; music?: BackgroundMusicRecognition;
  error?: string; projectId?: string; partial?: boolean; executionId?: string;
  pendingScene?: { cursor: number; blueprint: SceneBlueprintDraft; returnedAt: string };
};
const LEASE_MS = 6 * 60_000;

async function taskKey(input: Input, userId: string) {
  const key = input.keySource === "platform" ? getPlatformKieApiKey() : (await getUserCredential(userId, input.provider || "kie"))?.apiKey;
  if (!key || generationKeyFingerprint(key) !== input.keyFingerprint) throw new Error("KIE Key 已变更，请重新提交分析。");
  return key;
}

export async function quoteImageAnalysis(userId: string, source: { projectId: string; mediaUrl: string; mediaName?: string; modelId: string; outputLanguage?: string }) {
  if (process.env.COMMERCIAL_CONSUMPTION_ENABLED !== "true") throw new Error("COMMERCIAL_NOT_ENABLED");
  const commercialImage = imageAnalysisPrice(source.modelId);
  const model = resolveModelSelection("analysis", { mode: "manual", modelId: source.modelId }).model;
  const key = getPlatformKieApiKey();
  if (!key) throw new Error("KIE_KEY_REQUIRED");
  const sourceKey = await assertOwnedUploadedVideo(userId, source.mediaUrl, "image");
  const outputLanguage = source.outputLanguage === "en" ? "en" : "zh";
  const ownedProject = await db.query.projects.findFirst({ where: and(eq(projects.id, source.projectId), eq(projects.userId, userId)) });
  if (!ownedProject) throw new Error("PROJECT_NOT_READY");
  const recentQuotes = await db.select({ id: commercialTasks.id }).from(commercialTasks).where(and(eq(commercialTasks.userId, userId), eq(commercialTasks.kind, "workflow_analysis"), sql`${commercialTasks.createdAt} > now() - interval '1 hour'`)).limit(30);
  if (recentQuotes.length >= 30) throw new Error("IMAGE_QUOTE_RATE_LIMIT");
  const id = randomUUID();
  const storageKey = `analysis-image-input/${userId}/${id}`;
  // Outside the quote transaction so rollback cannot orphan a copied object.
  await db.insert(mediaCleanupJobs).values({ storageKey, nextAttemptAt: new Date(Date.now() + 7 * 86400000) });
  return db.transaction(async tx => {
    // Serialize quote creation against project confirmation and duplicate requests.
    const [project] = await tx.select().from(projects).where(and(eq(projects.id, source.projectId), eq(projects.userId, userId))).for("update");
    if (!project || (project.metadata as Record<string, unknown>)?.retentionExpiredAt) throw new Error("PROJECT_NOT_READY");
    const [existing] = await tx.select().from(commercialTasks).where(and(eq(commercialTasks.userId, userId), eq(commercialTasks.kind, "workflow_analysis"), sql`${commercialTasks.input}->>'projectId' = ${source.projectId}`));
    if (existing) {
      const saved = existing.input as Input;
      if (!saved.commercialImage || saved.originalImageUrl !== source.mediaUrl || saved.commercialImage.modelId !== source.modelId || saved.outputLanguage !== outputLanguage) throw new Error("IMAGE_QUOTE_CONFLICT");
      if (existing.state === "quoted" && existing.expiresAt.getTime() <= Date.now()) throw new Error("QUOTE_EXPIRED");
      return { id: existing.id, credits: existing.credits, modelId: source.modelId, expiresAt: existing.expiresAt };
    }
    if (project.status !== "draft") throw new Error("PROJECT_NOT_READY");
    const recent = await tx.select({ id: commercialTasks.id }).from(commercialTasks).where(and(eq(commercialTasks.userId, userId), eq(commercialTasks.kind, "workflow_analysis"), sql`${commercialTasks.createdAt} > now() - interval '1 hour'`)).limit(30);
    if (recent.length >= 30) throw new Error("IMAGE_QUOTE_RATE_LIMIT");
    const bytes = await getR2ObjectSize(sourceKey);
    if (!bytes || bytes > 8 * 1024 * 1024) throw new Error("ANALYSIS_IMAGE_TOO_LARGE");
    const mediaUrl = await copyR2Object(sourceKey, storageKey);
    const input: Input = { projectId: source.projectId, mediaUrl, originalImageUrl: source.mediaUrl, mediaType: "image", mediaName: source.mediaName?.slice(0, 200), mode: "platform_credits", modelId: model.providerModelId, provider: "kie", keySource: "platform", keyFingerprint: generationKeyFingerprint(key), outputLanguage, longVideoAllowed: false, trialReservationId: null, commercialImage };
    const result: Progress = { phase: "prepare", cursor: 0, successful: 0, failed: 0, heldCredits: 0, projectId: source.projectId };
    const [task] = await tx.insert(commercialTasks).values({ id, userId, kind: "workflow_analysis", state: "quoted", credits: commercialImage.credits, input, result, expiresAt: new Date(Date.now() + 600000) }).returning();
    return { id: task.id, credits: task.credits, modelId: source.modelId, expiresAt: task.expiresAt };
  });
}

export async function enqueueAnalysis(userId: string, projectId: string, body: Record<string, unknown>) {
  // One initial analysis per project makes retries of a lost submission idempotent.
  const existing = await db.query.commercialTasks.findFirst({ where: and(eq(commercialTasks.userId, userId), eq(commercialTasks.kind, "workflow_analysis"), sql`${commercialTasks.input}->>'projectId' = ${projectId}`) });
  if (existing) return existing;
  const mediaType = body.mediaType === "image" ? "image" : "video";
  const mediaUrl = typeof body.mediaUrl === "string" ? body.mediaUrl : "";
  await assertOwnedUploadedVideo(userId, mediaUrl, mediaType);
  if (body.automaticSplit === true) throw new Error("CONFIRMED_QUOTE_REQUIRED");
  const entitlement = process.env.COMMERCIAL_CONSUMPTION_ENABLED === "true"
    ? await getWorkflowAnalysisEntitlement(userId)
    : await assertCanStartVideoAnalysis(userId, { longVideo: false });
  if (body.payer !== undefined && body.payer !== "platform" && body.payer !== "byok") throw new Error("INVALID_ANALYSIS_PAYER");
  if (mediaType === "image" && body.payer !== "byok" && entitlement.mode !== "byok") throw new Error("CONFIRMED_QUOTE_REQUIRED");
  // Explicit platform payment must never silently select a preferred BYOK key.
  // Non-admin platform consumption belongs to the confirmed commercial quote path.
  if (body.payer === "platform") throw new Error("CONFIRMED_QUOTE_REQUIRED");
  if (requiresAnalysisQuote({ commercialEnabled: process.env.COMMERCIAL_CONSUMPTION_ENABLED === "true", mediaType, mode: entitlement.mode, trialRemaining: entitlement.trial.remaining })) throw new Error("CONFIRMED_QUOTE_REQUIRED");
  const explicitOwnKey = body.payer === "byok";
  const own = explicitOwnKey ? await getUserCredential(userId) : null;
  if (explicitOwnKey && !own) throw new Error("KIE_BYOK_REQUIRED");
  const access = explicitOwnKey ? { apiKey: own!.apiKey, source: "user", provider: own!.provider }
    : entitlement.mode === "trial"
      ? { apiKey: getPlatformKieApiKey(), source: "platform", provider: "kie" as const }
      : await resolveApiKeyForFeature(userId, { requiredPackageScope: "video_analysis", allowPaidPlatformKey: entitlement.mode === "platform_credits" });
  if (!access.apiKey) throw new Error("KIE API Key is not configured");
  const selection = parseWorkflowModelSelection(body);
  const modelId = entitlement.mode === "trial" && !explicitOwnKey ? FREE_TRIAL_ANALYSIS_MODEL : resolveModelSelection("analysis", { mode: selection.modelMode, modelId: selection.modelId, priority: selection.modelPriority }).model.providerModelId;
  assertHiapiAnalysisModel(access.provider, modelId);
  const id = randomUUID();
  let reservation: string | null = null;
  try {
    if (entitlement.mode === "trial" && !explicitOwnKey) reservation = await reserveTrialAnalysis(userId, `analysis:${id}`);
    return await db.transaction(async (tx) => {
      const [project] = await tx.select().from(projects).where(and(eq(projects.id, projectId), eq(projects.userId, userId))).for("update");
      if (!project || project.status !== "draft") throw new Error("PROJECT_NOT_READY");
      const input: Input = { projectId, mediaUrl, mediaType, mediaName: typeof body.mediaName === "string" ? body.mediaName : undefined,
        mode: explicitOwnKey ? "byok" : entitlement.mode, modelId, provider: access.provider || "kie", outputLanguage: body.outputLanguage === "en" ? "en" : "zh",
        longVideoAllowed: false,
        keySource: access.source === "user" ? "user" : "platform", keyFingerprint: generationKeyFingerprint(access.apiKey!), trialReservationId: reservation };
      const result: Progress = { phase: "prepare", cursor: 0, successful: 0, failed: 0, heldCredits: 0, projectId };
      const [task] = await tx.insert(commercialTasks).values({ id, userId, kind: "workflow_analysis", state: "queued", input, result, expiresAt: new Date(Date.now() + 24 * 3600_000) }).returning();
      await tx.update(projects).set({ status: "analyzing", metadata: { ...project.metadata as Record<string, unknown>, analysisTaskId: id, mediaType, analysisModel: modelId }, updatedAt: new Date() }).where(eq(projects.id, projectId));
      return task;
    });
  } catch (error) {
    if (reservation) await releaseTrialAnalysis(reservation);
    const duplicate = await db.query.commercialTasks.findFirst({ where: and(eq(commercialTasks.userId, userId), eq(commercialTasks.kind, "workflow_analysis"), sql`${commercialTasks.input}->>'projectId' = ${projectId}`) });
    if (duplicate) return duplicate;
    throw error;
  }
}

async function saveCheckpoint(task: Task, progress: Progress) {
  const [saved] = await db.update(commercialTasks).set({ state: "queued", result: progress, updatedAt: new Date() }).where(executionCondition(task)).returning({ id: commercialTasks.id });
  if (!saved) throw new AnalysisExecutionLost();
}

async function settleAnalysisTask(task: Task, progress: Progress, recovering = false) {
  const input = task.input as Input;
  await db.transaction(async (tx) => {
    const [current] = await tx.select().from(commercialTasks).where(eq(commercialTasks.id, task.id)).for("update");
    if (!current || ["completed", "failed"].includes(current.state)) return;
    if (recovering) {
      if (!(current.state === "running" && current.updatedAt.getTime() < Date.now() - LEASE_MS) &&
          !(current.state === "queued" && current.expiresAt.getTime() < Date.now())) return;
    } else {
      await lockAnalysisExecution(tx, task);
    }
    progress = { ...current.result as Progress, error: progress.error };
    progress.failed = Math.max(progress.failed, (progress.assets?.scenes.length || 0) - progress.successful);
    const chargedCredits = input.commercialImage ? (progress.successful > 0 ? current.credits : 0) : input.mode === "platform_credits" && progress.successful > 0
      ? getVideoAnalysisChargeUnits({ sceneCount: progress.successful, longVideo: (progress.preview?.durationUs || 0) > 10_750_000 }) : 0;
    if (input.commercialImage) await settleCommercialTaskInTransaction(tx, { userId: task.userId, taskKey: `commercial:${task.id}`, credits: chargedCredits, rewrites: 0 });
    const refund = input.commercialImage ? 0 : progress.heldCredits - chargedCredits;
    if (refund < 0) throw new Error("Analysis settlement exceeds reservation");
    if (refund) {
      const [wallet] = await tx.update(userCredits).set({ balance: sql`${userCredits.balance} + ${refund}`, lifetimeUsed: sql`${userCredits.lifetimeUsed} - ${refund}`, updatedAt: new Date() }).where(eq(userCredits.userId, task.userId)).returning();
      await tx.insert(creditLedger).values({ userId: task.userId, type: "admin_adjustment", amount: refund, balanceAfter: wallet.balance, note: "退回未成功分析的预留积分", metadata: { taskId: task.id } });
    }
    if (input.trialReservationId) {
      const [reservation] = await tx.update(trialAnalysisReservations).set({ state: progress.successful > 0 ? "completed" : "released" })
        .where(and(eq(trialAnalysisReservations.id, input.trialReservationId), eq(trialAnalysisReservations.state, "pending"))).returning();
      if (reservation && !progress.successful) await tx.update(trialAnalysisUsage).set({ used: sql`greatest(0, ${trialAnalysisUsage.used} - 1)`, updatedAt: new Date() }).where(eq(trialAnalysisUsage.userId, task.userId));
    }
    const partial = progress.successful > 0 && progress.failed > 0;
    const state = progress.successful > 0 ? "completed" : "failed";
    await tx.update(commercialTasks).set({ state, result: { ...progress, phase: "settle", chargedCredits, partial }, updatedAt: new Date() }).where(eq(commercialTasks.id, task.id));
    await tx.update(projects).set({ status: progress.successful > 0 ? "ready" : "failed", metadata: sql`${projects.metadata} || ${JSON.stringify({ failedSceneCount: progress.failed, partialAnalysis: partial, analysisError: progress.error })}::jsonb`, updatedAt: new Date() }).where(eq(projects.id, input.projectId));
    await tx.insert(operationLogs).values({ userId: task.userId, action: progress.successful > 0 ? "analysis.complete" : "analysis.error", resourceType: input.mediaType, resourceId: input.projectId, metadata: { taskId: task.id, billingMode: input.mode, model: input.modelId, provider: input.provider || "kie", successful: progress.successful, failed: progress.failed, chargedCredits } });
  });
}

function hasFinishedCheckpoint(progress: Progress) {
  const total = progress.assets?.scenes.length || 0;
  return total > 0 && progress.cursor === total && progress.successful >= 0 && progress.failed >= 0
    && progress.successful + progress.failed === total;
}

async function savePendingWorkflowScene(task: Task) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try { await savePendingWorkflowSceneAttempt(task, attempt); return; }
    catch (error) {
      console.error("workflow.analysis.save_failed", { taskId: task.id, attempt, error: taskErrorDetails(error) });
      if (attempt === 2 || !retryableAnalysisSaveError(error)) throw error;
    }
  }
}

async function savePendingWorkflowSceneAttempt(task: Task, attempt: number) {
  const input = task.input as Input;
  const started = Date.now();
  let stage = "acquire_connection";
  const slow = setTimeout(() => console.warn("workflow.analysis.save_slow", { taskId: task.id, attempt, stage, elapsedMs: Date.now() - started }), 5000);
  slow.unref();
  try {
    const saved = await db.transaction(async tx => {
      stage = "configure_transaction";
      await tx.execute(analysisSaveTimeouts);
      stage = "lock_task";
      const current = await lockAnalysisExecution(tx, task);
      const progress = current.result as Progress;
      const pending = progress.pendingScene;
      if (!pending || pending.cursor !== progress.cursor || !progress.versionId || !progress.sceneIds?.[progress.cursor]) throw new Error("INVALID_SCENE_CHECKPOINT");
      const scene = progress.assets?.scenes[progress.cursor];
      if (!scene) throw new Error("INVALID_SCENE_CHECKPOINT");
      if (isUserProvider(pending.blueprint.metadata?.analysisProvider) && !hasUsablePrompt(pending.blueprint.generationPrompt)) {
        const fallback = buildFallbackSceneBlueprint(scene, "Analysis returned no usable generation prompt", undefined, input.outputLanguage);
        pending.blueprint = { ...fallback, metadata: { ...fallback.metadata, failureCode: "KIE_INVALID_RESULT", providerOutcome: "confirmed_failure" } };
      }
      const succeeded = isUserProvider(pending.blueprint.metadata?.analysisProvider);
      stage = "save_scene";
      await tx.insert(sceneVersions).values({ projectId: input.projectId, projectVersionId: progress.versionId, originalSceneId: progress.sceneIds[progress.cursor], sceneIndex: scene.sceneIndex, duration: scene.duration, ...pending.blueprint });
      await tx.update(videoScenes).set({ status: succeeded ? "completed" : "failed", error: succeeded ? null : String(pending.blueprint.metadata?.fallbackReason || "Analysis failed"), updatedAt: new Date() }).where(eq(videoScenes.id, progress.sceneIds[progress.cursor]));
      const { pendingScene: _pending, ...rest } = progress;
      stage = "save_progress";
      const [updated] = await tx.update(commercialTasks).set({ state: "queued", result: { ...rest, cursor: progress.cursor + 1, successful: progress.successful + Number(succeeded), failed: progress.failed + Number(!succeeded) }, updatedAt: new Date() }).where(executionCondition(task)).returning({ id: commercialTasks.id });
      if (!updated) throw new AnalysisExecutionLost();
      stage = "commit";
      return true;
    });
    if (saved !== true) throw new Error("SCENE_SAVE_NOT_CONFIRMED");
    console.info("workflow.analysis.scene_saved", { taskId: task.id, attempt, elapsedMs: Date.now() - started });
  } finally { clearTimeout(slow); }
}

async function finishAnalysisCheckpoint(task: Task, progress: Progress) {
  const input = task.input as Input;
  if (progress.versionId) {
    await db.transaction(async (tx) => {
      await lockAnalysisExecution(tx, task);
      const scenes = await tx.query.sceneVersions.findMany({ where: eq(sceneVersions.projectVersionId, progress.versionId!), orderBy: [asc(sceneVersions.sceneIndex)] });
      const project = await tx.query.projects.findFirst({ where: eq(projects.id, input.projectId) });
      const successful = scenes.filter(s => isUserProvider((s.metadata as Record<string, unknown>).analysisProvider));
      if (project && successful.length) await tx.update(projects).set({ title: deriveProjectTitle({}, successful as unknown as SceneBlueprintDraft[], project.title) }).where(eq(projects.id, project.id));
      await tx.update(projectVersions).set({ overview: { sceneCount: scenes.length, successfulSceneCount: progress.successful, failedSceneCount: progress.failed, backgroundMusic: progress.music, narrative: successful.map(s => (s.story as Record<string, unknown>).summary).filter(Boolean).join("\n") }, updatedAt: new Date() }).where(eq(projectVersions.id, progress.versionId!));
    });
  }
  await settleAnalysisTask(task, progress);
}

/** Finish durable results without needing a live provider key or another inference. */
export async function finalizeCheckpointedWorkflow(task: Task, now = Date.now()) {
  if (task.kind !== "workflow_analysis" || !["queued", "running"].includes(task.state) || (!(task.result as Progress).pendingScene && !hasFinishedCheckpoint(task.result as Progress))) return false;
  const recoveryMs = (task.result as Progress).pendingScene ? ANALYSIS_RESULT_RECOVERY_MS : 60_000;
  if (task.state === "running" && task.updatedAt.getTime() > now - recoveryMs) return false;
  const [claimed] = await db.update(commercialTasks).set({ state: "running", result: sql`${commercialTasks.result} || ${JSON.stringify({ executionId: randomUUID() })}::jsonb`, updatedAt: new Date() })
    .where(and(eq(commercialTasks.id, task.id), eq(commercialTasks.state, task.state), eq(commercialTasks.updatedAt, task.updatedAt))).returning();
  if (!claimed) return false;
  if ((claimed.result as Progress).pendingScene) {
    await savePendingWorkflowScene(claimed);
    return true;
  }
  await finishAnalysisCheckpoint(claimed, claimed.result as Progress);
  return true;
}

async function runAnalysisTaskStep(id: string) {
  await recoverAnalysisTasks();
  const [task] = await db.update(commercialTasks).set({ state: "running", result: sql`${commercialTasks.result} || ${JSON.stringify({ executionId: randomUUID() })}::jsonb`, updatedAt: new Date() }).where(and(eq(commercialTasks.id, id), eq(commercialTasks.kind, "workflow_analysis"), eq(commercialTasks.state, "queued"), sql`${commercialTasks.expiresAt} > now()`)).returning();
  if (!task) return;
  const input = task.input as Input;
  let progress = task.result as Progress;
  try {
    if (hasFinishedCheckpoint(progress)) { await finishAnalysisCheckpoint(task, progress); return; }
    if (progress.pendingScene) { await savePendingWorkflowScene(task); return; }
    const apiKey = await taskKey(input, task.userId);
    if (input.trialReservationId) {
      const [renewed] = await db.update(trialAnalysisReservations).set({ expiresAt: new Date(Date.now() + 30 * 60_000) }).where(and(eq(trialAnalysisReservations.id, input.trialReservationId), eq(trialAnalysisReservations.state, "pending"))).returning();
      if (!renewed) throw new Error("试用任务已过期，请重新创建项目分析。");
    }
    if (progress.phase === "prepare") {
      if (input.mediaType === "image") {
        progress = { ...progress, phase: "assets", assets: { metadata: { duration: 0 }, scenes: [{ sceneIndex: 1, startTime: 0, endTime: 0, duration: 0, keyframeUrls: [input.mediaUrl] }] } };
      } else {
        const preview = await commercialMediaRequest<MediaPreview>(input.mediaUrl, { mode: "preview", automaticSplit: input.longVideoAllowed });
        if (!Number.isSafeInteger(preview.durationUs) || preview.durationUs <= 0 || !Number.isSafeInteger(preview.bytes) || preview.bytes <= 0 || preview.bytes > 100 * 1024 * 1024 || !preview.scenes?.length) throw new Error("视频信息无效或文件超过 100MB。");
        progress = { ...progress, phase: "assets", preview };
      }
      await saveCheckpoint(task, progress);
      return;
    }
    if (progress.phase === "assets") {
      const assets = progress.assets || await commercialMediaRequest<FfmpegBreakdownResult>(input.mediaUrl, { mode: "assets", sourceHash: progress.preview!.sourceHash, scenes: progress.preview!.scenes });
      if (!assets.scenes.length) throw new Error("INVALID_SCENE_ASSETS");
      if (progress.preview && (assets.scenes.length !== progress.preview.scenes.length || assets.scenes.some((scene, index) => Math.abs(scene.startTime * 1_000_000 - progress.preview!.scenes[index].startUs) > 1000 || Math.abs(scene.endTime * 1_000_000 - progress.preview!.scenes[index].endUs) > 1000))) throw new Error("SPLIT_ASSET_MISMATCH");
      const heldCredits = input.mode === "platform_credits" && !input.commercialImage ? getVideoAnalysisChargeUnits({ sceneCount: assets.scenes.length, longVideo: (progress.preview?.durationUs || 0) > 10_750_000 }) : 0;
      await db.transaction(async (tx) => {
        await lockAnalysisExecution(tx, task);
        if (heldCredits) {
          const [wallet] = await tx.update(userCredits).set({ balance: sql`${userCredits.balance} - ${heldCredits}`, lifetimeUsed: sql`${userCredits.lifetimeUsed} + ${heldCredits}`, updatedAt: new Date() }).where(and(eq(userCredits.userId, task.userId), sql`${userCredits.balance} >= ${heldCredits}`)).returning();
          if (!wallet) throw new InsufficientCreditsError(heldCredits, 0);
          await tx.insert(creditLedger).values({ userId: task.userId, type: "feature_usage", amount: -heldCredits, balanceAfter: wallet.balance, note: "预留视频分析积分", metadata: { taskId: task.id, reserved: true } });
        }
        const [reference] = await tx.insert(referenceVideos).values({ projectId: input.projectId, sourceUrl: input.mediaUrl, fileName: input.mediaName, duration: Math.round((progress.preview?.durationUs || 0) / 1_000_000), metadata: assets.metadata }).returning();
        const [version] = await tx.insert(projectVersions).values({ projectId: input.projectId, versionNumber: 0, kind: "original", label: input.outputLanguage === "zh" ? "原始版本" : "Original", overview: { sceneCount: assets.scenes.length } }).returning();
        const sceneIds: string[] = [];
        for (const scene of assets.scenes) {
          const [row] = await tx.insert(videoScenes).values({ projectId: input.projectId, referenceVideoId: reference.id, ...scene, status: "queued" }).returning();
          sceneIds.push(row.id);
        }
        progress = { ...progress, assets, versionId: version.id, sceneIds, heldCredits, phase: input.mediaType === "image" || input.mode === "trial" ? "scenes" : "transcription" };
        await tx.update(projects).set({ activeVersionId: version.id, updatedAt: new Date() }).where(eq(projects.id, input.projectId));
        await tx.update(commercialTasks).set({ state: "queued", result: progress, updatedAt: new Date() }).where(eq(commercialTasks.id, task.id));
      });
      return;
    }
    if (progress.phase === "transcription") {
      try { progress.transcription = await transcribeMedia({ userId: task.userId, provider: input.provider || "kie", apiKey, mediaUrl: input.mediaUrl, timeoutMs: 180000 }); }
      catch (error) {
    logServerFailure("workflow.analysis.transcription_failed", error, { taskId: id, phase: "transcription" });
 progress.transcriptionError = error instanceof Error ? error.message : "Transcription failed"; }
      await saveCheckpoint(task, { ...progress, phase: "music" });
      return;
    }
    if (progress.phase === "music") {
        progress.music = await recognizeBackgroundMusic(progress.assets?.metadata.audioPreviewUrl || input.mediaUrl);
      await saveCheckpoint(task, { ...progress, phase: "scenes" });
      return;
    }
    if (progress.phase === "scenes" && progress.cursor < progress.assets!.scenes.length) {
      const scene = progress.assets!.scenes[progress.cursor];
      const audio = buildSceneAudioContexts({ scenes: progress.assets!.scenes, transcription: progress.transcription || null, unavailableReason: progress.transcriptionError }).get(scene.sceneIndex);
      let blueprint: SceneBlueprintDraft;
      console.info("workflow.analysis.model_started", { taskId: id, sceneIndex: scene.sceneIndex, provider: input.provider || "kie", modelId: input.modelId });
      try {
        blueprint = await (input.mediaType === "image" ? analyzeImageBlueprint : analyzeSceneBlueprint)({ userId: task.userId, scene, context: { sceneCount: progress.assets!.scenes.length, audio }, modelMode: "manual", modelId: input.modelId, outputLanguage: input.outputLanguage, analysisApiKey: apiKey, analysisProvider: input.provider || "kie", analysisKeySource: input.keySource, allowPlatformKeyForAnalysis: input.keySource === "platform", forceFreeTrialKie: input.mode === "trial" });
      } catch (error) {
    logServerFailure("workflow.analysis.blueprint_fallback", error, { taskId: id, sceneId: String(scene.sceneIndex), phase: "scenes" });
 blueprint = buildFallbackSceneBlueprint(scene, error instanceof Error ? error.message : "Analysis failed"); }
      blueprint = attachBackgroundMusicToBlueprint(blueprint, progress.music);
      const succeeded = isUserProvider(blueprint.metadata?.analysisProvider);
      console.info("workflow.analysis.model_returned", { taskId: id, sceneIndex: scene.sceneIndex, succeeded });
      if (!succeeded) console.warn("workflow.analysis.model_failed", { taskId: id, sceneIndex: scene.sceneIndex,
        diagnostic: blueprint.metadata?.analysisError || { message: safeDiagnosticText(String(blueprint.metadata?.fallbackReason || "Analysis failed")) }, failureCode: blueprint.metadata?.failureCode });
      const [checkpoint] = await db.update(commercialTasks).set({ result: sql`${commercialTasks.result} || ${JSON.stringify({ pendingScene: { cursor: progress.cursor, blueprint, returnedAt: new Date().toISOString() } })}::jsonb`, updatedAt: new Date() }).where(executionCondition(task)).returning();
      if (!checkpoint) throw new AnalysisExecutionLost();
      console.info("workflow.analysis.result_checkpointed", { taskId: id, sceneIndex: scene.sceneIndex });
      await savePendingWorkflowScene(checkpoint);
      return;
    }
    await finishAnalysisCheckpoint(task, progress);
  } catch (error) {
    if (error instanceof AnalysisExecutionLost) { console.warn("workflow.analysis.execution_lost", { taskId: id, phase: progress.phase, cursor: progress.cursor }); return; }
    console.error("workflow.analysis.step_failed", { taskId: id, phase: progress.phase, cursor: progress.cursor, error: taskErrorDetails(error) });
    // Read the last committed checkpoint: a failed DB transaction may have rolled back a hold.
    const current = await db.query.commercialTasks.findFirst({ where: eq(commercialTasks.id, id) });
    if ((current?.result as Progress | undefined)?.pendingScene) {
      // The provider result is durable. Retry saving, never inference or settlement.
      return;
    }
    if (current) await settleAnalysisTask(task, { ...current.result as Progress, error: error instanceof Error ? error.message : "Analysis failed" }).catch((settlementError) => {
      if (!(settlementError instanceof AnalysisExecutionLost)) throw settlementError;
    });
  }
}

export async function runAnalysisTask(id: string) {
  try { await runAnalysisTaskStep(id); }
  finally { await dispatchQueuedAnalysis(id); }
}

export async function recoverAnalysisTasks(options: { dispatch?: boolean; limit?: number; deadline?: number } = {}) {
  const abandoned = await db.select().from(commercialTasks).where(and(eq(commercialTasks.kind, "workflow_analysis"), sql`((${commercialTasks.state} = 'running' AND (${commercialTasks.updatedAt} < now() - ${LEASE_MS} * interval '1 millisecond' OR (jsonb_typeof(${commercialTasks.result}->'pendingScene') = 'object' AND ${commercialTasks.updatedAt} < now() - ${ANALYSIS_RESULT_RECOVERY_MS} * interval '1 millisecond'))) OR (${commercialTasks.state} = 'queued' AND ${commercialTasks.expiresAt} < now()))`, sql`(${commercialTasks.result}->>'recoveryRetryAt' IS NULL OR (${commercialTasks.result}->>'recoveryRetryAt')::timestamptz <= now())`)).orderBy(asc(commercialTasks.updatedAt)).limit(options.limit ?? 20);
  for (const task of abandoned) {
    if (options.deadline && Date.now() >= options.deadline) break;
    try {
    if (await finalizeCheckpointedWorkflow(task)) continue;
    if (task.state === "queued") {
      await settleAnalysisTask(task, { ...task.result as Progress, error: "任务已过期，已保留完成的镜头并退回未交付额度。" }, true);
      continue;
    }
    let resumed = false;
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('statement_timeout', '15s', true), set_config('lock_timeout', '5s', true)`);
      const [current] = await tx.select().from(commercialTasks).where(eq(commercialTasks.id, task.id)).for("update");
      if (!current || current.state !== "running" || current.updatedAt.getTime() >= Date.now() - LEASE_MS) return;
      const progress = current.result as Progress;
      let next: Progress = progress;
      if (progress.phase === "scenes" && progress.assets && progress.cursor < progress.assets.scenes.length && progress.versionId && progress.sceneIds?.[progress.cursor]) {
        // The synchronous model call may have been billed. Record only that shot as
        // uncertain, then continue the remaining shots without repeating inference.
        const scene = progress.assets.scenes[progress.cursor];
        const originalSceneId = progress.sceneIds[progress.cursor];
        const reason = "该镜头分析中断，未能确认模型结果，请单独重试。";
        const existing = await tx.query.sceneVersions.findFirst({ where: and(eq(sceneVersions.projectVersionId, progress.versionId), eq(sceneVersions.originalSceneId, originalSceneId)) });
        if (!existing) {
          const fallback = buildFallbackSceneBlueprint(scene, reason);
          await tx.insert(sceneVersions).values({ projectId: (current.input as Input).projectId, projectVersionId: progress.versionId, originalSceneId, sceneIndex: scene.sceneIndex, duration: scene.duration, ...fallback, metadata: { ...fallback.metadata, failureCode: "ANALYSIS_INTERRUPTED", providerOutcome: "unknown", executionId: progress.executionId, interruptedAt: new Date().toISOString() } });
        }
        await tx.update(videoScenes).set({ status: "failed", error: reason, updatedAt: new Date() }).where(eq(videoScenes.id, originalSceneId));
        next = { ...progress, cursor: progress.cursor + 1, failed: progress.failed + 1, error: reason };
      } else if (progress.phase === "transcription") {
        next = { ...progress, phase: "music", transcriptionError: "转录任务中断，已继续画面分析。" };
      } else if (progress.phase === "music") {
        next = { ...progress, phase: "scenes" };
      } else if (progress.phase === "scenes" && (!progress.assets || !progress.versionId)) {
        next = { ...progress, phase: "settle", error: "分析素材检查点缺失。" };
      }
      await tx.update(commercialTasks).set({ state: "queued", result: next, updatedAt: new Date() }).where(eq(commercialTasks.id, task.id));
      resumed = true;
    });
    if (resumed && options.dispatch !== false) await dispatchQueuedAnalysis(task.id);
    } catch (error) {
      console.error("workflow.analysis.recovery_failed", { taskId: task.id, error });
      try {
        await db.update(commercialTasks).set({ result: sql`${commercialTasks.result} || ${JSON.stringify({ recoveryRetryAt: new Date(Date.now() + 5 * 60_000).toISOString() })}::jsonb` }).where(and(eq(commercialTasks.id, task.id), eq(commercialTasks.state, task.state), eq(commercialTasks.updatedAt, task.updatedAt)));
      } catch (recordError) { console.error("workflow.analysis.recovery_defer_failed", { taskId: task.id, error: recordError }); }
    }
  }
}
