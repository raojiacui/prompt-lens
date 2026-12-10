import { describe, expect, it } from "vitest";
import { googleFailure, moderationRetry } from "@/lib/safety/video-moderation-diagnostics";

describe("moderation diagnostics and retry policy", () => {
  it.each([400, 401, 403, 404, 413])("stops permanent HTTP %s errors", status => {
    expect(googleFailure("submit", {}, status).retryable).toBe(false);
  });
  it.each([408, 429, 500, 502, 503, 504])("allows bounded retry for HTTP %s", status => {
    expect(googleFailure("submit", {}, status).retryable).toBe(true);
  });
  it("uses exactly three backoff intervals after the initial attempt", () => {
    expect([0, 1, 2, 3].map(count => moderationRetry({ retryable: true }, count, 1000)))
      .toEqual([... [60000, 300000, 900000].map(delay => ({ retryAllowed: true, retryAfter: 1000 + delay })), { retryAllowed: false, retryAfter: undefined }]);
    expect(moderationRetry({ retryable: false }, 0, 1000).retryAllowed).toBe(false);
  });
  it("preserves structured Google causes without leaking free text", () => {
    const failure = googleFailure("submit", { error: { code: 403, status: "PERMISSION_DENIED", message: "private@example.com https://secret/video?token=secret", details: [{ reason: "SERVICE_DISABLED", metadata: { key: "secret" } }] } }, 403);
    expect(failure).toMatchObject({ googleStatus: "PERMISSION_DENIED", googleCode: 403, reason: "SERVICE_DISABLED" });
    expect(JSON.stringify(failure)).not.toMatch(/secret|example|https/);
  });
});
