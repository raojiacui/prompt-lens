import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import * as schema from "@/lib/db/schema";
const isolated = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", async () => ({ ...await import("@/lib/db/schema"), get db() { return isolated.db; } }));
vi.mock("@/lib/byok/credentials", () => ({ getUserCredential: vi.fn() }));
vi.mock("@/lib/ai/video-client", () => ({ createProviderVideo: vi.fn() }));
vi.mock("@/lib/safety/waffo-prompt-scan", () => ({ assertPromptAllowed: vi.fn(), PromptModerationError: class PromptModerationError extends Error {} }));
import { getUserCredential } from "@/lib/byok/credentials";
import { createProviderVideo } from "@/lib/ai/video-client";
import { assertPromptAllowed } from "@/lib/safety/waffo-prompt-scan";
import { previewScriptVideo, submitScriptVideo, readScriptVideoJob } from "@/lib/workflow/script-video-generation";
import { signScriptVideoPreview, verifyScriptVideoPreview } from "@/lib/workflow/script-video-preview";
import { readFullVideoScript, saveFullVideoScript } from "@/lib/workflow/full-video-script-store";
vi.mock("@/lib/safety/video-output-moderation", () => ({ requiresVideoOutputModeration: () => true }));
vi.mock("@/lib/safety/video-output-delivery", () => ({ reconcileVideoDelivery: vi.fn() }));
import { reconcileVideoDelivery } from "@/lib/safety/video-output-delivery";
import { grantCommercialPurchase } from "@/lib/billing/commercial-wallet";
import { runCommercialTask } from "@/lib/billing/commercial-task-runner";
const client = new PGlite();
const testDb = drizzle(client, { schema }); isolated.db = testDb;
const userId = randomUUID();
const settings = { duration: 30, resolution: "720p" as const, aspectRatio: "16:9" as const, generateAudio: false };
async function fixture() {
  const [project] = await testDb.insert(schema.projects).values({ userId, title: "Frozen script" }).returning();
  const [version] = await testDb.insert(schema.projectVersions).values({ projectId: project.id, label: "Original", versionNumber: 1 }).returning();
  const [scene] = await testDb.insert(schema.videoScenes).values({ projectId: project.id, sceneIndex: 1, startTime: 0, endTime: 30, duration: 30 }).returning();
  await testDb.insert(schema.sceneVersions).values({ projectId: project.id, projectVersionId: version.id, originalSceneId: scene.id, sceneIndex: 1, story: { summary: "A boat crosses a lake" }, visual: { sceneDescription: "A person in white" }, generationPrompt: "A person in white crosses a lake in a boat", duration: 30 });
  return { userId, projectId: project.id, versionId: version.id, revision: 1, language: "en" as const, settings };
}
describe("signed script-video previews and durable BYOK submissions", () => {
  beforeAll(async () => {
    await client.exec('CREATE TABLE "user" (id uuid PRIMARY KEY, email text, email_verified boolean default false, banned boolean, is_anonymous boolean default false);');
    for (const migration of ["0005_v2_workflow", "0008_payment_orders", "0010_commercial_wallets", "0011_commercial_purchase_lots", "0028_expiring_admin_entitlements", "0002_video_generation", "0006_generation_workflow_links", "0012_commercial_tasks"]) await client.exec(readFileSync(`drizzle/${migration}.sql`, "utf8"));
    await client.exec("ALTER TABLE video_generation ADD COLUMN IF NOT EXISTS provider varchar(20) NOT NULL DEFAULT 'kie'");
    await client.query('INSERT INTO "user" (id) VALUES ($1)', [userId]);
  });
  beforeEach(async () => {
    vi.unstubAllGlobals();
    vi.mocked(reconcileVideoDelivery).mockReset();
    vi.stubEnv("COMMERCIAL_CONSUMPTION_ENABLED", "true");
    vi.stubEnv("KIE_AI_API_KEY", "platform-script-key");
    vi.stubEnv("BETTER_AUTH_SECRET", "isolated-script-video-secret");
    vi.mocked(getUserCredential).mockReset().mockResolvedValue({ provider: "kie", apiKey: "own-key" });
    vi.mocked(assertPromptAllowed).mockReset().mockResolvedValue(undefined);
    vi.mocked(createProviderVideo).mockReset().mockResolvedValue({ taskId: "kie-task", raw: {} });
    await client.exec("TRUNCATE projects, video_generation, commercial_tasks, commercial_wallets, commercial_reservations, commercial_lots, commercial_allocations, commercial_ledger CASCADE");
  });
  afterAll(async () => { vi.unstubAllEnvs(); await client.close(); });
  it("compiles freely, signs parameters and denies tampering, expiry and another user's preview", async () => {
    const input = await fixture(); const preview = await previewScriptVideo(input);
    expect(preview.payload.input).toMatchObject({ duration: 30, generate_audio: false });
    expect(preview.canGenerate).toBe(true);
    expect(await testDb.select().from(schema.workflowJobs)).toHaveLength(0);
    expect(createProviderVideo).not.toHaveBeenCalled(); expect(assertPromptAllowed).not.toHaveBeenCalled();
    expect(verifyScriptVideoPreview(preview.token, userId, input.projectId).revision).toBe(1);
    expect(() => verifyScriptVideoPreview(preview.token + "x", userId, input.projectId)).toThrow("SCRIPT_VIDEO_INVALID_PREVIEW");
    expect(() => verifyScriptVideoPreview(preview.token, randomUUID(), input.projectId)).toThrow("SCRIPT_VIDEO_INVALID_PREVIEW");
    vi.spyOn(Date, "now").mockReturnValueOnce(preview.snapshot.expiresAt + 1);
    expect(() => verifyScriptVideoPreview(preview.token, userId, input.projectId)).toThrow("SCRIPT_VIDEO_PREVIEW_EXPIRED");
    vi.restoreAllMocks();
  });
  it("freezes the exact reviewed prompt and old revision, preserves scene results, and submits once", async () => {
    const input = await fixture(); const preview = await previewScriptVideo(input);
    const source = await readFullVideoScript(userId, input.projectId, input.versionId, false);
    await saveFullVideoScript({ ...input, content: { ...source.content, summary: "Newer script after preview" } });
    const result = await submitScriptVideo(userId, input.projectId, preview.token);
    expect(result.providerTaskId).toBe("kie-task");
    await submitScriptVideo(userId, input.projectId, preview.token);
    expect(createProviderVideo).toHaveBeenCalledTimes(1);
    expect(createProviderVideo).toHaveBeenCalledWith("kie", expect.objectContaining({ prompt: preview.snapshot.prompt, duration: 30, model: "bytedance/seedance-2-5" }), "own-key", expect.objectContaining({ userId }));
    expect(assertPromptAllowed).toHaveBeenCalledWith(preview.snapshot.prompt, { userId });
    const jobs = await testDb.select().from(schema.workflowJobs);
    expect(jobs).toHaveLength(1);
    expect((jobs[0].input as { snapshot: { revision: number } }).snapshot.revision).toBe(1);
    expect((await testDb.select().from(schema.videoGeneration))[0]).toMatchObject({ projectVersionId: input.versionId, sceneId: null, prompt: preview.snapshot.prompt, duration: 30 });
    expect((await testDb.select().from(schema.sceneVersions))[0].generatedVideoUrl).toBeNull();
    await expect(readScriptVideoJob(randomUUID(), input.projectId, result.generationId)).rejects.toThrow("SCRIPT_NOT_FOUND");
  });
  it("does not call the provider twice after unknown network failure and allows safe retrieval", async () => {
    const input = await fixture(); const preview = await previewScriptVideo(input);
    vi.mocked(createProviderVideo).mockRejectedValue(new Error("network interrupted"));
    const result = await submitScriptVideo(userId, input.projectId, preview.token);
    expect(result).toMatchObject({ stage: "unknown_submission", providerTaskId: null });
    expect((await submitScriptVideo(userId, input.projectId, preview.token)).stage).toBe("unknown_submission");
    expect(createProviderVideo).toHaveBeenCalledTimes(1);
    expect(await testDb.select().from(schema.videoGeneration)).toHaveLength(0);
  });
  it("blocks missing KIE credentials and rejected prompts without a paid call", async () => {
    const input = await fixture(); const preview = await previewScriptVideo(input);
    vi.mocked(getUserCredential).mockResolvedValue(null);
    await expect(submitScriptVideo(userId, input.projectId, preview.token)).rejects.toThrow("SCRIPT_VIDEO_KIE_KEY_REQUIRED");
    vi.mocked(getUserCredential).mockResolvedValue({ provider: "kie", apiKey: "own-key" });
    vi.mocked(assertPromptAllowed).mockRejectedValue(new Error("review required"));
    expect((await submitScriptVideo(userId, input.projectId, preview.token)).status).toBe("failed");
    expect(createProviderVideo).not.toHaveBeenCalled();
    expect(getUserCredential).toHaveBeenCalledWith(userId, "kie");
  });
  it("repairs history from a saved external ID without another supplier request", async () => {
    const input = await fixture(); const content = (await readFullVideoScript(userId, input.projectId, input.versionId, false)).content;
    const { snapshot } = signScriptVideoPreview({ ...input, content });
    await testDb.insert(schema.workflowJobs).values({ id: snapshot.generationId, projectId: input.projectId, type: "GENERATE_VIDEO", status: "processing", externalTaskId: "recovered-task", input: { kind: "full_script_video", snapshot, keyFingerprint: "fingerprint" } });
    await readScriptVideoJob(userId, input.projectId, snapshot.generationId);
    await readScriptVideoJob(userId, input.projectId, snapshot.generationId);
    expect(await testDb.select().from(schema.videoGeneration)).toHaveLength(1);
    expect(createProviderVideo).not.toHaveBeenCalled();
    const [job] = await testDb.select().from(schema.workflowJobs).where(eq(schema.workflowJobs.id, snapshot.generationId));
    expect((job.input as { snapshot: { scriptRevisionId: string } }).snapshot.scriptRevisionId).toBe(`${input.versionId}:1`);
  });
  it("allows full preview but blocks a prompt beyond the mandatory review limit before any job or supplier call", async () => {
    const input = await fixture();
    const preview = await previewScriptVideo({ ...input, editedPrompt: "Safe scene. ".repeat(1000) });
    expect(preview.snapshot.prompt.length).toBeGreaterThan(10000);
    await expect(submitScriptVideo(userId, input.projectId, preview.token)).rejects.toThrow("SCRIPT_VIDEO_REVIEW_LIMIT");
    expect(await testDb.select().from(schema.workflowJobs)).toHaveLength(0);
    expect(createProviderVideo).not.toHaveBeenCalled();
  });
  it("never submits twice while the first provider request is still in flight", async () => {
    const input = await fixture(); const preview = await previewScriptVideo(input);
    let finish!: (value: { taskId: string; raw: unknown }) => void;
    vi.mocked(createProviderVideo).mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const pending = submitScriptVideo(userId, input.projectId, preview.token);
    await vi.waitFor(() => expect(createProviderVideo).toHaveBeenCalledTimes(1));
    const second = await submitScriptVideo(userId, input.projectId, preview.token);
    expect(second.providerTaskId).toBeNull();
    expect(second.stage).toBe("submitting");
    finish({ taskId: "single-task", raw: {} });
    expect((await pending).providerTaskId).toBe("single-task");
    expect(createProviderVideo).toHaveBeenCalledTimes(1);
  });
  async function fund() {
    await testDb.transaction(tx => grantCommercialPurchase(tx as unknown as Parameters<typeof grantCommercialPurchase>[0], { userId, orderId: randomUUID(), packageId: "v6_volume_1500", credits: 1500, rewrites: 150 }));
  }
  const wallet = async () => (await testDb.select().from(schema.commercialWallets))[0];
  it.each(["success", "fail", "review"] as const)("settles a platform script %s through the commercial wallet and delivery gate", async outcome => {
    await fund();
    vi.mocked(getUserCredential).mockResolvedValue(null);
    const input = await fixture();
    const preview = await previewScriptVideo({ ...input, payer: "platform" });
    expect(preview.snapshot.billing).toMatchObject({ payer: "platform", credits: 716 });
    expect(preview.canGenerate).toBe(true);
    expect((await wallet()).heldCredits).toBe(0);
    const job = await submitScriptVideo(userId, input.projectId, preview.token);
    expect(job).toMatchObject({ commercialTaskId: preview.snapshot.generationId, stage: "queued" });
    await submitScriptVideo(userId, input.projectId, preview.token);
    expect((await testDb.select().from(schema.commercialTasks))[0].input).toMatchObject({costEstimate:{microUsd:9450000,fixedCnyPerUsd:7,perOutputOverheadMicroCny:150000}});
    expect(await wallet()).toMatchObject({ credits: 784, heldCredits: 716 });
    vi.mocked(reconcileVideoDelivery).mockResolvedValue(outcome === "review" ? { status: "review", stage: "reviewing_output" } as Awaited<ReturnType<typeof reconcileVideoDelivery>> : { status: "success", videoUrl: "https://example.com/approved.mp4" } as Awaited<ReturnType<typeof reconcileVideoDelivery>>);
    const transport = vi.fn().mockResolvedValueOnce(Response.json({code:200,data:{taskId:"platform-long"}})).mockResolvedValueOnce(Response.json({code:200,data:{taskId:"platform-long",state:outcome === "fail" ? "fail" : "success",resultJson:JSON.stringify({resultUrls:["https://example.com/raw.mp4"]})}}));
    vi.stubGlobal("fetch", transport);
    await runCommercialTask(job.generationId); await runCommercialTask(job.generationId);
    expect(transport.mock.calls[0][1].headers.Authorization).toBe("Bearer platform-script-key");
    expect(JSON.parse(transport.mock.calls[0][1].body)).toMatchObject({model:"bytedance/seedance-2-5",input:{duration:30,generate_audio:false,prompt:preview.snapshot.prompt}});
    const result = await readScriptVideoJob(userId, input.projectId, job.generationId);
    if(outcome === "success") {
      expect(result).toMatchObject({status:"completed",videoUrl:"https://example.com/approved.mp4",chargedCredits:716});
      await readScriptVideoJob(userId, input.projectId, job.generationId);
      expect(await wallet()).toMatchObject({credits:784,heldCredits:0});
    } else if(outcome === "fail") {
      expect(result).toMatchObject({status:"failed",chargedCredits:0});
      expect(await wallet()).toMatchObject({credits:1500,heldCredits:0});
    } else {
      expect(result).toMatchObject({stage:"review"}); expect(result).not.toHaveProperty("videoUrl", "https://example.com/raw.mp4");
      expect(await wallet()).toMatchObject({credits:784,heldCredits:716});
    }
    expect(transport).toHaveBeenCalledTimes(2);
    expect(createProviderVideo).not.toHaveBeenCalled();
  });
  it("preserves the reservation after an unknown platform submit and never resubmits it", async () => {
    await fund(); const input = await fixture(); const preview = await previewScriptVideo({...input,payer:"platform"});
    const job = await submitScriptVideo(userId,input.projectId,preview.token);
    const transport = vi.fn().mockRejectedValue(new Error("network interrupted")); vi.stubGlobal("fetch",transport);
    await runCommercialTask(job.generationId); await runCommercialTask(job.generationId);
    await submitScriptVideo(userId,input.projectId,preview.token);
    expect((await readScriptVideoJob(userId,input.projectId,job.generationId)).stage).toBe("review");
    expect(transport).toHaveBeenCalledTimes(1); expect(await wallet()).toMatchObject({heldCredits:716});
  });
  it("enforces balance, platform availability, ownership and immutable signed pricing", async () => {
    const input = await fixture(); const preview = await previewScriptVideo({...input,payer:"platform"});
    await expect(submitScriptVideo(userId,input.projectId,preview.token)).rejects.toThrow("INSUFFICIENT_COMMERCIAL_BALANCE");
    await fund();
    await expect(submitScriptVideo(randomUUID(),input.projectId,preview.token)).rejects.toThrow("SCRIPT_VIDEO_INVALID_PREVIEW");
    const tampered = Buffer.from(JSON.stringify({...preview.snapshot,billing:{payer:"platform",credits:1,pricingVersion:"fake"}})).toString("base64url")+"."+preview.token.split(".")[1];
    await expect(submitScriptVideo(userId,input.projectId,tampered)).rejects.toThrow("SCRIPT_VIDEO_INVALID_PREVIEW");
    vi.stubEnv("COMMERCIAL_CONSUMPTION_ENABLED","false");
    expect((await previewScriptVideo({...input,payer:"platform"})).canGenerate).toBe(false);
    await expect(submitScriptVideo(userId,input.projectId,preview.token)).rejects.toThrow("COMMERCIAL_NOT_ENABLED");
    expect(createProviderVideo).not.toHaveBeenCalled();
  });

  it("releases a queued platform reservation if its platform key changed before dispatch", async () => {
    await fund(); const input=await fixture(); const preview=await previewScriptVideo({...input,payer:"platform"});
    const job=await submitScriptVideo(userId,input.projectId,preview.token);
    vi.stubEnv("KIE_AI_API_KEY","rotated-platform-key");
    const transport=vi.fn(); vi.stubGlobal("fetch",transport);
    await runCommercialTask(job.generationId);
    expect(await readScriptVideoJob(userId,input.projectId,job.generationId)).toMatchObject({status:"failed",chargedCredits:0,failureCode:"KIE_KEY_CHANGED"});
    expect(await wallet()).toMatchObject({credits:1500,heldCredits:0}); expect(transport).not.toHaveBeenCalled();
    expect(getUserCredential).not.toHaveBeenCalled();
  });
  it("limits paid tasks to two per project and does not reserve a third quote", async () => {
    await fund(); const input=await fixture();
    for(let i=0;i<2;i++) { const preview=await previewScriptVideo({...input,payer:"platform"}); await submitScriptVideo(userId,input.projectId,preview.token); }
    const third=await previewScriptVideo({...input,payer:"platform",settings:{...settings,resolution:"480p"}});
    await expect(submitScriptVideo(userId,input.projectId,third.token)).rejects.toThrow("SCRIPT_VIDEO_CONCURRENCY_LIMIT");
    expect(await wallet()).toMatchObject({credits:68,heldCredits:1432});
    expect(await testDb.select().from(schema.commercialTasks)).toHaveLength(2);
  });

});
