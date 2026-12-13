// Price snapshots are immutable. Legacy credits must not use these rates.
export const PRICING_VERSION = "2026-09-14-v6";
export const COMMERCIAL_PACKAGES = [
  { id: "v6_trial_200", name: "体验包", priceCents: 3490, credits: 200, rewrites: 20, linkImports: 12, checkoutEnabled: false },
  { id: "v6_creator_650", name: "创作包", priceCents: 8990, credits: 650, rewrites: 60, linkImports: 30, checkoutEnabled: false },
  { id: "v6_volume_1500", name: "大容量包", priceCents: 19900, credits: 1500, rewrites: 150, linkImports: 61, checkoutEnabled: false },
] as const;

export const ASTRA_ANALYSIS_PRICING_VERSION = "2026-12-13-astra-v1";
export const ASTRA_ANALYSIS_SCENE_CREDITS = 40;
export type AnalysisModel = "flash" | "pro" | "astra";
export type BillingPayer = "platform" | "byok" | "byok_split";
export type SceneInterval = { id: string; startUs: number; endUs: number };
export type AnalysisPriceInput = {
  payer: BillingPayer;
  model: AnalysisModel;
  sourceDurationUs: number;
  automaticSplit: boolean;
  paidSplitReusable: boolean;
  scenes: readonly SceneInterval[];
};

function integer(value: number, minimum = 0) {
  if (!Number.isSafeInteger(value) || value < minimum) throw new Error("Invalid billing quantity");
  return value;
}

function ceilRatio(numerator: bigint, denominator: bigint) {
  return Number((numerator + denominator - 1n) / denominator);
}

export function splitCredits(durationUs: number) {
  return ceilRatio(BigInt(integer(durationUs, 1)), 6_000_000n);
}

function validateAnalysis(input: AnalysisPriceInput) {
  integer(input.sourceDurationUs, 1);
  if (!["platform", "byok", "byok_split"].includes(input.payer)) throw new Error("Invalid payer");
  if (!["flash", "pro", "astra"].includes(input.model)) throw new Error("Invalid analysis model");
  if (!input.scenes.length) throw new Error("Select at least one scene");
  if (input.payer === "byok" && input.automaticSplit) throw new Error("Automatic split requires paid service");
  if (input.payer === "byok_split" && !input.automaticSplit) throw new Error("Split payer requires automatic split");
  if (!input.automaticSplit && (input.scenes.length !== 1 || input.paidSplitReusable)) throw new Error("Invalid manual upload");
  const ids = new Set<string>();
  let end = 0;
  for (const scene of [...input.scenes].sort((a, b) => a.startUs - b.startUs)) {
    integer(scene.startUs);
    integer(scene.endUs, 1);
    if (!scene.id || ids.has(scene.id) || scene.startUs < end || scene.endUs <= scene.startUs || scene.endUs > input.sourceDurationUs) {
      throw new Error("Invalid or overlapping scene interval");
    }
    ids.add(scene.id);
    end = scene.endUs;
  }
  if (!input.automaticSplit && (input.scenes[0].startUs !== 0 || input.scenes[0].endUs !== input.sourceDurationUs)) {
    throw new Error("Manual upload must quote the complete file");
  }
}

/** Use only server-probed durations and server-owned paid asset records. */
export function quoteAnalysis(input: AnalysisPriceInput) {
  validateAnalysis(input);
  const split = input.automaticSplit && !input.paidSplitReusable ? splitCredits(input.sourceDurationUs) : 0;
  const durationUs = input.scenes.reduce((total, scene) => total + scene.endUs - scene.startUs, 0);
  const sceneFee = (input.model === "astra" ? ASTRA_ANALYSIS_SCENE_CREDITS : input.model === "flash" ? 1 : 2) * input.scenes.length;
  const durationFee = input.model === "flash"
    ? ceilRatio(2n * BigInt(durationUs), 5_000_000n)
    : ceilRatio(BigInt(durationUs), 2_000_000n);
  const analysis = input.payer === "platform" ? sceneFee + durationFee : 0;
  return { version: input.model === "astra" ? ASTRA_ANALYSIS_PRICING_VERSION : PRICING_VERSION, credits: split + analysis, splitCredits: split, analysisCredits: analysis, durationUs, sceneCount: input.scenes.length };
}

/** Cumulative settlement prevents per-scene rounding and repeat split charges on retry. */
export function settleAnalysis(input: AnalysisPriceInput, successfulIds: readonly string[], splitDelivered: boolean) {
  const quote = quoteAnalysis(input);
  const ids = new Set(successfulIds);
  if (ids.size !== successfulIds.length || successfulIds.some((id) => !input.scenes.some((scene) => scene.id === id))) throw new Error("Invalid successful scenes");
  if (input.automaticSplit && ids.size && !splitDelivered) throw new Error("Split assets not delivered");
  if (input.payer === "byok_split") return splitDelivered ? quote.splitCredits : 0;
  if (input.payer === "byok" || ids.size === 0) return 0;
  return quoteAnalysis({ ...input, scenes: input.scenes.filter((scene) => ids.has(scene.id)) }).credits;
}

export function retryAnalysisCredits(input: AnalysisPriceInput, previousIds: readonly string[], cumulativeIds: readonly string[]) {
  if (previousIds.some((id) => !cumulativeIds.includes(id))) throw new Error("Successful scenes cannot be removed");
  return settleAnalysis(input, cumulativeIds, true) - settleAnalysis(input, previousIds, true);
}

export type GenerationPriceInput = {
  modelId: string;
  resolution: string;
  durationSeconds: number;
  audio: boolean;
  referenceVideoSeconds?: number;
};

export const GENERATION_PRICING_VERSION = "2026-12-06-generation-v6";

// Keep the pre-repricing generation quote basis fixed (139 CNY / 1,500 credits).
// Package prices can rise for payment fees without silently reducing generation-credit quotes.
// Review cost models and create a new pricing version before changing this basis.
const generationCreditBasis = { priceCents: 13900, credits: 1500 } as const;

/** Official public rates. Input-video seconds come from the server's media probe. */
export function estimateGeneration(input: GenerationPriceInput) {
  const seconds = integer(input.durationSeconds, 1);
  const reference = input.referenceVideoSeconds;
  if (reference !== undefined) integer(reference, 1);
  let microUsdPerSecond = 0;
  let flatMicroUsd = 0;
  const { modelId, resolution, audio } = input;
  // KIE model price card verified 2026-12-06. Text only; no reference-video
  // discounts or top-up bonuses. The published rate includes optional audio.
  if (modelId === "bytedance/seedance-2-5" && seconds >= 4 && seconds <= 30 && reference === undefined) {
    microUsdPerSecond = ({ "480p": 140000, "720p": 315000, "1080p": 790000 } as Record<string, number>)[resolution] || 0;
  }
  if (["veo3_lite", "veo3_fast", "veo3"].includes(modelId) && [4, 6, 8].includes(seconds) && reference === undefined) {
    const rates: Record<string, Record<string, number>> = {
      veo3_lite: { "720p": 150000, "1080p": 175000, "4k": 750000 },
      veo3_fast: { "720p": 300000, "1080p": 325000, "4k": 900000 },
      veo3: { "720p": 1250000, "1080p": 1275000 },
    };
    flatMicroUsd = rates[modelId][resolution] || 0;
  }
  if (modelId === "grok-imagine/text-to-video" && resolution === "720p" && [6, 10].includes(seconds) && reference === undefined && !audio) microUsdPerSecond = 22500;
  if (["wan/2-6-text-to-video", "wan/2-6-image-to-video", "wan/2-6-video-to-video"].includes(modelId) && [5, 10, 15].includes(seconds)) {
    if (resolution === "720p") microUsdPerSecond = 70000;
  }
  if (["kling-2.6/text-to-video", "kling-2.6/image-to-video"].includes(modelId) && resolution === "1080p" && [5, 10].includes(seconds) && reference === undefined) microUsdPerSecond = audio ? 110000 : 55000;
  if (modelId === "kling-3.0/video" && ["720p", "1080p"].includes(resolution) && seconds >= 3 && seconds <= 15 && reference === undefined) {
    microUsdPerSecond = resolution === "720p" ? (audio ? 100000 : 70000) : (audio ? 135000 : 90000);
  }
  if (seconds >= 4 && seconds <= 15) {
    if (modelId === "bytedance/seedance-2-mini") {
      microUsdPerSecond = resolution === "480p" ? (reference === undefined ? 19000 : 12000) : resolution === "720p" ? (reference === undefined ? 41000 : 25000) : 0;
    }
    if (modelId === "bytedance/seedance-2-fast" && resolution === "720p") microUsdPerSecond = reference === undefined ? 124000 : 75000;
    if (modelId === "bytedance/seedance-2-fast" && resolution === "480p") microUsdPerSecond = reference === undefined ? 59000 : 34000;
    if (modelId === "bytedance/seedance-2") {
      microUsdPerSecond = resolution === "720p" ? (reference === undefined ? 205000 : 125000)
        : resolution === "1080p" ? (reference === undefined ? 510000 : 310000) : 0;
    }
  }
  if (modelId === "wan/2-7-videoedit" && reference !== undefined && seconds <= reference && seconds >= 2 && seconds <= 10) {
    microUsdPerSecond = resolution === "720p" ? 80000 : resolution === "1080p" ? 120000 : 0;
  }
  if ((["wan/2-7-text-to-video", "wan/2-7-image-to-video"].includes(modelId) && reference === undefined && seconds >= 2 && seconds <= 15) ||
      (modelId === "wan/2-7-r2v" && reference !== undefined && seconds >= 2 && seconds <= 10)) {
    microUsdPerSecond = resolution === "720p" ? 80000 : resolution === "1080p" ? 120000 : 0;
  }
  if (modelId === "happyhorse/video-edit" && reference !== undefined && seconds === reference && seconds >= 3 && seconds <= 60) {
    microUsdPerSecond = resolution === "720p" ? 140000 : resolution === "1080p" ? 240000 : 0;
  }
  if (modelId === "kling-3.0-omni/transformation" && reference !== undefined && seconds >= 3 && seconds <= 16) {
    microUsdPerSecond = resolution === "720p" ? 100000 : resolution === "1080p" ? 135000 : 0;
  }
  const wan1080 = ["wan/2-6-text-to-video", "wan/2-6-image-to-video", "wan/2-6-video-to-video"].includes(modelId) && resolution === "1080p"
    ? ({ 5: 522500, 10: 1047500, 15: 1575000 } as Record<number, number>)[seconds] : undefined;
  if (!microUsdPerSecond && !wan1080 && !flatMicroUsd) throw new Error("MODEL_PRICE_UNVERIFIED");
  const billInputVideo = modelId.startsWith("bytedance/seedance-2");
  const microUsd = flatMicroUsd ? BigInt(flatMicroUsd) : wan1080 ? BigInt(wan1080) : BigInt(microUsdPerSecond) * (BigInt(seconds) + BigInt(billInputVideo ? reference ?? 0 : 0));
  // User-approved fixed conversion: CNY 7.00/USD plus CNY 0.15 per output.
  const budgetMicroCny = microUsd * 7n + 150000n;
  const credits = ceilRatio(budgetMicroCny * BigInt(generationCreditBasis.credits), BigInt(generationCreditBasis.priceCents) * 10000n);
  if (!Number.isSafeInteger(credits)) throw new Error("Generation price overflow");
  return { version: GENERATION_PRICING_VERSION, credits, microUsd: Number(microUsd), adapterVerified: false as const };
}
