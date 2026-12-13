import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/internal/logging-check/route";

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
it("rejects missing, incorrect and unconfigured credentials without producing probe logs", async () => {
  const output = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("CRON_SECRET", "operator-fixture");
  for (const authorization of ["", "Bearer wrong", "Bearer same-length-wrong"]) {
    expect((await POST(new NextRequest("https://example.test/api/internal/logging-check", { method: "POST", headers: { authorization } }))).status).toBe(401);
  }
  vi.stubEnv("CRON_SECRET", "");
  expect((await POST(new NextRequest("https://example.test/api/internal/logging-check", { method: "POST" }))).status).toBe(401);
  expect(output).not.toHaveBeenCalled();
});
it("runs caught synthetic errors through the actual logger and redacts its fake secrets", async () => {
  vi.stubEnv("CRON_SECRET", "operator-fixture");
  const output = vi.spyOn(console, "error").mockImplementation(() => {});
  const response = await POST(new NextRequest("https://example.test/api/internal/logging-check", { method: "POST", headers: { authorization: "Bearer operator-fixture" } }));
  const body = await response.json();
  expect(body).toMatchObject({ synthetic: true, emitted: 3 });
  expect(output).toHaveBeenCalledTimes(3);
  for (const [event, detail] of output.mock.calls) {
    expect(event).toBe("observability.self_test");
    expect(detail).toMatchObject({ taskId: body.probeId, synthetic: true, diagnostic: { httpStatus: 502, providerCode: "SYNTHETIC_ONLY" } });
  }
  const text = JSON.stringify(output.mock.calls);
  expect(text).toContain("[REDACTED]");
  expect(text).toContain("[URL]");
  expect(text).not.toContain("synthetic-credential");
  expect(text).not.toContain("synthetic-signature");
  expect(text).not.toContain("operator-fixture");
});

it("accepts only a bounded, unexpired dedicated diagnostic token", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("CRON_SECRET", "");
  vi.stubEnv("LOGGING_CHECK_TOKEN", "temporary-fixture");
  const request = () => new NextRequest("https://example.test/api/internal/logging-check", { method: "POST", headers: { authorization: "Bearer temporary-fixture" } });
  for (const expiry of ["", "invalid", new Date(Date.now() - 1).toISOString(), new Date(Date.now() + 60 * 60_000).toISOString()]) {
    vi.stubEnv("LOGGING_CHECK_TOKEN_EXPIRES_AT", expiry);
    expect((await POST(request())).status).toBe(401);
  }
  vi.stubEnv("LOGGING_CHECK_TOKEN_EXPIRES_AT", new Date(Date.now() + 10 * 60_000).toISOString());
  expect((await POST(request())).status).toBe(200);
});
