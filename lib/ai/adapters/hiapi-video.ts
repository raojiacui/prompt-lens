import { getModelById } from "../model-registry";
import { DEFAULT_HIAPI_VIDEO_MODEL } from "../hiapi-models";
import { getHiapiTask, HiapiRequestError, hiapiTaskFailureMessage, submitHiapiTask } from "../hiapi-client";
import { hiapiReferenceUrl, persistHiapiOutput } from "../hiapi-media";
import type { ReferenceMediaContext } from "../reference-media-access";
import type { KieVideoGenerationRequest, KieVeoStatus } from "@/lib/reference-video/kie-veo";

const reject = (message: string) => new HiapiRequestError("invalid_request", undefined, "not_sent", undefined, message);
type VideoMedia = { images: string[]; video?: string };

/**
 * Map the shared video request onto one HiAPI task. Pure: reference URLs are passed
 * in already resolved. One image is used as the first frame; several images (or
 * any reference video) use the model's reference route.
 */
export function buildHiapiVideoTask(input: KieVideoGenerationRequest, media: VideoMedia) {
  const model = getModelById(input.model || DEFAULT_HIAPI_VIDEO_MODEL);
  if (!model || model.provider !== "hiapi" || !model.enabled || model.category !== "video_generation") throw reject("请选择 HiAPI 支持的视频模型。");
  const { images, video } = media;
  if (video && !model.capabilities.includes("reference_video")) throw reject("当前 HiAPI 模型不支持参考视频输入。");
  if (images.length && !model.capabilities.includes("reference_image")) throw reject("当前 HiAPI 模型不支持参考图片。");
  if (input.cameraFixed) throw reject("HiAPI 模型暂不支持固定镜头参数。");
  const family = model.family;
  if (input.negativePrompt && family !== "Veo") throw reject("当前 HiAPI 模型不支持反向提示词。");
  if (input.seed !== undefined && family !== "Veo" && family !== "Wan") throw reject("当前 HiAPI 模型不支持随机种子参数。");
  const duration = input.duration ?? model.durationOptions?.[0];
  const resolution = (input.resolution || model.resolutionOptions?.[0] || "720p").toLowerCase();
  const ratio = input.aspectRatio;
  if (duration === undefined || !model.durationOptions?.includes(duration) || !model.resolutionOptions?.includes(resolution) || (ratio && !model.aspectRatios?.includes(ratio))) {
    throw reject("当前 HiAPI 模型不支持所选时长、画质或比例。");
  }
  const prompt = input.prompt;
  const audio = Boolean(input.generateAudio);
  const textRoute = model.providerModelId;

  if (family === "Seedance") {
    if (video) return { model: "seedance-2.5/reference-to-video", input: { prompt, duration, resolution, reference_video_urls: [video], ...(images.length ? { reference_image_urls: images } : {}), ...(ratio ? { aspect_ratio: ratio } : {}), generate_audio: audio } };
    // Image-to-video only accepts an adaptive ratio, following the first frame.
    if (images.length) return { model: "seedance-2.5/image-to-video", input: { prompt, duration, resolution, ...(images.length === 1 ? { first_frame_url: images[0] } : { reference_image_urls: images }), generate_audio: audio } };
    return { model: textRoute, input: { prompt, duration, resolution, ...(ratio ? { aspect_ratio: ratio } : {}), generate_audio: audio } };
  }
  if (family === "Kling") {
    // Kling 4.0 Flash always renders audio together with the picture.
    if (images.length > 10) throw reject("Kling 4.0 Flash 最多接收 10 张参考图。");
    if (images.length === 1) return { model: "kling-4.0-flash/image-to-video", input: { prompt, duration, resolution, image_urls: images } };
    if (images.length) return { model: "kling-4.0-flash/reference-to-video", input: { prompt, duration, resolution, image_urls: images, ...(ratio ? { aspect_ratio: ratio } : {}) } };
    return { model: textRoute, input: { prompt, duration, resolution, ...(ratio ? { aspect_ratio: ratio } : {}) } };
  }
  if (family === "Veo") {
    if (images.length > 1) throw reject("Veo 3.1 图生视频只接收一张参考图。");
    const shared = { prompt, duration, resolution, ...(ratio ? { aspect_ratio: ratio } : {}), generate_audio: audio, ...(input.negativePrompt ? { negative_prompt: input.negativePrompt } : {}), ...(input.seed !== undefined ? { seed: input.seed } : {}) };
    if (images.length) return { model: textRoute.replace("/text-to-video", "/image-to-video"), input: { ...shared, image_url: images[0] } };
    return { model: textRoute, input: shared };
  }
  if (family === "Wan") {
    if (images.length > 10) throw reject("Wan 3.0 最多接收 10 张参考图。");
    const shared = { prompt, duration, resolution: resolution.toUpperCase(), ...(ratio ? { aspect_ratio: ratio } : {}), audio, ...(input.seed !== undefined ? { seed: input.seed } : {}) };
    // First-frame mode cannot be combined with reference media arrays.
    if (images.length === 1 && !video) return { model: textRoute, input: { ...shared, first_frame_url: images[0] } };
    return { model: textRoute, input: { ...shared, ...(images.length ? { reference_image_urls: images } : {}), ...(video ? { reference_video_urls: [video] } : {}) } };
  }
  throw reject("请选择 HiAPI 支持的视频模型。");
}

function requestMedia(input: KieVideoGenerationRequest): VideoMedia {
  const images = [...new Set([...(input.imageUrls || []), input.referenceImageUrl].filter((url): url is string => Boolean(url)))];
  return { images, video: input.referenceVideoUrl };
}

export async function createHiapiVideo(input: KieVideoGenerationRequest, apiKey: string, context?: ReferenceMediaContext) {
  const media = requestMedia(input);
  buildHiapiVideoTask(input, media); // Validate before signing any reference link.
  const resolved = {
    images: await Promise.all(media.images.map(url => hiapiReferenceUrl(url, "image", context))),
    video: media.video ? await hiapiReferenceUrl(media.video, "video", context) : undefined,
  };
  const task = buildHiapiVideoTask(input, resolved);
  return submitHiapiTask(apiKey, task.model, task.input);
}

export async function getHiapiVideoStatus(taskId: string, apiKey: string): Promise<KieVeoStatus> {
  const task = await getHiapiTask(apiKey, taskId);
  if (task.state === "fail") return { taskId, state: "fail", error: hiapiTaskFailureMessage(task.errorCode, "video"), raw: task.raw };
  if (task.state !== "success") return { taskId, state: "generating", raw: task.raw };
  const output = task.outputs.find(item => item.type === "video");
  if (!output) throw new HiapiRequestError("upstream_error", 200, "unknown", undefined, "HiAPI 任务已完成但未返回视频，请在 HiAPI 控制台核对。");
  const videoUrl = await persistHiapiOutput(taskId, output, 0, "video");
  return { taskId, state: "success", videoUrl, raw: task.raw };
}
