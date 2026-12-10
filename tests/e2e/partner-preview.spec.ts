import { expect, test } from "@playwright/test";
import { PARTNER_DIALOG_DISMISS_KEY } from "../../lib/partner-dialog";

test.skip(!process.env.PARTNER_DIALOG_PREVIEW_TEST, "Requires an isolated server with the preview flag enabled");
for (const locale of ["zh", "en"]) {
  test(`preview ignores daily dismissal and reopens only on reload ${locale}`, async ({ page, context }) => {
    await context.addCookies([{ name: "NEXT_LOCALE", value: locale, domain: "localhost", path: "/" }]);
    await page.addInitScript(key => localStorage.setItem(key, "2026-12-10"), PARTNER_DIALOG_DISMISS_KEY);
    await page.clock.setFixedTime(new Date("2026-12-10T08:00:00Z"));
    await page.goto("/");
    const modal = page.getByRole("dialog", { name: locale === "zh" ? "合作伙伴" : "Our partners" });
    await expect(modal).toBeVisible();
    await expect(modal.getByText(locale === "zh" ? "预览模式：刷新首页后重新显示" : "Preview: reload the homepage to show again")).toBeVisible();
    await page.keyboard.press("Escape"); await expect(modal).toBeHidden();
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))); await expect(modal).toBeHidden();
    expect(await page.evaluate(key => localStorage.getItem(key), PARTNER_DIALOG_DISMISS_KEY)).toBe("2026-12-10");
    await page.reload(); await expect(modal).toBeVisible();
    await modal.getByRole("button", { name: locale === "zh" ? "关闭" : "Close", exact: true }).click(); await expect(modal).toBeHidden();
    await page.reload(); await expect(modal).toBeVisible();
  });
}
