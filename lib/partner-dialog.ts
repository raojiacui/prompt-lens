export const PARTNER_DIALOG_DISMISS_KEY = "promptlens:partner-dialog-dismissed-on:v1";

/** Use the visitor's local calendar day, rather than a rolling 24-hour cooldown. */
export function partnerDialogDay(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

export function isPartnerDialogDismissed(value: string | null, now = new Date()) {
  return value === partnerDialogDay(now);
}

/** Temporary visual preview is restricted to the isolated V2 test project. */
export function isPartnerDialogPreview(projectId: string | undefined, enabled: string | undefined): boolean {
  return projectId === "prj_wGvOLlXsOzpVUGZiK3spsAIxXAjI" && enabled === "true";
}
