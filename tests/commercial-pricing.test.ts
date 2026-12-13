import { describe, expect, it } from "vitest";
import { COMMERCIAL_PACKAGES, quoteAnalysis, settleAnalysis, retryAnalysisCredits, splitCredits, estimateGeneration, type AnalysisPriceInput } from "@/lib/billing/pricing-v6";

function analysis(seconds: number, count: number, model: "flash" | "pro" = "flash"): AnalysisPriceInput {
  return { payer: "platform", model, sourceDurationUs: seconds * 1e6, automaticSplit: true, paidSplitReusable: false,
    scenes: Array.from({ length: count }, (_, index) => ({ id: String(index), startUs: index * seconds * 1e6 / count, endUs: (index + 1) * seconds * 1e6 / count })) };
}

describe("V6 commercial pricing", () => {
  it("quotes Astra separately and settles only successful scenes cumulatively", () => {
    const input: AnalysisPriceInput = { ...analysis(30, 3), model: "astra" };
    expect(quoteAnalysis(input)).toMatchObject({ version: "2026-12-13-astra-v1", credits: 140, splitCredits: 5, analysisCredits: 135 });
    expect(settleAnalysis(input, [], true)).toBe(0);
    expect(settleAnalysis(input, ["0"], true)).toBe(50);
    expect(retryAnalysisCredits(input, ["0"], ["0", "1"])).toBe(45);
    expect(settleAnalysis({ ...input, payer: "byok_split" }, ["0"], true)).toBe(5);
    expect(quoteAnalysis({ ...analysis(10, 1), model: "astra", automaticSplit: false }).credits).toBe(45);
    expect(quoteAnalysis({ ...analysis(10, 1), model: "astra", automaticSplit: false, payer: "byok" }).credits).toBe(0);
    expect(quoteAnalysis(analysis(10, 1)).version).toBe("2026-09-14-v6");
  });

  it("keeps approved packages distinct from historical credits", () => {
    expect(COMMERCIAL_PACKAGES.map((pack) => [pack.priceCents, pack.credits, pack.rewrites])).toEqual([[3490, 200, 20], [8990, 650, 60], [19900, 1500, 150]]);
    expect(COMMERCIAL_PACKAGES.map((pack) => pack.linkImports)).toEqual([12, 30, 61]);
    expect(COMMERCIAL_PACKAGES.every((pack) => pack.id.startsWith("v6_"))).toBe(true);
    expect(COMMERCIAL_PACKAGES.every((pack) => !pack.checkoutEnabled)).toBe(true);
  });
  it.each([[1, 1], [6_000_000, 1], [6_000_001, 2], [15_000_000, 3], [30_000_000, 5], [30_000_001, 6], [40_000_000, 7], [60_000_000, 10]])("split duration %i costs %i", (duration, expected) => {
    expect(splitCredits(duration)).toBe(expected);
  });
  it.each([0, -1, NaN, Infinity, .1, Number.MAX_SAFE_INTEGER + 1])("rejects invalid duration %s", (duration) => {
    expect(() => splitCredits(duration)).toThrow();
  });
  it.each([[2, 1, 3, 4], [10, 1, 7, 9], [30, 10, 27, 40], [40, 20, 43, 67], [60, 20, 54, 80], [60, 6, 40, 52]])("quotes %is/%i scenes", (seconds, count, flash, pro) => {
    expect(quoteAnalysis(analysis(seconds, count)).credits).toBe(flash);
    expect(quoteAnalysis(analysis(seconds, count, "pro")).credits).toBe(pro);
  });
  it("charges only selected analysis duration while retaining the full split fee", () => {
    const input = analysis(60, 5);
    input.scenes = Array.from({ length: 5 }, (_, index) => ({ id: String(index), startUs: index * 2e6, endUs: (index + 1) * 2e6 }));
    expect(quoteAnalysis(input).credits).toBe(19);
    expect(quoteAnalysis({ ...input, model: "pro" }).credits).toBe(25);
    expect(quoteAnalysis({ ...input, paidSplitReusable: true }).credits).toBe(9);
  });
  it("excludes blank gaps from analysis duration without compressing scene timestamps", () => {
    const input = { ...analysis(12, 2), scenes: [{ id: "0", startUs: 2_000_000, endUs: 2_500_000 }, { id: "1", startUs: 9_000_000, endUs: 9_500_000 }] };
    const compact = { ...input, scenes: [{ id: "0", startUs: 0, endUs: 500_000 }, { id: "1", startUs: 500_000, endUs: 1_000_000 }] };
    expect(quoteAnalysis(input)).toEqual(quoteAnalysis(compact));
    expect(quoteAnalysis(input).splitCredits).toBe(2);
    expect(settleAnalysis(input, ["0", "1"], true)).toBe(quoteAnalysis(input).credits);
    expect(input.scenes[1].startUs).toBe(9_000_000);
  });
  it("does not round each short scene separately", () => {
    const input = analysis(2, 2);
    expect(quoteAnalysis(input).credits).toBe(4);
    const first = settleAnalysis(input, ["0"], true);
    expect(first).toBe(3);
    expect(retryAnalysisCredits(input, ["0"], ["0", "1"])).toBe(1);
  });
  it("settles only successful scenes and refunds an entirely failed platform batch", () => {
    const input = analysis(60, 20);
    const ids = input.scenes.slice(0, 10).map((scene) => scene.id);
    expect(settleAnalysis(input, ids, true)).toBe(32);
    expect(settleAnalysis({ ...input, model: "pro" }, ids, true)).toBe(45);
    expect(settleAnalysis(input, [], true)).toBe(0);
    expect(settleAnalysis({ ...input, payer: "byok_split" }, [], true)).toBe(10);
    expect(settleAnalysis({ ...input, payer: "byok_split" }, [], false)).toBe(0);
  });
  it("quotes manual upload and explicit BYOK correctly", () => {
    const input = { ...analysis(2, 1), automaticSplit: false };
    expect(quoteAnalysis(input).credits).toBe(2);
    expect(quoteAnalysis({ ...input, model: "pro" }).credits).toBe(3);
    expect(quoteAnalysis({ ...input, payer: "byok" }).credits).toBe(0);
    expect(() => quoteAnalysis({ ...input, payer: "byok", automaticSplit: true })).toThrow();
  });
  it("prices long videos and more than twenty shots without changing rates", () => {
    expect(quoteAnalysis(analysis(90, 30)).credits).toBe(81);
    expect(quoteAnalysis(analysis(90, 30, "pro")).credits).toBe(120);
    const input = analysis(600, 100);
    expect(quoteAnalysis(input).credits).toBe(440);
    expect(quoteAnalysis({ ...input, model: "pro" }).credits).toBe(600);
    const selected = { ...input, scenes: input.scenes.slice(0, 5) };
    expect(quoteAnalysis(selected).credits).toBe(117);
    expect(settleAnalysis(input, selected.scenes.map(s => s.id), true)).toBe(117);
    expect(quoteAnalysis({ ...input, payer: "byok_split" }).credits).toBe(100);
    expect(quoteAnalysis({ ...analysis(600, 1), automaticSplit: false }).credits).toBe(241);
    expect(quoteAnalysis({ ...analysis(600, 1), automaticSplit: false, payer: "byok" }).credits).toBe(0);
  });
  it("rejects empty, duplicate, overlapping and out-of-bounds scenes", () => {
    const input = analysis(2, 1);
    for (const scenes of [[], [input.scenes[0], input.scenes[0]], [{ id: "x", startUs: 0, endUs: 3e6 }], [{ id: "x", startUs: -1, endUs: 1e6 }]]) {
      expect(() => quoteAnalysis({ ...input, scenes })).toThrow();
    }
    expect(() => settleAnalysis(input, ["missing"], true)).toThrow();
    expect(() => settleAnalysis(input, ["0", "0"], true)).toThrow();
    expect(() => settleAnalysis(input, ["0"], false)).toThrow();
    expect(() => retryAnalysisCredits(input, ["0"], [])).toThrow();
  });
  it.each([
    ["grok-imagine/text-to-video", "720p", 6, false, 12],
    ["grok-imagine/text-to-video", "720p", 10, false, 19],
    ["bytedance/seedance-2-mini", "480p", 5, false, 9],
    ["bytedance/seedance-2-mini", "720p", 10, false, 33],
    ["wan/2-6-text-to-video", "720p", 5, false, 29],
    ["kling-2.6/text-to-video", "1080p", 10, true, 85],
    ["kling-3.0/video", "1080p", 5, true, 53],
    ["bytedance/seedance-2-fast", "720p", 5, true, 49],
    ["bytedance/seedance-2", "1080p", 10, true, 387],
    ["wan/2-6-image-to-video", "1080p", 5, false, 42],
    ["bytedance/seedance-2-fast", "720p", 7, false, 68],
  ] as const)("estimates %s %s %is", (modelId, resolution, durationSeconds, audio, expected) => {
    const quote = estimateGeneration({ modelId, resolution, durationSeconds, audio });
    expect(quote).toMatchObject({ credits: expected, adapterVerified: false, version: "2026-12-06-generation-v6" });
    const budgetMicroCny = BigInt(quote.microUsd) * 7n + 150000n;
    for (const pack of COMMERCIAL_PACKAGES) {
      expect(BigInt(quote.credits) * BigInt(pack.priceCents) * 10000n >= budgetMicroCny * BigInt(pack.credits)).toBe(true);
    }
    const cheapest = { priceCents: 13900, credits: 1500 };
    expect(BigInt(quote.credits - 1) * BigInt(cheapest.priceCents) * 10000n < budgetMicroCny * BigInt(cheapest.credits)).toBe(true);
  });
  it("includes reference video duration and rejects unpriced combinations", () => {
    expect(estimateGeneration({ modelId: "bytedance/seedance-2-fast", resolution: "720p", durationSeconds: 10, audio: true, referenceVideoSeconds: 5 }).credits).toBe(87);
    for (const modelId of ["veo3_fast", "sora-2/text-to-video", "unknown"]) {
      expect(() => estimateGeneration({ modelId, resolution: "720p", durationSeconds: 10, audio: false })).toThrow("MODEL_PRICE_UNVERIFIED");
    }
    expect(() => estimateGeneration({ modelId: "bytedance/seedance-2-fast", resolution: "1080p", durationSeconds: 10, audio: true })).toThrow();
  });
  it("bills output-only video editing separately from Seedance input-plus-output", () => {
    expect(estimateGeneration({ modelId: "wan/2-7-videoedit", resolution: "720p", durationSeconds: 5, referenceVideoSeconds: 5, audio: false })).toMatchObject({ credits: 32, microUsd: 400000 });
    expect(estimateGeneration({ modelId: "wan/2-7-videoedit", resolution: "1080p", durationSeconds: 5, referenceVideoSeconds: 5, audio: false }).credits).toBe(47);
    expect(estimateGeneration({ modelId: "happyhorse/video-edit", resolution: "720p", durationSeconds: 5, referenceVideoSeconds: 5, audio: false }).credits).toBe(55);
    expect(estimateGeneration({ modelId: "kling-3.0-omni/transformation", resolution: "720p", durationSeconds: 5, referenceVideoSeconds: 5, audio: false })).toMatchObject({ microUsd: 500000, credits: 40 });
    expect(() => estimateGeneration({ modelId: "wan/2-7-videoedit", resolution: "720p", durationSeconds: 12, referenceVideoSeconds: 12, audio: false })).toThrow();
  });
});

for (const [resolution, credits, microUsd] of [["480p",319,4200000],["720p",716,9450000],["1080p",1792,23700000]] as const) {
  it(`quotes Seedance 2.5 30s ${resolution} using verified text-only rates`, () => {
    for (const audio of [false,true]) expect(estimateGeneration({modelId:"bytedance/seedance-2-5",resolution,durationSeconds:30,audio})).toMatchObject({credits,microUsd});
    expect(() => estimateGeneration({modelId:"bytedance/seedance-2-5",resolution,durationSeconds:31,audio:false})).toThrow("MODEL_PRICE_UNVERIFIED");
    expect(() => estimateGeneration({modelId:"bytedance/seedance-2-5",resolution,durationSeconds:30,audio:false,referenceVideoSeconds:5})).toThrow("MODEL_PRICE_UNVERIFIED");
  });
}
