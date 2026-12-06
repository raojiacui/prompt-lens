import { describe, expect, it } from "vitest";
import { buildRecreationPrompt } from "@/lib/workflow/recreation-prompt";

describe("complete generation prompt", () => {
  const scene = { generationPrompt: "男子走过长廊。", visual: { characters: "黑色西装、白色衬衫", environment: "云海与雕花栏杆", action: "沿长廊缓步前行", camera: "低机位广角跟拍", lighting: "清晨逆光", color: "暖色调", style: "电影质感" } };
  it("includes every visual constraint in the final copyable text", () => {
    const prompt = buildRecreationPrompt(scene);
    for (const value of Object.values(scene.visual)) expect(prompt).toContain(value);
    expect(prompt).not.toContain("分析拆解");
  });
  it("does not duplicate details already in the prompt", () => {
    const result = buildRecreationPrompt({ ...scene, generationPrompt: "男子走过长廊。清晨逆光" });
    expect(result.split("清晨逆光")).toHaveLength(2);
  });
  it("preserves a saved user-edited prompt without reattaching old analysis", () => {
    expect(buildRecreationPrompt({ ...scene, generationPrompt: "女子穿红裙。", metadata: { recreationPromptVersion: 1 } })).toBe("女子穿红裙。");
  });
  it("does not invent a successful prompt for failed analysis", () => {
    expect(buildRecreationPrompt({ ...scene, generationPrompt: "", metadata: { analysisProvider: "fallback" } })).toBe("");
  });
  it("formats structured visual constraints without JSON or language switching", () => {
    expect(buildRecreationPrompt({ generationPrompt: "A tracking shot.", visual: { camera: { movement: "slow dolly", framing: "wide angle" } } })).toBe("A tracking shot.\n\nCamera and composition: movement: slow dolly; framing: wide angle");
  });
  it("preserves actual spoken lines and natural-language sound without appending raw audio or editing records", () => {
    const prompt = buildRecreationPrompt({ ...scene, generationPrompt: "男子走过长廊，轻柔钢琴伴奏，画面淡出。", dialogue: [{ start: 0, end: 2, text: "你好" }], audio: { music: "轻柔钢琴" }, transition: { out: "淡出" } });
    expect(prompt).toContain("start: 0; end: 2; text: 你好");
    expect(prompt).toContain("轻柔钢琴");
    expect(prompt).toContain("淡出");
    expect(prompt).not.toContain("声音:");
    expect(prompt).not.toContain("节奏与转场:");
  });
  it("omits missing sound and low-value edit metadata in new prompts", () => {
    const prompt = buildRecreationPrompt({ ...scene, audio: { transcript: "无", soundStyle: "未知" }, transition: { editing: { pacing: "缓慢", techniques: "硬切" } } });
    expect(prompt).not.toMatch(/transcript|soundStyle|editing|pacing|techniques|未知/);
  });
  it("cleans the known blocks in saved prompts without rewriting surrounding text or real dialogue", () => {
    const body = '手机随拍，人物走过长廊，脚步声回荡。人物说：“声音未知也没关系。”';
    const prompt = buildRecreationPrompt({ ...scene, generationPrompt: `${body}\n\n声音: transcript: 无; soundStyle: 未知\n\n节奏与转场: editing: pacing: 缓慢; techniques: 硬切`, metadata: { recreationPromptVersion: 1 } });
    expect(prompt).toBe(body);
  });
});
