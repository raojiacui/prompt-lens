import { getModelById, listModels } from "./model-registry";
import { hiapiChatModel } from "./hiapi-client";

// Offer only shared analysis models with a verified equivalent on HiAPI.
const sharedModelIds = new Set(["analysis-deepseek-v4-1-flash"]);

export function hiapiAnalysisModels() {
  const shared = listModels("analysis").filter(model => model.enabled && sharedModelIds.has(model.id))
    .map(model => ({ ...model, provider: "hiapi" as const, providerModelId: hiapiChatModel(model.providerModelId) }));
  return [...shared, ...listModels("analysis", "hiapi").filter(model => model.enabled)];
}

export function assertHiapiAnalysisModel(provider: string | undefined, providerModelId: string) {
  if (provider !== "hiapi") {
    if (getModelById(providerModelId)?.provider === "hiapi") throw new Error("ANALYSIS_MODEL_UNAVAILABLE");
    return;
  }
  if (!hiapiAnalysisModels().some(model => model.providerModelId === hiapiChatModel(providerModelId))) {
    throw new Error("ANALYSIS_MODEL_UNAVAILABLE");
  }
}
