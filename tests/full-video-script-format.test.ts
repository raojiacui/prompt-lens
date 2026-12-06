import { describe, expect, it } from "vitest";
import { buildFullVideoScript, exportFullVideoScript, fullVideoScriptPrompt, scriptContentSchema } from "@/lib/workflow/full-video-script";

const id = "11111111-1111-4111-8111-111111111111";
const scenes = [{ id, sceneIndex: 1, startTime: 0.123, endTime: 5.678 }];
const version = { originalSceneId: id, sceneIndex: 1, story: { summary: "报告中的剧情解读" }, visual: { camera: "手持中景", style: "手机随拍" },
  audio: {}, transition: {}, generationPrompt: "手持中景，人物拿起杯子。\n\n画面与环境: 厨房，自然日光。" };

describe("concise timed full-script format", () => {
  it("keeps detailed and concise scripts together in one download", () => {
    const input = [{ ...version, metadata: { fullScriptPrompt: "人物拿起白瓷杯。", fullScriptPromptSource: version.generationPrompt } }];
    const concise = buildFullVideoScript("厨房", scenes, input, true, "人物走进厨房，拿起杯子。");
    const detailed = buildFullVideoScript("厨房", scenes, input, true, concise.summary, false);
    expect(detailed.scenes[0].text).toBe(version.generationPrompt);
    expect(concise.scenes[0].text).toBe("人物拿起白瓷杯。");
    for (const format of ["md", "txt"] as const) {
      const file = exportFullVideoScript(concise, format, "project", "version", 1, detailed);
      expect(file.indexOf("完整脚本")).toBeLessThan(file.indexOf("生成提示词"));
      expect(file).toContain(version.generationPrompt);
      expect(file).toContain(concise.scenes[0].text);
      expect(file.match(/00:00.123–00:05.678/g)).toHaveLength(2);
    }
    expect(JSON.parse(exportFullVideoScript(concise, "json", "project", "version", 1, detailed))).toMatchObject({ analysisScript: detailed, scenes: concise.scenes });
  });
  it("prefers the concise paragraph tied to the current detailed prompt without concatenating analysis", () => {
    const concise = "手持中景，蓝衣人物从厨房桌上拿起白瓷杯，抬至胸前。自然日光，手机随拍。";
    const script = buildFullVideoScript("厨房", scenes, [{ ...version, metadata: { fullScriptPrompt: concise, fullScriptPromptSource: version.generationPrompt } }], true);
    expect(script.format).toBe("timed-prompts");
    expect(script.scenes[0]).toMatchObject({ startMs: 123, endMs: 5678, text: concise });
    expect(fullVideoScriptPrompt(script)).toBe(`镜头 1｜00:00.123–00:05.678\n${concise}`);
    expect(fullVideoScriptPrompt(script)).not.toContain("报告");
  });
  it("uses an edited detailed prompt instead of an outdated concise version and never truncates it", () => {
    const edited = "新的动作、道具和对白。".repeat(100);
    const script = buildFullVideoScript("厨房", scenes, [{ ...version, generationPrompt: edited,
      metadata: { fullScriptPrompt: "过期的旧动作", fullScriptPromptSource: version.generationPrompt } }], true);
    expect(script.scenes[0].text).toBe(edited);
    expect(version.generationPrompt).toContain("人物拿起杯子");
  });
  it("preserves incomplete analysis and rejects hidden context in the new format", () => {
    const script = buildFullVideoScript("厨房", scenes, [{ ...version, metadata: { analysisProvider: "fallback", fullScriptPrompt: "虚假的成功结果" } }], true);
    expect(script.scenes[0].text).toContain("分析未完成");
    expect(scriptContentSchema.safeParse({ ...script, characters: "不可丢失的角色信息" }).success).toBe(false);
    const legacy = { ...script, format: undefined, characters: "旧稿角色信息" };
    expect(scriptContentSchema.safeParse(legacy).success).toBe(true);
    expect(fullVideoScriptPrompt(legacy)).toContain("旧稿角色信息");
  });
  it("includes an editable factual story before the timed shots without raw field supplements", () => {
    const summary = "蓝衣人物来到厨房，拿起白瓷杯后离开。";
    const script = buildFullVideoScript("厨房", scenes, [version], true, summary);
    expect(scriptContentSchema.safeParse(script).success).toBe(true);
    expect(fullVideoScriptPrompt(script)).toMatch(/^故事概述\n蓝衣人物来到厨房，拿起白瓷杯后离开。\n\n镜头 1/);
    const saved = { ...script, scenes: [{ ...script.scenes[0], text: "人物拿起杯子。\n\n声音: transcript: 无; soundStyle: 未知\n\n节奏与转场: editing: pacing: 缓慢; techniques: 硬切" }] };
    expect(fullVideoScriptPrompt(saved)).toContain(summary);
    expect(fullVideoScriptPrompt(saved)).not.toMatch(/transcript|soundStyle|editing/);
  });
});
