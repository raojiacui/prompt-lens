import { and, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { AnalysisExecutionLost, executionCondition } from "./analysis-execution";
import { db, commercialTasks, projects, workflowJobs } from "@/lib/db";
import { reserveCommercialTaskInTransaction } from "./commercial-wallet";
import { commercialConsumptionEnabled, executeCommercialAnalysis } from "./commercial-analysis";
import { executeCommercialGeneration, markCommercialGenerationForReview } from "./commercial-generation";
import { taskErrorDetails } from "./task-diagnostics";
import { dispatchQueuedAnalysis } from "@/lib/workflow/analysis-dispatch";

export async function confirmCommercialTask(userId: string, taskId: string) {
  if (!commercialConsumptionEnabled()) throw new Error("COMMERCIAL_NOT_ENABLED");
  return db.transaction((tx) => confirmCommercialTaskInTransaction(tx, userId, taskId));
}

export async function confirmCommercialTaskInTransaction(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], userId: string, taskId: string) {
    const [task] = await tx.select().from(commercialTasks).where(and(eq(commercialTasks.id, taskId), eq(commercialTasks.userId, userId))).for("update");
    const image = task?.input as { mediaType?: string; commercialImage?: { credits: number }; projectId?: string } | undefined;
    const paidImage = task?.kind === "workflow_analysis" && image?.mediaType === "image" && image.commercialImage?.credits === task.credits && task.credits > 0;
    if (!task || (!["analysis", "generation"].includes(task.kind) && !paidImage)) throw new Error("TASK_NOT_FOUND");
    if (task.state !== "quoted") return task;
    if (task.expiresAt.getTime() < Date.now()) throw new Error("QUOTE_EXPIRED");
    if (paidImage) {
      const [project] = await tx.select().from(projects).where(and(eq(projects.id, image!.projectId!), eq(projects.userId, userId))).for("update");
      if (!project || project.status !== "draft" || (project.metadata as Record<string, unknown>)?.retentionExpiredAt) throw new Error("PROJECT_NOT_READY");
      await tx.update(projects).set({ status: "analyzing", metadata: sql`${projects.metadata} || ${JSON.stringify({ analysisTaskId: task.id, mediaType: "image" })}::jsonb`, updatedAt: new Date() }).where(eq(projects.id, project.id));
    }
    if (task.kind === "generation") {
      const projectId = (task.input as { projectId?: string }).projectId;
      if (projectId) {
        const [project] = await tx.select({ id: projects.id }).from(projects).where(and(eq(projects.id, projectId), eq(projects.userId, userId))).for("update");
        if (!project) throw new Error("PROJECT_NOT_FOUND");
        if ((task.input as { purpose?: string }).purpose === "full_script_video") {
          const paid = await tx.select({ id: commercialTasks.id }).from(commercialTasks).where(and(eq(commercialTasks.userId, userId),
            sql`${commercialTasks.input}->>'projectId' = ${projectId}`, sql`${commercialTasks.input}->>'purpose' = 'full_script_video'`, sql`${commercialTasks.state} IN ('queued','running','review')`));
          const byok = await tx.select({ id: workflowJobs.id }).from(workflowJobs).where(and(eq(workflowJobs.projectId, projectId), eq(workflowJobs.status, "processing"), sql`${workflowJobs.input}->>'kind' = 'full_script_video'`));
          if (paid.length + byok.length >= 2) throw new Error("SCRIPT_VIDEO_CONCURRENCY_LIMIT");
        }
      }
    }
    if (task.kind === "analysis") {
      const input = task.input as { projectId: string; retry?: { parentId: string } };
      if (input.retry) {
        const [parent] = await tx.select().from(commercialTasks).where(and(eq(commercialTasks.id, input.retry.parentId), eq(commercialTasks.userId, userId))).for("update");
        if (!parent || !["completed", "failed"].includes(parent.state) || (parent.result as Record<string, unknown>).nextTaskId) throw new Error("USE_LATEST_RETRY_TASK");
        await tx.update(commercialTasks).set({ result: sql`${commercialTasks.result} || ${JSON.stringify({ nextTaskId: task.id })}::jsonb` }).where(eq(commercialTasks.id, parent.id));
      }
      const [project] = await tx.select().from(projects).where(and(eq(projects.id, input.projectId), eq(projects.userId, userId))).for("update");
      if (!project || (input.retry ? !["ready", "failed"].includes(project.status) : project.status !== "draft")) throw new Error("PROJECT_NOT_READY");
      await tx.update(projects).set({ status: "analyzing", metadata: sql`${projects.metadata} || ${JSON.stringify({ analysisTaskId: task.id, analysisTaskKind: "analysis" })}::jsonb`, updatedAt: new Date() }).where(eq(projects.id, project.id));
    }
    await reserveCommercialTaskInTransaction(tx, { userId, taskKey: `commercial:${task.id}`, credits: task.credits, rewrites: 0, quote: task.input as Record<string, unknown> });
    const [queued] = await tx.update(commercialTasks).set({ state: "queued", ...(paidImage ? { expiresAt: new Date(Date.now() + 24 * 3600000) } : {}), updatedAt: new Date() }).where(eq(commercialTasks.id, task.id)).returning();
    return queued;
}

export async function runCommercialTask(taskId: string) {
  const [task] = await db.update(commercialTasks).set({ state: "running", result: sql`${commercialTasks.result} || ${JSON.stringify({ executionId: randomUUID() })}::jsonb`, updatedAt: new Date() }).where(and(eq(commercialTasks.id, taskId), eq(commercialTasks.state, "queued"), sql`${commercialTasks.kind} IN ('analysis', 'generation')`, sql`${commercialTasks.result}->>'sceneJobMode' IS DISTINCT FROM 'independent_v1'`)).returning();
  if (!task) return;
  console.info("commercial.task.started", { taskId: task.id, kind: task.kind });
  try {
    if (task.kind === "analysis") await executeCommercialAnalysis(task);
    else if (task.kind === "generation") await executeCommercialGeneration(task);
    else throw new Error("MODEL_ADAPTER_NOT_READY");
  } catch (error) {
    if (error instanceof AnalysisExecutionLost) return;
    const progress = task.result as Record<string, unknown>;
    const diagnostic = { taskId: task.id, executionId: progress.executionId, phase: progress.executionPhase || "unknown", sceneId: progress.activeSceneId || null, failedAt: new Date().toISOString(), elapsedMs: typeof progress.phaseStartedAt === "string" ? Date.now() - Date.parse(progress.phaseStartedAt) : null, error: taskErrorDetails(error) };
    console.error("commercial.task.failed", diagnostic);
    // Preserve funds and durable results for reconciliation. Never resubmit unknown inference.
    try {
      const failedAt = new Date();
      if (task.kind === "generation") {
        const latest = await db.query.commercialTasks.findFirst({ where: eq(commercialTasks.id, task.id) });
        await markCommercialGenerationForReview(latest || task, latest?.providerTaskId ? "manual_required" : "provider_unknown", diagnostic);
        return;
      }
      const reason = /^ANALYSIS_CHECKPOINT_/.test(error instanceof Error ? error.message : "") ? "checkpoint_invalid"
        : progress.executionPhase === "saving_result" ? "save_failed" : "manual_required";
      const review = { reason, enteredAt: failedAt.toISOString(), nextActionAt: new Date(failedAt.getTime() + 5 * 60_000).toISOString(), deadlineAt: new Date(failedAt.getTime() + 24 * 60 * 60_000).toISOString(), action: task.kind === "analysis" ? "automatic_recovery" : "manual_reconciliation", executionId: progress.executionId || null, reservedCredits: task.credits };
      const event = { at: failedAt.toISOString(), action: "entered_review", reason, executionId: progress.executionId || null };
      await db.update(commercialTasks).set({ state: "review", result: sql`jsonb_set(${commercialTasks.result} || ${JSON.stringify({ code: "TASK_REQUIRES_RECONCILIATION", diagnostic, review })}::jsonb, '{reviewHistory}', COALESCE(${commercialTasks.result}->'reviewHistory', '[]'::jsonb) || ${JSON.stringify([event])}::jsonb)`, updatedAt: failedAt }).where(task.kind === "analysis" ? executionCondition(task) : and(eq(commercialTasks.id, task.id), eq(commercialTasks.state, "running")));
    } catch (saveError) {
      console.error("commercial.task.diagnostic_save_failed", { taskId: task.id, error: taskErrorDetails(saveError) });
      throw saveError;
    }
  } finally {
    if (task.kind === "analysis") await dispatchQueuedAnalysis(task.id);
  }
}
