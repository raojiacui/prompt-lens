import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { PgDialect } from "drizzle-orm/pg-core";

const mocks = vi.hoisted(() => ({ session: vi.fn(), find: vi.fn(), bundle: vi.fn(), after: vi.fn(), recover: vi.fn(), finalize: vi.fn(), resumeScenes: vi.fn(), select: vi.fn(), orderBy: vi.fn(), where: vi.fn() }));
vi.mock("next/server", async importOriginal => ({ ...await importOriginal<typeof import("next/server")>(), after: mocks.after }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: mocks.session } } }));
vi.mock("@/lib/db", async () => ({ ...await import("@/lib/db/schema"), db: { select: mocks.select, query: { commercialTasks: { findFirst: mocks.find } } } }));
vi.mock("@/lib/billing/commercial-analysis", () => ({ commercialAnalysisBundle: mocks.bundle, recoverCommercialAnalysisTasks: mocks.recover }));
vi.mock("@/lib/billing/commercial-task-runner", () => ({ confirmCommercialTask: vi.fn(), runCommercialTask: vi.fn() }));
vi.mock("@/lib/billing/commercial-generation", () => ({ reconcileCommercialGeneration: vi.fn() }));
vi.mock("@/lib/billing/independent-scene-analysis", () => ({ resumeIndependentAnalysis: mocks.resumeScenes, flushReadyAnalysisSceneResults: vi.fn() }));
vi.mock("@/lib/workflow/analysis-tasks", () => ({ recoverAnalysisTasks: vi.fn(), runAnalysisTask: vi.fn(), finalizeCheckpointedWorkflow: mocks.finalize }));
import { GET } from "@/app/api/commercial/tasks/[id]/route";

const id = "22222222-2222-4222-8222-222222222222";
const call = (diagnostics = false) => GET(new NextRequest(`http://localhost/api/commercial/tasks/${id}${diagnostics ? "?diagnostics=1" : ""}`), { params: Promise.resolve({ id }) });
beforeEach(() => {
  vi.clearAllMocks();
  mocks.after.mockImplementation(() => undefined);
  mocks.session.mockResolvedValue({ user: { id: "alice" } });
  mocks.finalize.mockResolvedValue(false);
  mocks.find.mockResolvedValue({ id, userId: "alice", kind: "analysis", state: "running", createdAt: new Date(Date.now() - 10000), updatedAt: new Date(), expiresAt: new Date(Date.now() + 60000), input: { pricing: { scenes: [1, 2] } }, result: { assets: { scenes: [1, 2] }, finishedSceneIds: ["1"], successfulSceneIds: ["1"] } });
  mocks.bundle.mockResolvedValue({ sceneVersions: [{ id: "completed-shot" }] });
  mocks.select.mockReturnValue({ from: () => ({ where: mocks.where }) });
  mocks.where.mockReturnValue({ orderBy: mocks.orderBy });
  mocks.orderBy.mockResolvedValue([]);
});
it("returns diagnostics only when requested, scoped to the owned task", async () => {
  expect((await (await call()).json()).diagnostics).toBeUndefined();
  expect(mocks.select).not.toHaveBeenCalled();
  mocks.orderBy.mockResolvedValue([{ sceneIndex: 1, state: "running", updatedAt: new Date(), result: { phase: "analyzing", timings: { modelMs: 42000, secret: "private-key" } } }]);
  const response = await call(true);
  const body = await response.json();
  expect(body.diagnostics.scenes[0]).toMatchObject({ index: 1, stage: "analyzing", modelMs: 42000 });
  expect(JSON.stringify(body.diagnostics)).not.toContain("private-key");
  expect(new PgDialect().sqlToQuery(mocks.where.mock.calls[0][0]).params).toEqual([id]);
});
it("does not query diagnostics for another user's task", async () => {
  mocks.find.mockResolvedValue(undefined);
  expect((await call(true)).status).toBe(404);
  expect(mocks.select).not.toHaveBeenCalled();
});
it("returns safe failure and billing evidence without exposing raw provider errors", async () => {
  const task = await mocks.find();
  mocks.find.mockResolvedValue({ ...task, kind: "generation", state: "failed", input: {}, result: { failureCode: "PROVIDER_MODEL_FAILED", chargedCredits: 0, diagnostic: { secret: "provider-secret" } } });
  const body = await (await call()).json();
  expect(body).toMatchObject({ state: "failed", failureCode: "PROVIDER_MODEL_FAILED", chargedCredits: 0, payer: "platform" });
  expect(JSON.stringify(body)).not.toContain("provider-secret");
});
it.each([
  ["review", { failureCode: "OUTPUT_REVIEW_REQUIRED", code: "OUTPUT_REVIEW_REQUIRED" }],
  ["running", { stage: "reviewing_output" }],
])("identifies generated output awaiting moderation while %s", async (state, result) => {
  const task = await mocks.find();
  mocks.find.mockResolvedValue({ ...task, kind: "generation", state, input: {}, result });
  const body = await (await call()).json();
  expect(body).toMatchObject({ state, stage: "reviewing_output" });
  expect(body.error).toContain("视频已生成");
  expect(body.videoUrl).toBeUndefined();
});
it("keeps unknown model submission separate from output moderation", async () => {
  const task = await mocks.find();
  mocks.find.mockResolvedValue({ ...task, kind: "generation", state: "review", input: {}, result: { code: "TASK_REQUIRES_RECONCILIATION", review: { reason: "provider_unknown" } } });
  const body = await (await call()).json();
  expect(body).toMatchObject({ state: "review", reviewReason: "provider_unknown" });
  expect(body.stage).toBeUndefined();
});
it("identifies BYOK analysis and preserves paid splitting settlement", async () => {
  const task = await mocks.find();
  mocks.find.mockResolvedValue({ ...task, state: "completed", input: { pricing: { scenes: [1, 2], payer: "byok_split" } }, result: { ...task.result, chargedCredits: 5 } });
  expect(await (await call()).json()).toMatchObject({ payer: "byok", partial: true, chargedCredits: 5 });
});
it.each(["running", "queued"])("returns saved results while commercial analysis is %s", async state => {
  const task = await mocks.find();
  mocks.find.mockResolvedValue({ ...task, state });
  const response = await call();
  expect(await response.json()).toMatchObject({ state, completedScenes: 1, totalScenes: 2, bundle: { sceneVersions: [{ id: "completed-shot" }] } });
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
});
it("also returns intermediate results for uploaded-file workflow tasks", async () => {
  const task = await mocks.find();
  mocks.find.mockResolvedValue({ ...task, kind: "workflow_analysis", input: { longVideoAllowed: false, mediaType: "video" }, result: { cursor: 1, assets: { scenes: [1, 2] } } });
  expect(await (await call()).json()).toMatchObject({ state: "running", completedScenes: 1, automaticSplit: false, mediaType: "video", bundle: { sceneVersions: [{ id: "completed-shot" }] } });
});
it("returns the current snapshot without waiting for workflow finalization", async () => {
  const task = await mocks.find();
  const result = { cursor: 1, successful: 0, failed: 1, assets: { scenes: [1] }, phase: "scenes", error: "Analysis interrupted" };
  mocks.find.mockResolvedValue({ ...task, kind: "workflow_analysis", result });
  mocks.finalize.mockResolvedValueOnce(true);
  expect(await (await call()).json()).toMatchObject({ state: "running", phase: "saving", error: "Analysis interrupted", startedAt: task.createdAt.getTime() });
  expect(mocks.finalize).not.toHaveBeenCalled();
  await mocks.after.mock.calls[0][0]();
  expect(mocks.finalize).toHaveBeenCalledOnce();
  expect(mocks.after).toHaveBeenCalledOnce();
});
it("does not load a project before any scene is processed", async () => {
  const task = await mocks.find();
  mocks.find.mockResolvedValue({ ...task, result: {} });
  expect((await (await call()).json()).bundle).toBeUndefined();
  expect(mocks.bundle).not.toHaveBeenCalled();
});
it("wakes independent scene recovery from authenticated task polling", async () => {
  const task = await mocks.find();
  mocks.find.mockResolvedValue({ ...task, result: { ...task.result, sceneJobMode: "independent_v1" } });
  await call();
  expect(mocks.resumeScenes).not.toHaveBeenCalled();
  for (const [callback] of mocks.after.mock.calls) await callback();
  expect(mocks.resumeScenes).toHaveBeenCalledOnce();
  expect(mocks.resumeScenes).toHaveBeenCalledWith(id);
});
it.each([[5, false], [7, true], [31, true]])("uses the shared six-minute inactivity limit at %s minutes", async (minutes, shouldRecover) => {
  const task = await mocks.find();
  mocks.find.mockResolvedValue({ ...task, updatedAt: new Date(Date.now() - Number(minutes) * 60000) });
  await call();
  expect(mocks.recover).not.toHaveBeenCalled();
  for (const [callback] of mocks.after.mock.calls) await callback();
  expect(mocks.recover).toHaveBeenCalledTimes(shouldRecover ? 1 : 0);
});
it.each([[30, false], [61, true]])("recovers a durable save checkpoint after %s seconds without waiting for inference timeout", async (seconds, shouldRecover) => {
  const task = await mocks.find();
  mocks.find.mockResolvedValue({ ...task, updatedAt: new Date(Date.now() - Number(seconds) * 1000), result: { ...task.result, pendingResult: { sceneId: "2", blueprint: {} } } });
  await call();
  expect(mocks.recover).not.toHaveBeenCalled();
  for (const [callback] of mocks.after.mock.calls) await callback();
  expect(mocks.recover).toHaveBeenCalledTimes(shouldRecover ? 1 : 0);
});
it.each([true, false])("reports whether a reviewed save can continue polling: %s", async pending => {
  const task = await mocks.find();
  mocks.find.mockResolvedValue({ ...task, state: "review", result: { ...task.result, pendingResult: pending ? { sceneId: "2", blueprint: {} } : null } });
  expect(await (await call()).json()).toMatchObject({ state: "review", saveRecoveryPending: pending });
});
it("reports single-shot retry progress separately from cumulative project successes", async () => {
  const task = await mocks.find();
  mocks.find.mockResolvedValue({ ...task, state: "completed", input: { pricing: { scenes: [1, 2, 3] }, retry: { sceneVersions: ["2"] } }, result: { finishedSceneIds: ["2"], successfulSceneIds: ["1", "2"] } });
  expect(await (await call()).json()).toMatchObject({ totalScenes: 1, completedScenes: 1, partial: true });
});
it("keeps returning terminal failed results even without completed scenes", async () => {
  const task = await mocks.find();
  mocks.find.mockResolvedValue({ ...task, state: "failed", result: {} });
  expect((await (await call()).json()).bundle).toBeDefined();
});
it("keeps terminal task status readable when its bundle cannot be loaded", async () => {
  const task = await mocks.find();
  mocks.find.mockResolvedValue({ ...task, state: "completed" });
  mocks.bundle.mockRejectedValue(new Error("Temporary database error"));
  const response = await call();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ id, state: "completed" });
});
it("does not include analysis bundles in generation status", async () => {
  const task = await mocks.find();
  mocks.find.mockResolvedValue({ ...task, kind: "generation", state: "completed" });
  await call();
  expect(mocks.bundle).not.toHaveBeenCalled();
});
it("requires ownership before returning partial results", async () => {
  mocks.find.mockResolvedValue(undefined);
  expect((await call()).status).toBe(404);
  expect(new PgDialect().sqlToQuery(mocks.find.mock.calls[0][0].where).params).toEqual([id, "alice"]);
  expect(mocks.bundle).not.toHaveBeenCalled();
});
it("requires authentication before reading task results", async () => {
  mocks.session.mockResolvedValue(null);
  expect((await call()).status).toBe(401);
  expect(mocks.find).not.toHaveBeenCalled();
});
