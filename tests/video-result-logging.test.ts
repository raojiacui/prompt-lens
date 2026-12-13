import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ status: vi.fn(), log: vi.fn() }));
vi.mock("@/lib/ai/video-client", () => ({ getProviderVideoStatus: mocks.status, createProviderVideo: vi.fn() }));
vi.mock("@/lib/server-logging", () => ({ logServerFailure: mocks.log }));
import { ConfiguredVideoProvider } from "@/lib/ai/video-provider";
beforeEach(() => vi.resetAllMocks());
it("reports success without a deliverable while preserving polling semantics", async () => {
  mocks.status.mockResolvedValue({ taskId: "original", state: "success", raw: {} });
  const result = await new ConfiguredVideoProvider("kie", "fixture").getStatus("original");
  expect(result.status).toBe("processing");
  expect(mocks.log).toHaveBeenCalledWith("video.generation.result_missing", expect.any(Error), { taskId: "original" });
});
it("rejects a result belonging to another task", async () => {
  mocks.status.mockResolvedValue({ taskId: "other", state: "success", videoUrl: "https://example.test/video", raw: {} });
  await expect(new ConfiguredVideoProvider("kie", "fixture").getStatus("original")).rejects.toThrow("GENERATION_RESULT_TASK_MISMATCH");
});
it("records an explicit provider failure rather than silently returning failed", async () => {
  mocks.status.mockResolvedValue({ taskId: "original", state: "fail", error: "provider rejected", raw: {} });
  expect((await new ConfiguredVideoProvider("kie", "fixture").getStatus("original")).status).toBe("failed");
  expect(mocks.log).toHaveBeenCalledWith("video.generation.provider_failed", expect.any(Error), { taskId: "original" });
});
