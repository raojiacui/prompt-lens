import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as schema from "@/lib/db/schema";

const isolated = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@/lib/db", async () => ({ ...await import("@/lib/db/schema"), get db() { return isolated.db; } }));
vi.mock("@/lib/safety/moderation-controls", () => ({ appendModerationRecord: vi.fn(async () => {}) }));
vi.mock("@/lib/safety/video-output-moderation", () => ({
  requiresVideoOutputModeration: () => true, moderateVideoOutput: vi.fn(), pollVideoOutputModeration: vi.fn(), removeStagedModerationVideo: vi.fn(async () => {}),
}));
vi.mock("@/lib/billing/platform-access", () => ({ getPlatformKieApiKey: () => "fixture-key" }));
vi.mock("@/lib/reference-video/kie-veo", () => ({ getKieVeoGenerationStatus: vi.fn() }));
import { reconcileVideoDelivery, publicVideoRecord } from "@/lib/safety/video-output-delivery";
import { moderateVideoOutput, pollVideoOutputModeration, removeStagedModerationVideo } from "@/lib/safety/video-output-moderation";
import { reconcileCommercialGeneration } from "@/lib/billing/commercial-generation";
import { generationKeyFingerprint } from "@/lib/billing/generation-key";
import { getKieVeoGenerationStatus } from "@/lib/reference-video/kie-veo";

const client = new PGlite();
const database = drizzle(client, { schema });
isolated.db = database;
const userId = randomUUID();
let now = Date.now();
const success = { state: "success", videoUrl: "https://fixture.example/private.mp4" };
const transient = { state: "unavailable" as const, provider: "google_video_intelligence" as const, code: "provider_error" as const,
  failure: { stage: "submit" as const, httpStatus: 503, reason: "PROVIDER_MESSAGE_REDACTED", retryable: true } };
const load = async () => (await database.select().from(schema.videoGeneration))[0];
const review = (row: Awaited<ReturnType<typeof load>>) => (row.rawResponse as { outputReview: Record<string, unknown> }).outputReview;

beforeAll(async () => {
  await client.exec('CREATE TABLE "user" (id uuid PRIMARY KEY);');
  for (const file of ["0005_v2_workflow.sql", "0002_video_generation.sql", "0006_generation_workflow_links.sql", "0012_commercial_tasks.sql"])
    await client.exec(readFileSync(`drizzle/${file}`, "utf8"));
  await client.query('INSERT INTO "user" VALUES ($1)', [userId]);
});
beforeEach(async () => {
  vi.restoreAllMocks(); vi.clearAllMocks();
  now = Date.now(); vi.spyOn(Date, "now").mockImplementation(() => now);
  await client.exec("TRUNCATE video_generation, commercial_tasks");
  await database.insert(schema.videoGeneration).values({ userId, taskId: "provider-task", prompt: "fixture" });
  vi.mocked(moderateVideoOutput).mockReset().mockResolvedValue(transient);
  vi.mocked(pollVideoOutputModeration).mockReset();
});
afterAll(async () => { vi.restoreAllMocks(); await client.close(); });

describe("durable output moderation state", () => {
  it("stops permanent failures immediately and withholds the video", async () => {
    vi.mocked(moderateVideoOutput).mockResolvedValue({ ...transient, failure: { ...transient.failure, httpStatus: 403, retryable: false } });
    expect((await reconcileVideoDelivery(await load(), success)).status).toBe("review");
    expect(await load()).toMatchObject({ status: "review", videoUrl: null });
    now += 86400000;
    await reconcileVideoDelivery(await load(), success);
    expect(moderateVideoOutput).toHaveBeenCalledTimes(1);
    expect(publicVideoRecord(await load()).videoUrl).toBeNull();
  });
  it("uses 1/5/15 minute retries and holds after exactly three retries", async () => {
    for (const [index, delay] of [60000, 300000, 900000].entries()) {
      expect((await reconcileVideoDelivery(await load(), success)).status).toBe("generating");
      expect(review(await load())).toMatchObject({ state: "unavailable", retryCount: index, retryAfter: now + delay });
      await reconcileVideoDelivery(await load(), success);
      expect(moderateVideoOutput).toHaveBeenCalledTimes(index + 1);
      now += delay;
    }
    expect((await reconcileVideoDelivery(await load(), success)).status).toBe("review");
    expect(review(await load())).toMatchObject({ state: "review", retryCount: 3 });
    now += 86400000;
    await reconcileVideoDelivery(await load(), success);
    expect(moderateVideoOutput).toHaveBeenCalledTimes(4);
  });
  it("claims concurrent submits once and rejects stale snapshots after failure", async () => {
    const snapshot = await load();
    await Promise.all([reconcileVideoDelivery(snapshot, success), reconcileVideoDelivery(snapshot, success)]);
    now += 60000;
    await reconcileVideoDelivery(snapshot, success);
    expect(moderateVideoOutput).toHaveBeenCalledTimes(1);
    await reconcileVideoDelivery(await load(), success);
    expect(moderateVideoOutput).toHaveBeenCalledTimes(2);
  });
  it("polls concurrently once, preserves the operation on transient failure, and then approves", async () => {
    vi.mocked(moderateVideoOutput).mockResolvedValue({ state: "checking", provider: "google_video_intelligence", operationName: "operations/123" });
    await reconcileVideoDelivery(await load(), success);
    now += 60000;
    vi.mocked(pollVideoOutputModeration).mockResolvedValue({ ...transient, operationName: "operations/123" });
    const snapshot = await load();
    await Promise.all([reconcileVideoDelivery(snapshot, success), reconcileVideoDelivery(snapshot, success)]);
    expect(pollVideoOutputModeration).toHaveBeenCalledTimes(1);
    now += 60000;
    vi.mocked(pollVideoOutputModeration).mockResolvedValue({ state: "approved", provider: "google_video_intelligence", operationName: "operations/123" });
    expect(await reconcileVideoDelivery(await load(), success)).toMatchObject({ status: "success", videoUrl: success.videoUrl });
    expect(moderateVideoOutput).toHaveBeenCalledTimes(1);
    expect(publicVideoRecord(await load()).videoUrl).toBe(success.videoUrl);
  });
  it("sends a crashed submitter to manual review without submitting again", async () => {
    await database.update(schema.videoGeneration).set({ rawResponse: { outputReview: { state: "checking", startedAt: now - 6 * 60000 } } });
    expect((await reconcileVideoDelivery(await load(), success)).status).toBe("review");
    expect(moderateVideoOutput).not.toHaveBeenCalled();
  });
  it("keeps staged video for transient retries and cleans it at terminal review", async () => {
    const stagedObject = "test-bucket/prompt-lens-test-output-review/123.mp4";
    vi.mocked(moderateVideoOutput).mockResolvedValue({ ...transient, stagedObject });
    await reconcileVideoDelivery(await load(), success);
    expect(removeStagedModerationVideo).not.toHaveBeenCalled();
    now += 60000;
    vi.mocked(moderateVideoOutput).mockResolvedValue({ ...transient, failure: { ...transient.failure, retryable: false } });
    await reconcileVideoDelivery(await load(), success);
    expect(moderateVideoOutput).toHaveBeenLastCalledWith(success.videoUrl, fetch, expect.objectContaining({ stagedObject }));
    expect(removeStagedModerationVideo).toHaveBeenCalledWith(stagedObject, fetch, expect.any(Object));
  });
  it("propagates backoff to commercial scheduling and excludes terminal reviews", async () => {
    const [task] = await database.insert(schema.commercialTasks).values({ userId, kind: "generation", state: "running", providerTaskId: "provider-task", expiresAt: new Date(now + 600000),
      input: { keyFingerprint: generationKeyFingerprint("fixture-key"), payload: { model: "wan/2-6-text-to-video", input: {} } } }).returning();
    vi.mocked(getKieVeoGenerationStatus).mockResolvedValue({ ...success, taskId: "provider-task", raw: {} });
    await Promise.all([reconcileCommercialGeneration(task.id), reconcileCommercialGeneration(task.id)]);
    const current = async () => (await database.select().from(schema.commercialTasks).where(eq(schema.commercialTasks.id, task.id)))[0];
    expect((await current()).result).toMatchObject({ queryAfter: now + 60000 });
    await reconcileCommercialGeneration(task.id);
    expect(getKieVeoGenerationStatus).toHaveBeenCalledTimes(1);
    now += 60001;
    vi.mocked(moderateVideoOutput).mockResolvedValue({ ...transient, failure: { ...transient.failure, retryable: false } });
    await reconcileCommercialGeneration(task.id);
    expect(await current()).toMatchObject({ state: "review", result: expect.objectContaining({ code: "OUTPUT_REVIEW_REQUIRED" }) });
    now += 86400000;
    await reconcileCommercialGeneration(task.id);
    expect(getKieVeoGenerationStatus).toHaveBeenCalledTimes(2);
  });
});
