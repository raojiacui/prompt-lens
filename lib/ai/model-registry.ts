import { infistarModels } from "./infistar-models";
import type { UserProvider } from "./providers";

export type ModelCategory = "analysis" | "video_generation" | "audio" | "video_edit";
export type ModelProvider = UserProvider;
export type ModelPriority = "fast" | "balanced" | "best_quality" | "lowest_cost";

export type ModelCapability =
  | "text"
  | "image"
  | "video"
  | "audio"
  | "reference_image"
  | "reference_video"
  | "multi_shot"
  | "native_audio"
  | "first_last_frame"
  | "video_to_video"
  | "generative_edit"
  | "tts"
  | "transcription";

export interface ModelRegistryEntry {
  id: string;
  displayName: string;
  family: string;
  category: ModelCategory;
  provider: ModelProvider;
  providerModelId: string;
  enabled: boolean;
  capabilities: ModelCapability[];
  maxDuration?: number;
  durationOptions?: number[];
  aspectRatios?: string[];
  resolutionOptions?: string[];
  speedLevel: 1 | 2 | 3 | 4 | 5;
  qualityLevel: 1 | 2 | 3 | 4 | 5;
  costLevel: 1 | 2 | 3 | 4 | 5;
  experimental?: boolean;
  billingModes?: Array<"byok" | "platform">;
}

export interface ModelRouteRequest {
  category: ModelCategory;
  provider?: UserProvider;
  requiredCapabilities?: ModelCapability[];
  duration?: number;
  aspectRatio?: string;
  priority?: ModelPriority;
  allowExperimental?: boolean;
}

export type ModelSelectionMode = "auto" | "manual";

export interface ModelSelectionInput {
  mode?: ModelSelectionMode;
  modelId?: string;
  priority?: ModelPriority;
  allowExperimental?: boolean;
}

export const modelRegistry: ModelRegistryEntry[] = [
  ...infistarModels,
  {
    id: "seedance-2-5", displayName: "Seedance 2.5", family: "Seedance",
    category: "video_generation", provider: "kie", providerModelId: "bytedance/seedance-2-5",
    enabled: true, experimental: true, billingModes: ["byok", "platform"],
    capabilities: ["text", "multi_shot", "native_audio"],
    maxDuration: 30, durationOptions: Array.from({ length: 27 }, (_, i) => i + 4),
    aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"],
    resolutionOptions: ["480p", "720p", "1080p"],
    speedLevel: 3, qualityLevel: 5, costLevel: 4,
  },
  {
    id: "kling-2-6-image-video", displayName: "Kling 2.6", family: "Kling",
    category: "video_generation", provider: "kie", providerModelId: "kling-2.6/image-to-video",
    enabled: true, capabilities: ["image", "reference_image"],
    maxDuration: 10, durationOptions: [5, 10],
    aspectRatios: ["16:9", "9:16", "1:1"], resolutionOptions: ["1080p"],
    speedLevel: 3, qualityLevel: 4, costLevel: 3,
  },
  {
    id: "wan-2-7-text-video", displayName: "Wan 2.7", family: "Wan",
    category: "video_generation", provider: "kie", providerModelId: "wan/2-7-text-to-video",
    enabled: true, capabilities: ["text"],
    maxDuration: 15, durationOptions: Array.from({ length: 14 }, (_, i) => i + 2),
    aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4"], resolutionOptions: ["720p", "1080p"],
    speedLevel: 3, qualityLevel: 4, costLevel: 3,
  },
  {
    id: "wan-2-7-image-video", displayName: "Wan 2.7", family: "Wan",
    category: "video_generation", provider: "kie", providerModelId: "wan/2-7-image-to-video",
    enabled: true, capabilities: ["image", "reference_image"],
    maxDuration: 15, durationOptions: Array.from({ length: 14 }, (_, i) => i + 2),
    aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4"], resolutionOptions: ["720p", "1080p"],
    speedLevel: 3, qualityLevel: 4, costLevel: 3,
  },
  {
    id: "wan-2-7-reference-video", displayName: "Wan 2.7", family: "Wan",
    category: "video_generation", provider: "kie", providerModelId: "wan/2-7-r2v",
    enabled: true, capabilities: ["image", "video", "reference_image", "reference_video"],
    maxDuration: 10, durationOptions: Array.from({ length: 9 }, (_, i) => i + 2),
    aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4"], resolutionOptions: ["720p", "1080p"],
    speedLevel: 3, qualityLevel: 4, costLevel: 3,
  },
  {
    id: "analysis-gemini-3-8-flash",
    displayName: "Gemini 3.8 Flash",
    family: "Gemini",
    category: "analysis",
    provider: "kie",
    providerModelId: "gemini-3-8-flash-openai",
    enabled: true,
    capabilities: ["text", "image", "video"],
    speedLevel: 5,
    qualityLevel: 5,
    costLevel: 2,
  },
  {
    id: "analysis-gemini-3-7-flash",
    displayName: "Gemini 3.7 Flash",
    family: "Gemini",
    category: "analysis",
    provider: "kie",
    providerModelId: "gemini-3-7-flash-openai",
    enabled: true,
    capabilities: ["text", "image", "video"],
    speedLevel: 5,
    qualityLevel: 4,
    costLevel: 2,
  },
  {
    id: "analysis-gemini-3-6-flash",
    displayName: "Gemini 3.6 Flash",
    family: "Gemini",
    category: "analysis",
    provider: "kie",
    providerModelId: "gemini-3-6-flash-openai",
    enabled: true,
    capabilities: ["text", "image", "video"],
    speedLevel: 5,
    qualityLevel: 4,
    costLevel: 2,
  },
  {
    id: "analysis-gemini-3-5-flash",
    displayName: "Gemini 3.5 Flash",
    family: "Gemini",
    category: "analysis",
    provider: "kie",
    providerModelId: "gemini-3-5-flash-openai",
    enabled: true,
    capabilities: ["text", "image", "video"],
    speedLevel: 4,
    qualityLevel: 4,
    costLevel: 4,
  },
  {
    id: "analysis-deepseek-v4-1-flash", displayName: "DeepSeek V4.1 Flash", family: "DeepSeek",
    category: "analysis", provider: "kie", providerModelId: "deepseek-v4-1-flash",
    enabled: true, capabilities: ["text", "image"],
    speedLevel: 4, qualityLevel: 4, costLevel: 2,
  },
  {
    id: "veo-fast",
    displayName: "Veo 3.1 Fast",
    family: "Veo",
    category: "video_generation",
    provider: "kie",
    providerModelId: "veo3_fast",
    enabled: true,
    capabilities: ["text", "image", "reference_image"],
    maxDuration: 8,
    durationOptions: [4, 6, 8],
    aspectRatios: ["16:9", "9:16"],
    resolutionOptions: ["720p", "1080p", "4k"],
    speedLevel: 4,
    qualityLevel: 4,
    costLevel: 4,
  },
  {
    id: "veo-lite",
    displayName: "Veo 3.1 Lite",
    family: "Veo",
    category: "video_generation",
    provider: "kie",
    providerModelId: "veo3_lite",
    enabled: true,
    capabilities: ["text", "image", "reference_image"],
    maxDuration: 8,
    durationOptions: [4, 6, 8],
    aspectRatios: ["16:9", "9:16"],
    resolutionOptions: ["720p", "1080p", "4k"],
    speedLevel: 5,
    qualityLevel: 3,
    costLevel: 2,
  },
  {
    id: "veo-quality",
    displayName: "Veo 3.1 Quality",
    family: "Veo",
    category: "video_generation",
    provider: "kie",
    providerModelId: "veo3",
    enabled: true,
    capabilities: ["text", "image", "reference_image"],
    maxDuration: 8,
    durationOptions: [4, 6, 8],
    aspectRatios: ["16:9", "9:16"],
    resolutionOptions: ["720p", "1080p"],
    speedLevel: 2,
    qualityLevel: 5,
    costLevel: 5,
  },
  {
    id: "seedance-2-balanced",
    displayName: "Seedance 2 Balanced",
    family: "Seedance",
    category: "video_generation",
    provider: "kie",
    providerModelId: "bytedance/seedance-2",
    enabled: true,
    capabilities: ["text", "image", "reference_image", "reference_video", "native_audio", "first_last_frame"],
    maxDuration: 15,
    durationOptions: Array.from({ length: 12 }, (_, i) => i + 4),
    aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4"],
    resolutionOptions: ["720p", "1080p"],
    speedLevel: 3,
    qualityLevel: 4,
    costLevel: 3,
  },
  {
    id: "seedance-2-fast",
    displayName: "Seedance 2 Fast",
    family: "Seedance",
    category: "video_generation",
    provider: "kie",
    providerModelId: "bytedance/seedance-2-fast",
    enabled: true,
    capabilities: ["text", "image", "reference_image", "reference_video", "native_audio", "first_last_frame"],
    maxDuration: 15,
    durationOptions: Array.from({ length: 12 }, (_, i) => i + 4),
    aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4"],
    resolutionOptions: ["480p", "720p"],
    speedLevel: 5,
    qualityLevel: 4,
    costLevel: 3,
  },
  {
    id: "seedance-2-mini",
    displayName: "Seedance 2 Mini",
    family: "Seedance",
    category: "video_generation",
    provider: "kie",
    providerModelId: "bytedance/seedance-2-mini",
    enabled: true,
    capabilities: ["text", "image", "reference_image", "reference_video"],
    maxDuration: 15,
    durationOptions: Array.from({ length: 12 }, (_, i) => i + 4),
    aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4"],
    resolutionOptions: ["480p", "720p"],
    speedLevel: 5,
    qualityLevel: 3,
    costLevel: 2,
  },
  {
    id: "kling-3-video",
    displayName: "Kling 3 Video",
    family: "Kling",
    category: "video_generation",
    provider: "kie",
    providerModelId: "kling-3.0/video",
    enabled: true,
    capabilities: ["text", "image", "reference_image"],
    maxDuration: 15,
    durationOptions: Array.from({ length: 13 }, (_, i) => i + 3),
    aspectRatios: ["16:9", "9:16", "1:1"],
    resolutionOptions: ["720p", "1080p"],
    speedLevel: 3,
    qualityLevel: 4,
    costLevel: 3,
  },
  {
    id: "kling-2-6-video",
    displayName: "Kling 2.6 Video",
    family: "Kling",
    category: "video_generation",
    provider: "kie",
    providerModelId: "kling-2.6/text-to-video",
    enabled: true,
    capabilities: ["text", "image", "reference_image"],
    maxDuration: 10,
    durationOptions: [5, 10],
    aspectRatios: ["16:9", "9:16", "1:1"],
    resolutionOptions: ["1080p"],
    speedLevel: 3,
    qualityLevel: 4,
    costLevel: 3,
  },
  {
    id: "wan-2-6-text-video",
    displayName: "Wan 2.6 Text to Video",
    family: "Wan",
    category: "video_generation",
    provider: "kie",
    providerModelId: "wan/2-6-text-to-video",
    enabled: true,
    capabilities: ["text"],
    maxDuration: 15,
    durationOptions: [5, 10, 15],
    aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4"],
    resolutionOptions: ["720p", "1080p"],
    speedLevel: 4,
    qualityLevel: 3,
    costLevel: 2,
  },
  {
    id: "wan-2-6-image-video",
    displayName: "Wan 2.6 Image to Video",
    family: "Wan",
    category: "video_generation",
    provider: "kie",
    providerModelId: "wan/2-6-image-to-video",
    enabled: true,
    capabilities: ["text", "image", "reference_image"],
    maxDuration: 15,
    durationOptions: [5, 10, 15],
    aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4"],
    resolutionOptions: ["720p", "1080p"],
    speedLevel: 4,
    qualityLevel: 3,
    costLevel: 2,
  },
  {
    id: "wan-video-edit",
    displayName: "Wan 2.7 Video Edit",
    family: "Wan",
    category: "video_edit",
    provider: "kie",
    providerModelId: "wan/2-7-videoedit",
    enabled: true,
    capabilities: ["video", "reference_video", "video_to_video", "generative_edit"],
    aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4"],
    resolutionOptions: ["720p", "1080p"],
    speedLevel: 2,
    qualityLevel: 4,
    costLevel: 4,
  },
  {
    id: "wan-2-6-video-to-video",
    displayName: "Wan 2.6 Video to Video",
    family: "Wan",
    category: "video_edit",
    provider: "kie",
    providerModelId: "wan/2-6-video-to-video",
    enabled: true,
    capabilities: ["video", "reference_video", "video_to_video", "generative_edit"],
    maxDuration: 15,
    durationOptions: [5, 10, 15],
    aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4"],
    resolutionOptions: ["720p", "1080p"],
    speedLevel: 3,
    qualityLevel: 4,
    costLevel: 3,
  },
  {
    id: "elevenlabs-tts",
    displayName: "ElevenLabs Dialogue",
    family: "ElevenLabs",
    category: "audio",
    provider: "kie",
    providerModelId: "elevenlabs/text-to-dialogue-v3",
    enabled: true,
    capabilities: ["text", "audio", "tts"],
    speedLevel: 4,
    qualityLevel: 5,
    costLevel: 4,
  },
  {
    id: "elevenlabs-speech-to-text",
    displayName: "ElevenLabs Speech to Text",
    family: "ElevenLabs",
    category: "audio",
    provider: "kie",
    providerModelId: "elevenlabs/speech-to-text",
    enabled: true,
    capabilities: ["audio", "transcription"],
    speedLevel: 4,
    qualityLevel: 4,
    costLevel: 3,
  },
  {
    id: "gemini-tts",
    displayName: "Gemini TTS",
    family: "Gemini",
    category: "audio",
    provider: "kie",
    providerModelId: "gemini/tts",
    enabled: true,
    capabilities: ["text", "audio", "tts"],
    speedLevel: 4,
    qualityLevel: 4,
    costLevel: 3,
  },
  {
    id: "suno-voice",
    displayName: "Suno Voice",
    family: "Suno",
    category: "audio",
    provider: "kie",
    providerModelId: "suno/voice",
    enabled: true,
    capabilities: ["text", "audio", "tts"],
    speedLevel: 3,
    qualityLevel: 3,
    costLevel: 3,
    experimental: true,
  },
];

function hasCapabilities(model: ModelRegistryEntry, required: ModelCapability[]) {
  return required.every((capability) => model.capabilities.includes(capability));
}

function priorityScore(model: ModelRegistryEntry, priority: ModelPriority) {
  if (priority === "fast") return model.speedLevel * 3 + model.qualityLevel - model.costLevel;
  if (priority === "best_quality") return model.qualityLevel * 3 + model.speedLevel - model.costLevel;
  if (priority === "lowest_cost") return (6 - model.costLevel) * 3 + model.speedLevel + model.qualityLevel;
  return model.qualityLevel * 2 + model.speedLevel * 1.5 + (6 - model.costLevel) * 1.25;
}

export function listModels(category?: ModelCategory, provider: UserProvider = "kie") {
  return modelRegistry.filter((model) => model.provider === provider && (!category || model.category === category));
}

export function getModelById(id: string) {
  return modelRegistry.find((model) => model.id === id || model.providerModelId === id);
}

export function resolveModelSelection(
  category: ModelCategory,
  selection: ModelSelectionInput | undefined,
  routeRequest: Omit<ModelRouteRequest, "category" | "priority" | "allowExperimental"> = {},
) {
  const priority = selection?.priority || "balanced";
  if (selection?.mode === "manual" && selection.modelId) {
    const model = getModelById(selection.modelId);
    if (!model || model.category !== category) throw new Error(`Selected model is not available for ${category}`);
    if (!model.enabled) throw new Error(`Selected model ${model.displayName} is disabled`);
    return { model, mode: "manual" as const, priority };
  }

  const model = routeModel({ category, priority, allowExperimental: selection?.allowExperimental, ...routeRequest });
  if (!model) throw new Error(`No available model for ${category}`);
  return { model, mode: "auto" as const, priority };
}

export function routeModel(request: ModelRouteRequest) {
  const priority = request.priority || "balanced";
  const requiredCapabilities = request.requiredCapabilities || [];
  const candidates = modelRegistry
    .filter((model) => model.category === request.category && model.provider === (request.provider || "kie"))
    .filter((model) => model.enabled)
    .filter((model) => request.allowExperimental || !model.experimental)
    .filter((model) => hasCapabilities(model, requiredCapabilities))
    .filter((model) => !request.duration || !model.maxDuration || model.maxDuration >= request.duration)
    .filter((model) => !request.aspectRatio || request.aspectRatio === "auto" || !model.aspectRatios || model.aspectRatios.includes(request.aspectRatio));

  if (!candidates.length) return null;
  return candidates.sort((a, b) => priorityScore(b, priority) - priorityScore(a, priority))[0];
}
