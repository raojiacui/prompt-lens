import { z } from "zod";
import { cleanGenerationPrompt } from "./recreation-prompt";

export const scriptContentSchema = z.object({
  format: z.literal("timed-prompts").optional(),
  title: z.string().max(500), summary: z.string().max(20000),
  globalStyle: z.string().max(10000), characters: z.string().max(10000),
  continuityNotes: z.string().max(10000),
  scenes: z.array(z.object({
    id: z.string().uuid(), sceneIndex: z.number().int().nonnegative(),
    startMs: z.number().int().nonnegative(), endMs: z.number().int().nonnegative(),
    text: z.string().max(30000),
  }).strict()).max(100),
}).strict().refine(value => JSON.stringify(value).length <= 180000, "SCRIPT_TOO_LONG")
  .refine(value => value.format !== "timed-prompts" || [value.globalStyle, value.characters, value.continuityNotes].every(field => !field.trim()), "SCRIPT_CONTEXT_NOT_INTEGRATED");
export type FullVideoScript = z.infer<typeof scriptContentSchema>;
export type ScriptRevision = { revision: number; content: FullVideoScript; savedAt: string };
export type ScriptCandidate = { requestId: string; fingerprint: string; sourceRevision: number; content: FullVideoScript; sceneIds: string[] };
export type ScriptDocument = ScriptRevision & { history: ScriptRevision[]; candidates: ScriptCandidate[]; expiresAt?: string; pending?: { taskKey: string; until: number }; analysisScript?: FullVideoScript };

type SourceScene = { id: string; sceneIndex: number; startTime: number; endTime: number };
type SourceVersion = {
  originalSceneId: string; generationPrompt: string; metadata?: Record<string, unknown>;
};
export function buildFullVideoScript(title: string, scenes: SourceScene[], versions: SourceVersion[], zh: boolean, storyOverview = "", preferConcise = true): FullVideoScript {
  const label = (cn: string, en: string) => zh ? cn : en;
  return scriptContentSchema.parse({
    format: "timed-prompts", title, summary: storyOverview.trim(), globalStyle: "", characters: "", continuityNotes: "",
    scenes: [...scenes].sort((a, b) => a.sceneIndex - b.sceneIndex).map(scene => {
      const v = versions.find(version => version.originalSceneId === scene.id);
      const detailed = cleanGenerationPrompt(v?.generationPrompt || "");
      const partial = !v || v.metadata?.analysisProvider === "fallback" || !detailed;
      const concise = v?.metadata?.fullScriptPrompt;
      const current = v?.metadata?.fullScriptPromptSource === v?.generationPrompt;
      return { id: scene.id, sceneIndex: scene.sceneIndex, startMs: Math.round(scene.startTime * 1000), endMs: Math.round(scene.endTime * 1000),
        text: partial ? label("此镜头分析未完成，暂无可靠脚本。", "Analysis is incomplete; no reliable script is available.")
          : preferConcise && current && typeof concise === "string" && concise.trim() ? cleanGenerationPrompt(concise) || detailed : detailed };
    }),
  });
}

export function validateScriptBoundaries(source: FullVideoScript, target: FullVideoScript) {
  if (source.scenes.length !== target.scenes.length || source.scenes.some((s, i) => {
    const t = target.scenes[i];
    return s.id !== t.id || s.sceneIndex !== t.sceneIndex || s.startMs !== t.startMs || s.endMs !== t.endMs;
  })) throw new Error("SCRIPT_BOUNDARY_MISMATCH");
}

// Only explicitly selected scene text may cross the model boundary back into the document.
export function scopeScriptCandidate(source: FullVideoScript, candidate: FullVideoScript, sceneIds: string[]): FullVideoScript {
  validateScriptBoundaries(source, candidate);
  if (!sceneIds.length) return candidate;
  if (new Set(sceneIds).size !== sceneIds.length || sceneIds.some(id => !source.scenes.some(s => s.id === id))) throw new Error("SCRIPT_INVALID_SCOPE");
  return { ...source, scenes: source.scenes.map((s, i) => sceneIds.includes(s.id) ? { ...s, text: candidate.scenes[i].text } : s) };
}

export function scriptTime(ms: number) {
  return `${String(Math.floor(ms / 60000)).padStart(2, "0")}:${(ms % 60000 / 1000).toFixed(3).padStart(6, "0")}`;
}

/** The same text is exported and submitted. Saved reports keep their context until explicitly refined. */
export function fullVideoScriptPrompt(content: FullVideoScript, zh = /[\u4e00-\u9fff]/u.test(content.summary + content.scenes.map(s => s.text).join(""))) {
  const label = (cn: string, en: string) => zh ? cn : en;
  const context = content.format === "timed-prompts" ? (content.summary.trim() ? [`${label("故事概述", "Story overview")}\n${content.summary.trim()}`] : []) : [
    content.title, content.summary, content.globalStyle, content.characters, content.continuityNotes,
  ].filter(value => value.trim());
  return [...context, ...content.scenes.map(s => `${label("镜头", "Shot")} ${s.sceneIndex}｜${scriptTime(s.startMs)}–${scriptTime(s.endMs)}\n${cleanGenerationPrompt(s.text)}`)].join("\n\n");
}

export function exportFullVideoScript(content: FullVideoScript, format: "md" | "txt" | "json", projectId: string, projectVersionId: string, revision: number, analysisScript?: FullVideoScript) {
  if (format === "json") return JSON.stringify({ projectId, sourceProjectVersionId: projectVersionId, revision, ...content, ...(analysisScript ? { analysisScript } : {}) }, null, 2);
  if (!analysisScript) return fullVideoScriptPrompt(content) + "\n";
  const zh = /[\u4e00-\u9fff]/u.test(content.summary + content.scenes.map(s => s.text).join(""));
  return `${zh ? "完整脚本" : "Full script"}\n\n${fullVideoScriptPrompt(analysisScript, zh)}\n\n${zh ? "生成提示词" : "Generation prompts"}\n\n${fullVideoScriptPrompt(content, zh)}\n`;
}
