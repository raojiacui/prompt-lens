import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { describe, expect, it, vi } from "vitest";
import { analyzeSceneBlueprint } from "@/lib/workflow/scene-analysis";
vi.mock("@/lib/byok/credentials", () => ({ getUserCredential: async () => null }));
describe.runIf(process.env.ASTRA_LIVE_TEST === "1")("Astra live synthetic frame analysis", () => {
  it.each(["kie", "infistar"] as const)("returns a real scene blueprint via %s", async provider => {
    const apiKey = provider === "kie" ? process.env.KIE_API_KEY || process.env.KIE_AI_API_KEY : process.env.INFISTAR_API_KEY;
    expect(Boolean(apiKey)).toBe(true);
    const ffmpeg = createRequire(import.meta.url)("@ffmpeg-installer/ffmpeg").path;
    const frames = ["red", "blue"].map(color => {
      const result = spawnSync(ffmpeg, ["-v", "error", "-f", "lavfi", "-i", `color=c=${color}:s=320x180`, "-frames:v", "1", "-f", "image2pipe", "-vcodec", "mjpeg", "pipe:1"]);
      expect(result.status).toBe(0);
      return `data:image/jpeg;base64,${result.stdout.toString("base64")}`;
    });
    const started = Date.now();
    const result = await analyzeSceneBlueprint({ userId: "synthetic-astra-smoke", modelMode: "manual", modelId: "analysis-gpt-6.3-astra", analysisProvider: provider, analysisApiKey: apiKey, analysisKeySource: "user", outputLanguage: "zh", scene: { sceneIndex: 1, startTime: 0, endTime: 3, duration: 3, keyframeUrls: frames }, context: { sceneCount: 1 } });
    expect(result.metadata).toMatchObject({ analysisProvider: provider, analysisModel: "gpt-6.3-astra" });
    expect(result.generationPrompt).toMatch(/红/);
    expect(result.generationPrompt).toMatch(/蓝/);
    expect(Object.keys(result.visual).length).toBeGreaterThan(0);
    console.info("Astra live scene passed", { provider, elapsedMs: Date.now() - started, promptLength: result.generationPrompt.length });
  }, 260_000);
});
