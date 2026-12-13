import { afterEach, describe, expect, it, vi } from "vitest";
import { logServerFailure } from "@/lib/server-logging";

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });
describe("server failure diagnostics", () => {
  it("records correlation and redacts credentials and signed URLs", () => {
    const output = vi.spyOn(console, "error").mockImplementation(() => {});
    logServerFailure("test.secret", new Error("api_key=private-value https://storage.test/file?signature=secret"), { taskId: "task-a" });
    const serialized = JSON.stringify(output.mock.calls);
    expect(serialized).toContain("task-a");
    expect(serialized).toContain("[REDACTED]");
    expect(serialized).not.toContain("private-value");
    expect(serialized).not.toContain("signature=secret");
  });
  it("logs the first failure per task and aggregates polling duplicates for a minute", () => {
    vi.useFakeTimers();
    const output = vi.spyOn(console, "error").mockImplementation(() => {});
    const fail = (taskId: string) => logServerFailure("test.poll", new Error("timeout"), { taskId });
    fail("one"); fail("one"); fail("two");
    expect(output).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(60_001); fail("one");
    expect(output.mock.calls[2][1]).toMatchObject({ taskId: "one", suppressed: 1 });
  });
});
