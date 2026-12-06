import { z } from "zod";
import { getModelById } from "@/lib/ai/model-registry";
import { buildMarketGenerationPayload } from "@/lib/ai/generation-payload";
import { fullVideoScriptPrompt, type FullVideoScript } from "./full-video-script";
import { cleanGenerationPrompt } from "./recreation-prompt";

export const SCRIPT_VIDEO_MODEL = "bytedance/seedance-2-5";
export const SCRIPT_VIDEO_PROMPT_LIMIT = 20480;
// Current mandatory Waffo review accepts at most 10,000 characters per prompt.
export const SCRIPT_VIDEO_REVIEW_LIMIT = 10000;
export const scriptVideoSettingsSchema = z.object({
  duration: z.number().int().min(4).max(30), resolution: z.enum(["480p", "720p", "1080p"]),
  aspectRatio: z.enum(["16:9", "9:16", "1:1", "4:3", "3:4", "21:9"]), generateAudio: z.boolean(),
}).strict();
export type ScriptVideoSettings = z.infer<typeof scriptVideoSettingsSchema>;

/** Deterministic compilation: no inference, no shortening and no hidden timing changes. */
export function compileScriptVideo(content: FullVideoScript, settings: ScriptVideoSettings, editedPrompt?: string) {
  scriptVideoSettingsSchema.parse(settings);
  const model = getModelById(SCRIPT_VIDEO_MODEL);
  if (!model?.enabled || !model.capabilities.includes("multi_shot") || !model.durationOptions?.includes(settings.duration)) throw new Error("SCRIPT_VIDEO_UNAVAILABLE");
  if (!content.scenes.length || content.scenes.some(s => !cleanGenerationPrompt(s.text) || s.endMs <= s.startMs || /此镜头分析未完成，暂无可靠脚本|Analysis is incomplete; no reliable script/.test(s.text))) throw new Error("SCRIPT_VIDEO_INCOMPLETE");
  if (content.scenes.some((s, i) => i > 0 && s.startMs < content.scenes[i - 1].endMs)) throw new Error("SCRIPT_VIDEO_INVALID_TIMING");
  if (Math.max(...content.scenes.map(s => s.endMs)) > settings.duration * 1000) throw new Error("SCRIPT_VIDEO_TOO_LONG");
  const prompt = editedPrompt?.trim() ?? fullVideoScriptPrompt(content);
  if (!prompt.trim() || prompt.length > SCRIPT_VIDEO_PROMPT_LIMIT) throw new Error("SCRIPT_VIDEO_PROMPT_TOO_LONG");
  return { settings, prompt, payload: buildMarketGenerationPayload({ modelId: SCRIPT_VIDEO_MODEL, prompt, ...settings }),
    sourceTimeline: content.scenes.map(({ id, sceneIndex, startMs, endMs }) => ({ id, sceneIndex, startMs, endMs })) };
}
