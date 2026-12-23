import { describe, expect, it } from "vitest";
import { isPartnerDialogPreview } from "@/lib/partner-dialog";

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
