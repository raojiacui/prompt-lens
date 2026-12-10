/**
 * Live HiAPI smoke test (paid, opt-in). Skipped unless HIAPI_LIVE_TEST=1.
 *   HIAPI_LIVE_TEST=1 HIAPI_API_KEY=<key> [HIAPI_LIVE_REPORT=/tmp/report.json] [HIAPI_LIVE_CASES=<regex>] npx vitest run tests/hiapi-live.test.ts
 * HIAPI_LIVE_CASES limits which generation cases run (their input images/videos still run).
 * HIAPI_LIVE_REFERENCE_VIDEO_URL reuses an earlier HiAPI video result as the reference video.
 * Each registered model runs once with its cheapest options (about US$5 in total).
 * The Key is read from the environment only and never printed or written to the report.
 */
import { writeFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { buildHiapiVideoTask } from "@/lib/ai/adapters/hiapi-video";
import { buildHiapiImageTask, type HiapiImageRequest } from "@/lib/ai/adapters/hiapi-image";
import { hiapiOutputHosts } from "@/lib/ai/hiapi-media";
import { getHiapiTask, HiapiRequestError, listHiapiModels, requestHiapiChat, submitHiapiTask, type HiapiTask } from "@/lib/ai/hiapi-client";
import type { KieVideoGenerationRequest } from "@/lib/reference-video/kie-veo";

vi.mock("@/lib/db", async () => ({ ...await import("@/lib/db/schema"), db: {} }));

const live = process.env.HIAPI_LIVE_TEST === "1" && Boolean(process.env.HIAPI_API_KEY);
const key = process.env.HIAPI_API_KEY || "";
type Row = { case: string; model: string; taskId?: string; seconds?: number; state: string; output?: string; outputType?: string; errorCode?: string };
const rows: Row[] = [];
const only = process.env.HIAPI_LIVE_CASES ? new RegExp(process.env.HIAPI_LIVE_CASES) : null;
const want = (...names: string[]) => !only || names.some(name => only.test(name));
const skipped = { output: undefined } as Row;
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function run(name: string, task: { model: string; input: Record<string, unknown> }) {
  const startedAt = Date.now();
  const row: Row = { case: name, model: task.model, state: "submitting" };
  rows.push(row);
  try {
    const { taskId } = await submitHiapiTask(key, task.model, task.input);
    row.taskId = taskId;
    let latest: HiapiTask | undefined;
    let failures = 0;
    do {
      await wait(8_000);
      // A dropped status request is not a task failure: retry a few times like a polling client would.
      try { latest = await getHiapiTask(key, taskId); failures = 0; }
      catch (error) { if (++failures >= 5) throw error; continue; }
    } while (!latest || (latest.state === "queued" || latest.state === "processing") && Date.now() - startedAt < 25 * 60_000);
    row.state = latest.state; row.seconds = Math.round((Date.now() - startedAt) / 1000);
    row.output = latest.outputs[0]?.url; row.errorCode = latest.errorCode;
    if (row.output) {
      // Same constraints as persistHiapiOutput: HiAPI's result host, no redirects.
      if (!hiapiOutputHosts().includes(new URL(row.output).hostname)) throw new Error("unexpected output host");
      const response = await fetch(row.output, { redirect: "error" });
      row.outputType = response.headers.get("content-type") || "";
      await response.body?.cancel();
    }
  } catch (error) {
    row.state = "error"; row.errorCode = error instanceof HiapiRequestError ? error.kind : "unexpected";
  }
  return row;
}
const video = (name: string, input: KieVideoGenerationRequest, images: string[] = [], ref?: string, needed = false) =>
  needed || want(name) ? run(name, buildHiapiVideoTask(input, { images, video: ref })) : Promise.resolve(skipped);
const image = (name: string, input: HiapiImageRequest, images: string[] = [], needed = false) =>
  needed || want(name) ? run(name, buildHiapiImageTask(input, images)) : Promise.resolve(skipped);

describe.skipIf(!live)("HiAPI live", () => {
  it("validates Keys and reports errors with stable kinds", async () => {
    expect((await listHiapiModels(key, { refresh: true })).length).toBeGreaterThan(0);
    await expect(listHiapiModels("sk-invalid-promptlens-test-0000", { refresh: true })).rejects.toMatchObject({ kind: "invalid_key" });
    await expect(submitHiapiTask(key, "kling-4.0-flash/text-to-video", { prompt: "x", duration: 99 })).rejects.toMatchObject({ kind: "invalid_request" });
    await expect(submitHiapiTask(key, "no-such-model", { prompt: "x" })).rejects.toMatchObject({ kind: "model_unavailable" });
    await expect(getHiapiTask(key, "tk-hiapi-does-not-exist")).rejects.toMatchObject({ kind: "task_not_found" });
  }, 120_000);

  it("answers chat requests for the mapped analysis models", async () => {
    for (const modelId of ["deepseek-v4-1-flash", "gemini-3-6-flash-openai"]) {
      expect(await requestHiapiChat({ apiKey: key, modelId, messages: [{ role: "user", content: "Reply with the single word OK." }] })).toMatch(/ok/i);
    }
  }, 300_000);

  it("generates with every registered image and video model", async () => {
    const prompt = "A small orange cat sitting on a wooden windowsill, soft morning light";
    const [seed, gptSeed] = await Promise.all([
      image("nano-banana-2 t2i", { model: "hiapi-nano-banana-2", prompt, aspectRatio: "16:9", resolution: "1K" }, [], true),
      image("gpt-image-2 t2i", { model: "hiapi-gpt-image-2", prompt, aspectRatio: "16:9", resolution: "1K" }, [], want("kling-4.0-flash reference images")),
      image("seedream-5.5 t2i", { model: "hiapi-seedream-5-5", prompt, aspectRatio: "16:9", resolution: "1K" }),
      video("veo-3.1-lite t2v", { model: "hiapi-veo-3-1-lite", prompt, duration: 4, resolution: "720p", aspectRatio: "16:9" }),
      video("veo-3.1-fast t2v", { model: "hiapi-veo-3-1-fast", prompt, duration: 4, resolution: "720p", aspectRatio: "16:9" }),
      video("kling-4.0-flash t2v", { model: "hiapi-kling-4-flash", prompt, duration: 3, aspectRatio: "16:9" }),
      video("wan-3.0 t2v", { model: "hiapi-wan-3", prompt, duration: 2, resolution: "480p", aspectRatio: "16:9" }),
    ]);
    const firstFrame = seed.output!;
    const motion = "The cat slowly turns its head toward the camera";
    const [, , , , , , , , , seedanceText] = await Promise.all([
      image("gpt-image-2 i2i", { model: "hiapi-gpt-image-2", prompt: "Same cat, watercolor style", aspectRatio: "16:9" }, [firstFrame]),
      image("nano-banana-2 i2i", { model: "hiapi-nano-banana-2", prompt: "Same cat, watercolor style" }, [firstFrame]),
      image("seedream-5.5 i2i", { model: "hiapi-seedream-5-5", prompt: "Same cat, watercolor style", resolution: "1K" }, [firstFrame]),
      video("seedance-2.5 i2v", { model: "hiapi-seedance-2-5", prompt: motion, duration: 4 }, [firstFrame]),
      video("kling-4.0-flash i2v", { model: "hiapi-kling-4-flash", prompt: motion, duration: 3 }, [firstFrame]),
      video("kling-4.0-flash reference images", { model: "hiapi-kling-4-flash", prompt: "The cat in @Image1 walks past the window from @Image2", duration: 3, aspectRatio: "16:9" }, [firstFrame, gptSeed.output!]),
      video("veo-3.1-lite i2v", { model: "hiapi-veo-3-1-lite", prompt: motion, duration: 4 }, [firstFrame]),
      video("veo-3.1-fast i2v", { model: "hiapi-veo-3-1-fast", prompt: motion, duration: 4 }, [firstFrame]),
      video("wan-3.0 first frame", { model: "hiapi-wan-3", prompt: motion, duration: 2, resolution: "480p" }, [firstFrame]),
      video("seedance-2.5 t2v", { model: "hiapi-seedance-2-5", prompt, duration: 4, resolution: "720p", aspectRatio: "16:9" }, [], undefined, want("reference video") && !process.env.HIAPI_LIVE_REFERENCE_VIDEO_URL),
    ]);
    // Reference-video cases reuse the Seedance text-to-video output; without it they must not run as image-to-video.
    const referenceVideo = process.env.HIAPI_LIVE_REFERENCE_VIDEO_URL || seedanceText.output;
    if (want("reference video") && !referenceVideo) rows.push({ case: "reference video inputs", model: "-", state: "error", errorCode: "missing_reference_video" });
    if (referenceVideo) await Promise.all([
      video("seedance-2.5 reference video", { model: "hiapi-seedance-2-5", prompt: "Follow the camera movement of @video1 with the cat from @image1", duration: 4, resolution: "720p" }, [firstFrame], referenceVideo),
      video("wan-3.0 reference video", { model: "hiapi-wan-3", prompt: "Follow the camera movement of Video1", duration: 2, resolution: "480p" }, [], referenceVideo),
    ]);
    if (process.env.HIAPI_LIVE_REPORT) writeFileSync(process.env.HIAPI_LIVE_REPORT, JSON.stringify(rows, null, 2));
    console.table(rows.map(({ output: _output, ...row }) => row));
    expect(rows.filter(row => row.state !== "success")).toEqual([]);
  }, 60 * 60_000);
});
