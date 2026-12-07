import { getModelById } from "../model-registry";
import { getHiapiTask, HiapiRequestError, hiapiTaskFailureMessage, submitHiapiTask } from "../hiapi-client";
import { hiapiReferenceUrl, persistHiapiOutput } from "../hiapi-media";
import type { ReferenceMediaContext } from "../reference-media-access";

export const DEFAULT_HIAPI_IMAGE_MODEL = "nano-banana-2";

export type HiapiImageRequest = {
  prompt: string;
  model?: string;
  /** Reference images for image-to-image; must be media the user uploaded to this site. */
  imageUrls?: string[];
  aspectRatio?: string;
  /** "1K" | "2K" | "4K" (Seedream: "1K" | "1.5K" | "2K"). */
  resolution?: string;
};

export type HiapiImageStatus = { taskId: string; state: "generating" | "success" | "fail"; imageUrls?: string[]; error?: string; raw: unknown };

const reject = (message: string) => new HiapiRequestError("invalid_request", undefined, "not_sent", undefined, message);
const maxImages: Record<string, number> = { "GPT Image": 16, "Nano Banana": 14, Seedream: 10 };

/** Pure mapping from the shared image request onto one HiAPI task; URLs are already resolved. */
export function buildHiapiImageTask(input: HiapiImageRequest, images: string[]) {
  const model = getModelById(input.model || DEFAULT_HIAPI_IMAGE_MODEL);
  if (!model || model.provider !== "hiapi" || !model.enabled || model.category !== "image_generation") throw reject("请选择 HiAPI 支持的图片模型。");
  if (!input.prompt.trim()) throw reject("请输入图片提示词。");
  if (images.length > (maxImages[model.family] ?? 0)) throw reject(`${model.displayName} 最多接收 ${maxImages[model.family]} 张参考图。`);
  const ratio = input.aspectRatio;
  const resolution = (input.resolution || model.resolutionOptions?.[0] || "1K").toUpperCase();
  if ((ratio && !model.aspectRatios?.includes(ratio)) || !model.resolutionOptions?.includes(resolution)) throw reject("当前 HiAPI 图片模型不支持所选比例或分辨率。");
  const prompt = input.prompt;
  if (model.family === "GPT Image") {
    // HiAPI: an automatic ratio only renders 1K, and 1:1 has no 4K output.
    if ((!ratio || ratio === "auto") && resolution !== "1K") throw reject("GPT Image 2 自动比例只支持 1K，请选择具体比例后再提高分辨率。");
    if (ratio === "1:1" && resolution === "4K") throw reject("GPT Image 2 的 1:1 比例不支持 4K。");
    const shared = { prompt, resolution, ...(ratio ? { aspect_ratio: ratio } : {}) };
    return images.length
      ? { model: "gpt-image-2/image-to-image", input: { ...shared, input_urls: images } }
      : { model: model.providerModelId, input: shared };
  }
  if (model.family === "Nano Banana") {
    return { model: model.providerModelId, input: { prompt, resolution, ...(ratio ? { aspect_ratio: ratio } : {}), ...(images.length ? { image_input: images } : {}) } };
  }
  if (model.family === "Seedream") {
    return { model: model.providerModelId, input: { prompt, size: resolution, ...(ratio ? { aspect_ratio: ratio } : {}), ...(images.length ? { image_urls: images } : {}) } };
  }
  throw reject("请选择 HiAPI 支持的图片模型。");
}

export async function createHiapiImage(input: HiapiImageRequest, apiKey: string, context?: ReferenceMediaContext) {
  const sources = [...new Set(input.imageUrls || [])];
  buildHiapiImageTask(input, sources); // Validate before signing any reference link.
  const images = await Promise.all(sources.map(url => hiapiReferenceUrl(url, "image", context)));
  const task = buildHiapiImageTask(input, images);
  return submitHiapiTask(apiKey, task.model, task.input);
}

export async function getHiapiImageStatus(taskId: string, apiKey: string): Promise<HiapiImageStatus> {
  const task = await getHiapiTask(apiKey, taskId);
  if (task.state === "fail") return { taskId, state: "fail", error: hiapiTaskFailureMessage(task.errorCode, "image"), raw: task.raw };
  if (task.state !== "success") return { taskId, state: "generating", raw: task.raw };
  const outputs = task.outputs.filter(item => item.type === "image");
  if (!outputs.length) throw new HiapiRequestError("upstream_error", 200, "unknown", undefined, "HiAPI 任务已完成但未返回图片，请在 HiAPI 控制台核对。");
  const imageUrls = await Promise.all(outputs.map((output, index) => persistHiapiOutput(taskId, output, index, "image")));
  return { taskId, state: "success", imageUrls, raw: task.raw };
}
