import { listModels } from "./model-registry";
import { hiapiChatModel } from "./hiapi-client";

/** Keep existing analysis request IDs, but show the model actually served by HiAPI. */
export function hiapiAnalysisModels() {
  return listModels("analysis").filter(model => ["analysis-deepseek-v4-1-flash", "analysis-gemini-3-6-flash"].includes(model.id))
    .map(model => ({ ...model, provider: "hiapi" as const, providerModelId: hiapiChatModel(model.providerModelId),
      displayName: model.family === "Gemini" ? "Gemini 3.8 Flash" : model.displayName }));
}
