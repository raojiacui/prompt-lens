import { describe, expect, it } from "vitest";
import { isPartnerDialogDismissed, partnerDialogDay, isPartnerDialogPreview } from "@/lib/partner-dialog";

describe("daily partner dialog dismissal", () => {
  it("uses a zero-padded visitor-local calendar date", () => {
    expect(partnerDialogDay(new Date(2026, 0, 9, 23, 59))).toBe("2026-01-09");
  });
  it("hides only for the recorded local day", () => {
    expect(isPartnerDialogDismissed("2026-12-10", new Date(2026, 11, 10, 23, 59))).toBe(true);
    expect(isPartnerDialogDismissed("2026-12-10", new Date(2026, 11, 11, 0, 0))).toBe(false);
  });
  it("does not retain a rolling 24-hour dismissal across midnight", () => {
    const closedAt=new Date(2026, 11, 10, 23, 58), returnedAt=new Date(2026, 11, 11, 0, 2);
    expect(isPartnerDialogDismissed(partnerDialogDay(closedAt), returnedAt)).toBe(false);
  });
  it("allows the new year to show the dialog again", () => {
    expect(isPartnerDialogDismissed("2026-12-31", new Date(2027, 0, 1))).toBe(false);
  });
  it.each([null, "closed", "2026-12-9", "9999-12-31", "invalid"])("ignores missing, stale or invalid preference: %s", value => {
    expect(isPartnerDialogDismissed(value, new Date(2026, 11, 10))).toBe(false);
  });
});

describe("test-only partner preview", () => {
  it.each([
    ["prj_wGvOLlXsOzpVUGZiK3spsAIxXAjI", "true", true],
    ["prj_wGvOLlXsOzpVUGZiK3spsAIxXAjI", undefined, false],
    ["prj_LA38e0saqqVw1OkQ95AyoMx5vjIV", "true", false],
    [undefined, "true", false],
  ])("gates project %s flag %s", (project, flag, expected) => {
    expect(isPartnerDialogPreview(project, flag)).toBe(expected);
  });
});
