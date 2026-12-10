import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ session: vi.fn(), credential: vi.fn(), moderation: vi.fn(), limit: vi.fn(), create: vi.fn(), status: vi.fn(), prompt: vi.fn() }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: mocks.session } } }));
vi.mock("@/lib/byok/credentials", () => ({ getUserCredential: mocks.credential }));
vi.mock("@/lib/safety/moderation-project", () => ({ isModerationProject: mocks.moderation }));
vi.mock("@/lib/utils/rate-limit", () => ({ checkRateLimit: mocks.limit }));
vi.mock("@/lib/safety/waffo-prompt-scan", () => ({ assertPromptAllowed: mocks.prompt, promptModerationHttpFailure: () => null }));
vi.mock("@/lib/ai/adapters/hiapi-image", () => ({ createHiapiImage: mocks.create, getHiapiImageStatus: mocks.status }));
import { POST, GET } from "@/app/api/image-generate/route";
const post = () => new NextRequest("https://app.test/api/image-generate", { method: "POST", body: JSON.stringify({ prompt: "An orange cat", model: "hiapi-nano-banana-2" }) });
const query = (receipt?: string) => new NextRequest(`https://app.test/api/image-generate?taskId=tk-hiapi-test${receipt ? `&receipt=${encodeURIComponent(receipt)}` : ""}`);
beforeEach(() => {
  vi.clearAllMocks(); vi.stubEnv("BETTER_AUTH_SECRET", "isolated-hiapi-image-receipt-secret");
  mocks.session.mockResolvedValue({ user: { id: "alice" } });
  mocks.credential.mockResolvedValue({ provider: "hiapi", apiKey: "same-provider-account-key" });
  mocks.moderation.mockReturnValue(false); mocks.limit.mockResolvedValue({ allowed: true });
  mocks.create.mockResolvedValue({ taskId: "tk-hiapi-test" }); mocks.status.mockResolvedValue({ state: "success", imageUrls: ["https://media.test/safe.png"] });
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
describe("HiAPI image route security", () => {
  it("requires login", async () => { mocks.session.mockResolvedValue(null); expect((await GET(query())).status).toBe(401); expect(mocks.status).not.toHaveBeenCalled(); });
  it.each(["submit", "poll"])("enforces required output moderation for %s", async mode => {
    mocks.moderation.mockReturnValue(true);
    const response = mode === "submit" ? await POST(post()) : await GET(query());
    expect(response.status).toBe(403); expect(await response.json()).toMatchObject({ code: "IMAGE_OUTPUT_MODERATION_UNAVAILABLE" });
    expect(mocks.create).not.toHaveBeenCalled(); expect(mocks.status).not.toHaveBeenCalled();
  });
  it("rejects an arbitrary upstream account task ID without a local receipt", async () => {
    expect((await GET(query())).status).toBe(403); expect(mocks.status).not.toHaveBeenCalled();
  });
  it("allows the submitting user and original key to poll", async () => {
    const body = await (await POST(post())).json(); expect(body.receipt).toEqual(expect.any(String));
    expect((await GET(query(body.receipt))).status).toBe(200); expect(mocks.status).toHaveBeenCalledWith("tk-hiapi-test", "same-provider-account-key");
  });
  it.each(["user", "key", "tamper", "expired"])("rejects a receipt with changed %s", async change => {
    const body = await (await POST(post())).json(); let receipt = body.receipt;
    if (change === "user") mocks.session.mockResolvedValue({ user: { id: "bob" } });
    if (change === "key") mocks.credential.mockResolvedValue({ provider: "hiapi", apiKey: "new-key-in-same-provider-account" });
    if (change === "tamper") receipt = `x${receipt}`;
    if (change === "expired") { const now = Date.now(); vi.spyOn(Date, "now").mockReturnValue(now + 8 * 86400000); }
    expect((await GET(query(receipt))).status).toBe(403); expect(mocks.status).not.toHaveBeenCalled();
  });
  it("checks signing configuration before a paid submission", async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", ""); expect((await POST(post())).status).toBe(503); expect(mocks.create).not.toHaveBeenCalled();
  });
});
