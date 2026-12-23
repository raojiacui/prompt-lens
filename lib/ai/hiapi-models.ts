import type { ModelRegistryEntry } from "./model-registry";

export const DEFAULT_HIAPI_VIDEO_MODEL = "seedance-2.5/text-to-video";

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const base = { provider: "hiapi" as const, enabled: true, billingModes: ["byok"] as Array<"byok" | "platform"> };

/**
 * HiAPI model IDs verified against GET https://api.hiapi.sh/v1/models and each
 * model's published schema (2026-12-07). providerModelId is the text-only route;
 * lib/ai/adapters/hiapi-*.ts picks the image/reference route from the materials.
 * Options list only what both HiAPI and this registry entry accept.
 */
export const hiapiModels: ModelRegistryEntry[] = [
  { ...base, id: "hiapi-gemini-4-neon", displayName: "Gemini 4 Neon", family: "Gemini", category: "analysis",
    providerModelId: "gemini-4-neon", capabilities: ["text", "image"], speedLevel: 4, qualityLevel: 4, costLevel: 4 },
  { ...base, id: "hiapi-seedance-2-5", displayName: "Seedance 2.5", family: "Seedance", category: "video_generation", providerModelId: "seedance-2.5/text-to-video",
    // seedance-2.5/reference-to-video is not registered until it has passed a live run.
    capabilities: ["text", "image", "reference_image", "native_audio"], maxDuration: 15, durationOptions: range(4, 15),
    aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"], resolutionOptions: ["720p", "1080p"], speedLevel: 3, qualityLevel: 5, costLevel: 4 },
  { ...base, id: "hiapi-kling-4-flash", displayName: "Kling 4.0 Flash", family: "Kling", category: "video_generation", providerModelId: "kling-4.0-flash/text-to-video",
    capabilities: ["text", "image", "reference_image", "native_audio"], maxDuration: 20, durationOptions: range(3, 20),
    aspectRatios: ["16:9", "9:16", "1:1", "21:9"], resolutionOptions: ["720p"], speedLevel: 5, qualityLevel: 4, costLevel: 3 },
  { ...base, id: "hiapi-veo-3-1-fast", displayName: "Veo 3.1 Fast", family: "Veo", category: "video_generation", providerModelId: "veo-3.1-fast/text-to-video",
    capabilities: ["text", "image", "reference_image", "native_audio"], maxDuration: 8, durationOptions: [4, 6, 8],
    aspectRatios: ["16:9", "9:16"], resolutionOptions: ["720p", "1080p"], speedLevel: 4, qualityLevel: 4, costLevel: 4 },
  { ...base, id: "hiapi-veo-3-1-lite", displayName: "Veo 3.1 Lite", family: "Veo", category: "video_generation", providerModelId: "veo-3.1-lite/text-to-video",
    capabilities: ["text", "image", "reference_image", "native_audio"], maxDuration: 8, durationOptions: [4, 6, 8],
    aspectRatios: ["16:9", "9:16"], resolutionOptions: ["720p", "1080p"], speedLevel: 5, qualityLevel: 3, costLevel: 2 },
  { ...base, id: "hiapi-wan-3", displayName: "Wan 3.0", family: "Wan", category: "video_generation", providerModelId: "wan3.0-video",
    capabilities: ["text", "image", "reference_image", "reference_video", "native_audio"], maxDuration: 15, durationOptions: range(2, 15),
    aspectRatios: ["16:9", "9:16", "1:1", "4:3", "3:4"], resolutionOptions: ["480p", "720p", "1080p"], speedLevel: 3, qualityLevel: 4, costLevel: 2 },
  { ...base, id: "hiapi-gpt-image-2", displayName: "GPT Image 2", family: "GPT Image", category: "image_generation", providerModelId: "gpt-image-2/text-to-image",
    capabilities: ["text", "image", "reference_image"], aspectRatios: ["auto", "1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16", "21:9"],
    resolutionOptions: ["1K", "2K", "4K"], speedLevel: 3, qualityLevel: 5, costLevel: 3 },
  { ...base, id: "hiapi-nano-banana-2", displayName: "Nano Banana 2", family: "Nano Banana", category: "image_generation", providerModelId: "nano-banana-2",
    capabilities: ["text", "image", "reference_image"], aspectRatios: ["auto", "1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"],
    resolutionOptions: ["1K", "2K", "4K"], speedLevel: 4, qualityLevel: 4, costLevel: 2 },
  { ...base, id: "hiapi-seedream-5-5", displayName: "Seedream 5.5", family: "Seedream", category: "image_generation", providerModelId: "seedream-5.5",
    capabilities: ["text", "image", "reference_image"], aspectRatios: ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3", "21:9"],
    resolutionOptions: ["1K", "1.5K", "2K"], speedLevel: 4, qualityLevel: 4, costLevel: 2 },
];
