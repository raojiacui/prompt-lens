import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildHiapiVideoTask, createHiapiVideo, getHiapiVideoStatus } from "@/lib/ai/adapters/hiapi-video";
import { buildHiapiImageTask, createHiapiImage, getHiapiImageStatus } from "@/lib/ai/adapters/hiapi-image";
import { classifyHiapiError, getHiapiTask, hiapiChatModel, hiapiErrorResponse, HiapiRequestError, listHiapiModels, requestHiapiChat, submitHiapiTask } from "@/lib/ai/hiapi-client";
import { isUserProvider, ownKeyPaymentLabel, providerName } from "@/lib/ai/providers";
import { getModelById, listModels } from "@/lib/ai/model-registry";
import { resolveGenerationModel } from "@/lib/ai/generation-models";
import { defaultVideoModel } from "@/lib/ai/video-provider";

const storage = vi.hoisted(() => ({ cleanup: vi.fn(), upload: vi.fn(), access: vi.fn(), sign: vi.fn() }));
vi.mock("@/lib/db", async () => ({ ...await import("@/lib/db/schema"), db: { insert: () => ({ values: (row: unknown) => ({ onConflictDoNothing: () => storage.cleanup(row) }) }) } }));
vi.mock("@/lib/cloudflare/r2", () => ({
  uploadToR2: storage.upload,
  getSignedUrlFromR2: storage.sign,
  extractR2Key: (url: string) => url.startsWith("https://media.example.test/") ? url.slice("https://media.example.test/".length) : null,
}));
vi.mock("@/lib/ai/reference-media-access", () => ({ assertReferenceMediaAccess: storage.access }));

const KEY = "hiapi-fixture-secret-key-000000";
const R2_IMAGE = "https://media.example.test/uploads/a.png";
const R2_IMAGE_2 = "https://media.example.test/uploads/b.png";
const R2_VIDEO = "https://media.example.test/uploads/ref.mp4";
const context = { userId: "alice" };

beforeEach(() => {
  vi.clearAllMocks();
  storage.access.mockResolvedValue(undefined);
  storage.sign.mockImplementation(async (key: string) => `https://signed.example.test/${key}?sig=1`);
  storage.upload.mockImplementation(async (_: unknown, key: string) => `https://media.example.test/${key}`);
});
afterEach(() => vi.unstubAllGlobals());

describe("provider registration", () => {
  it("registers HiAPI as a BYOK provider with its own models", () => {
    expect(isUserProvider("hiapi")).toBe(true);
    expect(providerName("hiapi")).toBe("HiAPI");
    expect(ownKeyPaymentLabel("hiapi", "en")).toBe("Own key · HiAPI");
    expect(ownKeyPaymentLabel("infistar", "en")).toBe("Own key · Infistar");
    expect(listModels("video_generation", "hiapi").map(model => model.id)).toEqual(["hiapi-seedance-2-5", "hiapi-kling-4-flash", "hiapi-veo-3-1-fast", "hiapi-veo-3-1-lite", "hiapi-wan-3"]);
    expect(listModels("image_generation", "hiapi").map(model => model.id)).toEqual(["hiapi-gpt-image-2", "hiapi-nano-banana-2", "hiapi-seedream-5-5"]);
    expect(listModels("video_generation", "kie").some(model => model.provider === "hiapi")).toBe(false);
    expect(defaultVideoModel("hiapi")).toBe("seedance-2.5/text-to-video");
    expect(defaultVideoModel("kie")).toBe("bytedance/seedance-2-fast");
  });
  it("resolves HiAPI video choices for each kind of reference material", () => {
    expect(resolveGenerationModel("wan3.0-video", { hasImages: true, hasVideo: true }).id).toBe("hiapi-wan-3");
    expect(() => resolveGenerationModel("seedance-2.5/text-to-video", { hasImages: false, hasVideo: true })).toThrow("GENERATION_MATERIALS_UNSUPPORTED");
    expect(() => resolveGenerationModel("veo-3.1-lite/text-to-video", { hasImages: false, hasVideo: true })).toThrow("GENERATION_MATERIALS_UNSUPPORTED");
  });
  it("maps the shared analysis model IDs onto HiAPI chat models", () => {
    expect(hiapiChatModel("deepseek-v4-1-flash")).toBe("deepseek-v4.1-flash");
    expect(hiapiChatModel("gemini-3-6-flash-openai")).toBe("gemini-3.8-flash");
    expect(hiapiChatModel("analysis-gemini-3-6-flash")).toBe("gemini-3.8-flash");
    expect(hiapiChatModel("glm-5.4")).toBe("glm-5.4");
  });
});

describe("video task mapping", () => {
  const none = { images: [] as string[] };
  it("maps Seedance 2.5 text, first-frame and multi-image requests", () => {
    expect(buildHiapiVideoTask({ prompt: "p", model: "seedance-2.5/text-to-video", duration: 4, resolution: "720P", aspectRatio: "16:9" }, none))
      .toEqual({ model: "seedance-2.5/text-to-video", input: { prompt: "p", duration: 4, resolution: "720p", aspect_ratio: "16:9", generate_audio: false } });
    expect(buildHiapiVideoTask({ prompt: "p", model: "hiapi-seedance-2-5", duration: 5, aspectRatio: "16:9", generateAudio: true }, { images: ["i1"] }))
      .toEqual({ model: "seedance-2.5/image-to-video", input: { prompt: "p", duration: 5, resolution: "720p", first_frame_url: "i1", generate_audio: true } });
    expect(buildHiapiVideoTask({ prompt: "p", model: "hiapi-seedance-2-5", duration: 5 }, { images: ["i1", "i2"] }).input).toMatchObject({ reference_image_urls: ["i1", "i2"] });
    expect(() => buildHiapiVideoTask({ prompt: "p", model: "hiapi-seedance-2-5", duration: 5 }, { images: ["i1"], video: "v1" })).toThrow("参考视频");
  });
  it("maps Kling 4.0 Flash to its image and reference routes", () => {
    expect(buildHiapiVideoTask({ prompt: "p", model: "hiapi-kling-4-flash", duration: 3, aspectRatio: "21:9" }, none))
      .toEqual({ model: "kling-4.0-flash/text-to-video", input: { prompt: "p", duration: 3, resolution: "720p", aspect_ratio: "21:9" } });
    expect(buildHiapiVideoTask({ prompt: "p", model: "hiapi-kling-4-flash", duration: 3 }, { images: ["i1"] }).model).toBe("kling-4.0-flash/image-to-video");
    expect(buildHiapiVideoTask({ prompt: "p", model: "hiapi-kling-4-flash", duration: 3 }, { images: ["i1", "i2"] }))
      .toEqual({ model: "kling-4.0-flash/reference-to-video", input: { prompt: "p", duration: 3, resolution: "720p", image_urls: ["i1", "i2"] } });
    expect(() => buildHiapiVideoTask({ prompt: "p", model: "hiapi-kling-4-flash", duration: 3 }, { images: [], video: "v1" })).toThrow("参考视频");
  });
  it("maps Veo 3.1 with negative prompt and seed, and one image only", () => {
    expect(buildHiapiVideoTask({ prompt: "p", model: "veo-3.1-fast/text-to-video", duration: 4, resolution: "1080p", negativePrompt: "blur", seed: 7 }, { images: ["i1"] }))
      .toEqual({ model: "veo-3.1-fast/image-to-video", input: { prompt: "p", duration: 4, resolution: "1080p", generate_audio: false, negative_prompt: "blur", seed: 7, image_url: "i1" } });
    expect(() => buildHiapiVideoTask({ prompt: "p", model: "hiapi-veo-3-1-lite", duration: 4 }, { images: ["i1", "i2"] })).toThrow("一张参考图");
    expect(() => buildHiapiVideoTask({ prompt: "p", model: "hiapi-veo-3-1-lite", duration: 5 }, none)).toThrow("时长");
  });
  it("maps Wan 3.0 first-frame and reference modes with its uppercase resolutions", () => {
    expect(buildHiapiVideoTask({ prompt: "p", model: "wan3.0-video", duration: 2, resolution: "480p" }, { images: ["i1"] }))
      .toEqual({ model: "wan3.0-video", input: { prompt: "p", duration: 2, resolution: "480P", audio: false, first_frame_url: "i1" } });
    expect(buildHiapiVideoTask({ prompt: "p", model: "wan3.0-video", duration: 2, resolution: "480p" }, { images: ["i1"], video: "v1" }).input)
      .toMatchObject({ reference_image_urls: ["i1"], reference_video_urls: ["v1"] });
  });
  it("rejects unverified parameters and other providers' models before any request", () => {
    expect(() => buildHiapiVideoTask({ prompt: "p", model: "hiapi-seedance-2-5", duration: 5, cameraFixed: true }, none)).toThrow(HiapiRequestError);
    expect(() => buildHiapiVideoTask({ prompt: "p", model: "hiapi-seedance-2-5", duration: 5, negativePrompt: "x" }, none)).toThrow("反向提示词");
    expect(() => buildHiapiVideoTask({ prompt: "p", model: "bytedance/seedance-2-fast", duration: 5 }, none)).toThrow("HiAPI 支持的视频模型");
  });
});

describe("image task mapping", () => {
  it("maps text-to-image and image-to-image for each model", () => {
    expect(buildHiapiImageTask({ prompt: "p", model: "hiapi-gpt-image-2", aspectRatio: "16:9", resolution: "2k" }, []))
      .toEqual({ model: "gpt-image-2/text-to-image", input: { prompt: "p", resolution: "2K", aspect_ratio: "16:9" } });
    expect(buildHiapiImageTask({ prompt: "p", model: "gpt-image-2/text-to-image" }, ["i1"]))
      .toEqual({ model: "gpt-image-2/image-to-image", input: { prompt: "p", resolution: "1K", input_urls: ["i1"] } });
    expect(buildHiapiImageTask({ prompt: "p" }, ["i1"])).toEqual({ model: "nano-banana-2", input: { prompt: "p", resolution: "1K", image_input: ["i1"] } });
    expect(buildHiapiImageTask({ prompt: "p", model: "seedream-5.5", resolution: "1.5k", aspectRatio: "1:1" }, ["i1"]))
      .toEqual({ model: "seedream-5.5", input: { prompt: "p", size: "1.5K", aspect_ratio: "1:1", image_urls: ["i1"] } });
  });
  it("rejects option combinations HiAPI documents as unsupported", () => {
    expect(() => buildHiapiImageTask({ prompt: "p", model: "hiapi-gpt-image-2", resolution: "2K" }, [])).toThrow("自动比例只支持 1K");
    expect(() => buildHiapiImageTask({ prompt: "p", model: "hiapi-gpt-image-2", aspectRatio: "1:1", resolution: "4K" }, [])).toThrow("4K");
    expect(() => buildHiapiImageTask({ prompt: "p", model: "hiapi-seedream-5-5", resolution: "4K" }, [])).toThrow("分辨率");
    expect(() => buildHiapiImageTask({ prompt: "p", model: "hiapi-seedream-5-5" }, Array(11).fill("i"))).toThrow("最多接收 10 张");
    expect(() => buildHiapiImageTask({ prompt: "p", model: "hiapi-seedance-2-5" }, [])).toThrow("图片模型");
  });
});

describe("HTTP client and error handling", () => {
  it("classifies HiAPI public error codes and statuses", () => {
    expect(classifyHiapiError(401, "permission_denied")).toBe("invalid_key");
    expect(classifyHiapiError(402, "INSUFFICIENT_QUOTA")).toBe("insufficient_balance");
    expect(classifyHiapiError(402, "insufficient_quota")).toBe("insufficient_balance");
    expect(classifyHiapiError(429, "RATE_LIMITED")).toBe("rate_limited");
    expect(classifyHiapiError(400, "MODEL_UNAVAILABLE")).toBe("model_unavailable");
    expect(classifyHiapiError(400, "model_not_found")).toBe("model_unavailable");
    expect(classifyHiapiError(400, "INVALID_REQUEST")).toBe("invalid_request");
    expect(classifyHiapiError(400, "CONTENT_POLICY_VIOLATION")).toBe("content_rejected");
    expect(classifyHiapiError(404, "TASK_NOT_FOUND")).toBe("task_not_found");
    expect(classifyHiapiError(503, "TEMPORARILY_UNAVAILABLE")).toBe("upstream_error");
  });
  it.each([
    [401, { error: { code: "permission_denied", message: "This API key is invalid. request id: private" } }, 401, "HIAPI_INVALID_KEY"],
    [402, { code: 402, data: null, error_code: "INSUFFICIENT_QUOTA", message: "insufficient quota" }, 402, "HIAPI_INSUFFICIENT_BALANCE"],
    [429, { code: 429, data: null, error_code: "RATE_LIMITED", message: "too many requests" }, 429, "HIAPI_RATE_LIMITED"],
    [400, { code: 400, data: null, error_code: "INVALID_REQUEST", message: "invalid input: prompt private text" }, 400, "HIAPI_INVALID_REQUEST"],
    [502, { code: 502, data: null, error_code: "UPSTREAM_UNAVAILABLE", message: "upstream" }, 502, "HIAPI_UPSTREAM_ERROR"],
  ])("maps HTTP %s to a stable, user-safe route error", async (httpStatus, body, routeStatus, code) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json(body, { status: httpStatus })));
    const error = await submitHiapiTask(KEY, "nano-banana-2", { prompt: "p" }).catch(e => e);
    const response = hiapiErrorResponse(error)!;
    expect(response).toMatchObject({ status: routeStatus, body: { code } });
    expect(JSON.stringify(response)).not.toMatch(/private|request id|fixture-secret/);
    expect(error.message).not.toContain(KEY);
  });
  it("treats an interrupted submission as unknown so callers never blindly resubmit", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Object.assign(new Error("timed out"), { name: "TimeoutError" })));
    const error = await submitHiapiTask(KEY, "nano-banana-2", { prompt: "p" }).catch(e => e);
    expect(error).toMatchObject({ kind: "timeout", outcome: "unknown" });
    expect(hiapiErrorResponse(error)?.status).toBe(504);
    expect(hiapiErrorResponse(error)?.body).toMatchObject({ outcome: "unknown" });
  });
  it("submits tasks with the Bearer key and the documented body", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ code: 200, data: { taskId: "tk-hiapi-1" } }));
    vi.stubGlobal("fetch", fetcher);
    expect(await submitHiapiTask(KEY, "nano-banana-2", { prompt: "p" })).toMatchObject({ taskId: "tk-hiapi-1" });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe("https://api.hiapi.sh/v1/tasks");
    expect(init).toMatchObject({ method: "POST", redirect: "error", headers: { Authorization: `Bearer ${KEY}` } });
    expect(JSON.parse(init.body)).toEqual({ model: "nano-banana-2", input: { prompt: "p" } });
  });
  it("honours HIAPI_API_BASE_URL", async () => {
    vi.stubEnv("HIAPI_API_BASE_URL", "https://hiapi.example.test/v1/");
    const fetcher = vi.fn().mockResolvedValue(Response.json({ data: [{ id: "nano-banana-2" }, { bad: true }] }));
    vi.stubGlobal("fetch", fetcher);
    expect(await listHiapiModels("another-key-for-cache", { refresh: true })).toEqual([{ id: "nano-banana-2" }]);
    expect(fetcher.mock.calls[0][0]).toBe("https://hiapi.example.test/v1/models");
    vi.unstubAllEnvs();
  });
  it("maps every documented task status", async () => {
    for (const [status, state] of [["queued", "queued"], ["handling", "processing"], ["archiving", "processing"], ["success", "success"], ["fail", "fail"]]) {
      vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({ code: 200, data: { taskId: "tk-1", status } })));
      expect((await getHiapiTask(KEY, "tk-1")).state).toBe(state);
    }
  });
  it("returns chat text and rejects empty answers", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ choices: [{ message: { content: "ok" } }] })).mockResolvedValueOnce(Response.json({ choices: [{ message: { content: null } }] })));
    expect(await requestHiapiChat({ apiKey: KEY, modelId: "deepseek-v4-1-flash", messages: [{ role: "user", content: "hi" }] })).toBe("ok");
    await expect(requestHiapiChat({ apiKey: KEY, modelId: "deepseek-v4-1-flash", messages: [] })).rejects.toThrow("empty");
  });
});

describe("task submission and result delivery", () => {
  it("signs owned reference media before submitting and never forwards foreign hosts", async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json({ code: 200, data: { taskId: "tk-video" } }));
    vi.stubGlobal("fetch", fetcher);
    await createHiapiVideo({ prompt: "p", model: "hiapi-wan-3", duration: 5, resolution: "720p", imageUrls: [R2_IMAGE], referenceVideoUrl: R2_VIDEO }, KEY, context);
    expect(storage.access).toHaveBeenCalledWith(context, R2_IMAGE, "image");
    expect(storage.access).toHaveBeenCalledWith(context, R2_VIDEO, "video");
    expect(JSON.parse(fetcher.mock.calls[0][1].body).input).toMatchObject({
      reference_image_urls: ["https://signed.example.test/uploads/a.png?sig=1"], reference_video_urls: ["https://signed.example.test/uploads/ref.mp4?sig=1"],
    });
    await expect(createHiapiImage({ prompt: "p", imageUrls: ["https://elsewhere.example.test/x.png"] }, KEY, context)).rejects.toThrow("当前站点上传");
    await expect(createHiapiImage({ prompt: "p", imageUrls: [R2_IMAGE] }, KEY)).rejects.toThrow("账户上下文");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("rejects media that is not the user's before any HiAPI request", async () => {
    storage.access.mockRejectedValue(new Error("UPLOAD_NOT_OWNED"));
    const fetcher = vi.fn();
    vi.stubGlobal("fetch", fetcher);
    await expect(createHiapiImage({ prompt: "p", imageUrls: [R2_IMAGE, R2_IMAGE_2] }, KEY, context)).rejects.toThrow("不属于当前账户");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("copies an expiring video result into our storage under a stable key", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json({ code: 200, data: { taskId: "tk-video", status: "success", output: [{ type: "video", url: "https://temp.hiapi.sh/v.mp4", expireAt: 1 }] } }))
      .mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "video/mp4" } })));
    const status = await getHiapiVideoStatus("tk-video", KEY);
    expect(status).toMatchObject({ state: "success", taskId: "tk-video" });
    const key = storage.upload.mock.calls[0][1] as string;
    expect(key).toMatch(/^generated\/hiapi\/[0-9a-f]{32}-0\.mp4$/);
    expect(status.videoUrl).toBe(`https://media.example.test/${key}`);
    expect(storage.cleanup).toHaveBeenCalledWith(expect.objectContaining({ storageKey: key }));
  });
  it("downloads results only from HiAPI's result host and never follows redirects", async () => {
    for (const url of ["https://169.254.169.254/latest.mp4", "http://temp.hiapi.sh/v.mp4", "https://temp.hiapi.sh.evil.test/v.mp4", "https://temp.hiapi.sh:8443/v.mp4"]) {
      const fetcher = vi.fn().mockResolvedValueOnce(Response.json({ code: 200, data: { taskId: "tk-x", status: "success", output: [{ type: "video", url }] } }));
      vi.stubGlobal("fetch", fetcher);
      await expect(getHiapiVideoStatus("tk-x", KEY)).rejects.toThrow("非预期的结果地址");
      expect(fetcher).toHaveBeenCalledTimes(1);
    }
    const fetcher = vi.fn()
      .mockResolvedValueOnce(Response.json({ code: 200, data: { taskId: "tk-r", status: "success", output: [{ type: "video", url: "https://temp.hiapi.sh/v.mp4" }] } }))
      .mockRejectedValueOnce(new TypeError("fetch failed: redirect mode is set to error"));
    vi.stubGlobal("fetch", fetcher);
    await expect(getHiapiVideoStatus("tk-r", KEY)).rejects.toMatchObject({ kind: "upstream_error" });
    expect(fetcher.mock.calls[1][1]).toMatchObject({ redirect: "error" });
    expect(storage.upload).not.toHaveBeenCalled();
  });
  it("stops waiting on tasks that stay unfinished past the deadline", async () => {
    const created = Math.floor(Date.now() / 1000);
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json({ code: 200, data: { taskId: "tk-old", status: "handling", created: created - 3 * 3600 } }))
      .mockResolvedValueOnce(Response.json({ code: 200, data: { taskId: "tk-new", status: "some-future-state", created } })));
    const old = await getHiapiVideoStatus("tk-old", KEY);
    expect(old).toMatchObject({ state: "fail" });
    expect(old.error).toContain("2 小时");
    expect((await getHiapiVideoStatus("tk-new", KEY)).state).toBe("generating");
  });
  it("reports failed and in-progress tasks without leaking upstream messages", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json({ code: 200, data: { taskId: "tk-f", status: "fail", error: { code: "CONTENT_POLICY_VIOLATION", message: "private prompt text" } } }))
      .mockResolvedValueOnce(Response.json({ code: 200, data: { taskId: "tk-q", status: "queued" } })));
    const failed = await getHiapiImageStatus("tk-f", KEY);
    expect(failed.state).toBe("fail");
    expect(failed.error).toContain("内容安全");
    expect(failed.error).not.toContain("private");
    expect((await getHiapiVideoStatus("tk-q", KEY)).state).toBe("generating");
  });
  it("rejects a result that is not the expected media type", async () => {
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(Response.json({ code: 200, data: { taskId: "tk-i", status: "success", output: [{ type: "image", url: "https://temp.hiapi.sh/i.png" }] } }))
      .mockResolvedValueOnce(new Response("<html>", { headers: { "content-type": "text/html" } })));
    await expect(getHiapiImageStatus("tk-i", KEY)).rejects.toMatchObject({ kind: "upstream_error" });
    expect(storage.upload).not.toHaveBeenCalled();
  });
});

it("keeps registry lookups unambiguous across providers", () => {
  for (const model of listModels(undefined, "hiapi")) expect(getModelById(model.providerModelId)?.provider).toBe("hiapi");
});
