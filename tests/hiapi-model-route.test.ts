import { beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { assertHiapiAnalysisModel } from "@/lib/ai/hiapi-analysis-models";
import { generationChoices } from "@/lib/ai/generation-models";
const mocks = vi.hoisted(() => ({ session: vi.fn(), credential: vi.fn(), catalog: vi.fn() }));
vi.mock("@/lib/auth", () => ({ auth: { api: { getSession: mocks.session } } }));
vi.mock("@/lib/byok/credentials", () => ({ getUserCredential: mocks.credential }));
vi.mock("@/lib/ai/hiapi-client", async original => ({ ...await original<typeof import("@/lib/ai/hiapi-client")>(), listHiapiModels: mocks.catalog }));
import { GET } from "@/app/api/models/route";
const request = (category = "video_generation") => new NextRequest(`https://local.test/api/models?provider=hiapi&category=${category}`);
beforeEach(() => { vi.clearAllMocks(); mocks.session.mockResolvedValue({ user: { id: "alice" } }); mocks.credential.mockResolvedValue({ provider: "hiapi", apiKey: "private-catalog-key" }); });
it("requires a logged-in user and that user's saved key", async () => {
 mocks.session.mockResolvedValue(null); expect((await GET(request())).status).toBe(401); expect(mocks.credential).not.toHaveBeenCalled();
 mocks.session.mockResolvedValue({ user: { id: "alice" } }); mocks.credential.mockResolvedValue(null); expect((await GET(request())).status).toBe(400); expect(mocks.catalog).not.toHaveBeenCalled();
});
it("shows only the registered video models visible to the current key", async () => {
 mocks.catalog.mockResolvedValue([{ id: "wan3.0-video" }, { id: "unverified-model" }]);
 const response=await GET(request()); const body=await response.json();
 expect(body.models.map((m: { id: string }) => m.id)).toEqual(["hiapi-wan-3"]);
 expect(mocks.credential).toHaveBeenCalledWith("alice", "hiapi"); expect(response.headers.get("Cache-Control")).toBe("private, no-store");
 expect(JSON.stringify(body)).not.toContain("private-catalog-key");
});
it("lists the shared DeepSeek option and omits the HiAPI Gemini substitute", async () => {
 mocks.catalog.mockResolvedValue([{ id: "gemini-3.8-flash" }, { id: "deepseek-v4.1-flash" }]);
 const body=await (await GET(request("analysis"))).json();
 expect(body.models).toHaveLength(1); expect(body.models[0]).toMatchObject({ id: "analysis-deepseek-v4-1-flash", provider: "hiapi", providerModelId: "deepseek-v4.1-flash", displayName: "DeepSeek V4.1 Flash" });
});
it("does not fall back to other providers when the catalog is unavailable", async () => {
 mocks.catalog.mockRejectedValue(new Error("private upstream information"));
 const response=await GET(request()); expect(response.status).toBe(502); expect(await response.text()).not.toContain("private upstream");
});
it("keeps HiAPI generation BYOK-only", () => { expect(generationChoices("hiapi", "platform")).toEqual([]); expect(generationChoices("hiapi", "byok")).toHaveLength(5); });

it("rejects the Gemini substitute for new HiAPI analysis without blocking other providers", () => {
 expect(() => assertHiapiAnalysisModel("hiapi", "gemini-3-6-flash-openai")).toThrow("ANALYSIS_MODEL_UNAVAILABLE");
 expect(() => assertHiapiAnalysisModel("hiapi", "deepseek-v4-1-flash")).not.toThrow();
 expect(() => assertHiapiAnalysisModel("kie", "gemini-3-6-flash-openai")).not.toThrow();
});

it("offers Neon only when the HiAPI key lists it and preserves the canonical model ID", async () => {
 mocks.catalog.mockResolvedValue([{ id: "gemini-4-neon" }, { id: "gemini-4-neon@vertex" }]);
 const body = await (await GET(request("analysis"))).json();
 expect(body.models).toMatchObject([{ id: "hiapi-gemini-4-neon", providerModelId: "gemini-4-neon", displayName: "Gemini 4 Neon" }]);
 expect(() => assertHiapiAnalysisModel("hiapi", "gemini-4-neon")).not.toThrow();
 expect(() => assertHiapiAnalysisModel("kie", "gemini-4-neon")).toThrow("ANALYSIS_MODEL_UNAVAILABLE");
});
