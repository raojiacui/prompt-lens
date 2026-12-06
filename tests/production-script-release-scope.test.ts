import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getModelById } from "@/lib/ai/model-registry";
import { estimateGeneration } from "@/lib/billing/pricing-v6";

describe("authorized script-only production release", () => {
  it("ships script editing endpoints without long-video submission endpoints or services", () => {
    expect(existsSync("app/api/workflow/projects/[id]/script/route.ts")).toBe(true);
    expect(existsSync("app/api/workflow/projects/[id]/script/rewrite/route.ts")).toBe(true);
    for (const path of ["app/api/workflow/projects/[id]/script/video/route.ts", "components/workflow/script-video-panel.tsx", "components/workflow/use-script-video.ts", "lib/workflow/script-video-generation.ts", "lib/workflow/script-video-platform.ts", "lib/workflow/script-video-preview.ts", "lib/workflow/script-video-compiler.ts"]) expect(existsSync(path), path).toBe(false);
    const panel = readFileSync("components/workflow/full-video-script-panel.tsx", "utf8");
    expect(panel).not.toMatch(/ScriptVideoPanel|预览并生成长视频|Preview and generate video/);
  });
  it("does not enable the unapproved Seedance 2.5 model or its platform prices", () => {
    expect(getModelById("bytedance/seedance-2-5")).toBeUndefined();
    expect(() => estimateGeneration({ modelId: "bytedance/seedance-2-5", durationSeconds: 30, resolution: "720p", audio: false })).toThrow("MODEL_PRICE_UNVERIFIED");
  });
});
