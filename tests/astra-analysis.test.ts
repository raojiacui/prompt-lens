import { afterEach, expect, it, vi } from "vitest";
import { requestProviderChat } from "@/lib/ai/provider-client";
import { listModels, resolveModelSelection, routeModel } from "@/lib/ai/model-registry";
const frame = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
const messages = [{ role: "system", content: "Return scene JSON" }, { role: "user", content: [{ type: "text", text: "Analyze this frame" }, { type: "image_url", image_url: { url: frame } }] }];
afterEach(() => vi.unstubAllGlobals());
it("offers Astra for manual analysis without changing the default or advertising native video", () => {
  expect(listModels("analysis")).toContainEqual(expect.objectContaining({ id: "analysis-gpt-6.3-astra", displayName: "GPT-6.3 Astra" }));
  expect(resolveModelSelection("analysis", { mode: "manual", modelId: "analysis-gpt-6.3-astra" }).model).toMatchObject({ providerModelId: "gpt-6.3-astra", capabilities: ["text", "image"] });
  expect(routeModel({ category: "analysis" })?.id).toBe("analysis-deepseek-v4-1-flash");
});
it("routes prepared frames through KIE Codex Responses with bounded medium reasoning", async () => {
  const fetcher = vi.fn().mockResolvedValue(Response.json({ status: "completed", output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "scene" }] }] }));
  vi.stubGlobal("fetch", fetcher);
  expect(await requestProviderChat({ provider: "kie", apiKey: "astra-kie-fixture", modelId: "gpt-6.3-astra", messages })).toBe("scene");
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0][0]).toBe("https://api.kie.ai/codex/v1/responses");
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({ model: "gpt-6.3-astra", reasoning: { effort: "medium" }, max_output_tokens: 8192, input: [{ role: "system" }, { role: "user", content: [{ type: "input_text" }, { type: "input_image", image_url: frame }] }] });
});
it("routes Infistar frames to its exact available Astra model without using KIE", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ data: [{ id: "gpt-6.3-astra" }] }))
    .mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "stop", message: { content: "scene" } }] }));
  vi.stubGlobal("fetch", fetcher);
  expect(await requestProviderChat({ provider: "infistar", apiKey: "astra-infistar-fixture", modelId: "gpt-6.3-astra", messages })).toBe("scene");
  expect(fetcher.mock.calls.map(call => call[0])).toEqual(["https://infistar.cc/v1/models", "https://infistar.cc/v1/chat/completions"]);
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toMatchObject({ model: "gpt-6.3-astra", messages, max_tokens: 8192, reasoning_effort: "medium", stream: false });
});
it("rejects truncated Infistar Astra output", async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ data: [{ id: "gpt-6.3-astra" }] }))
    .mockResolvedValueOnce(Response.json({ choices: [{ finish_reason: "length", message: { content: "partial" } }] }));
  vi.stubGlobal("fetch", fetcher);
  await expect(requestProviderChat({ provider: "infistar", apiKey: "astra-truncation-fixture", modelId: "gpt-6.3-astra", messages })).rejects.toMatchObject({ outcome: "confirmed_failure" });
  expect(fetcher).toHaveBeenCalledTimes(2);
});
