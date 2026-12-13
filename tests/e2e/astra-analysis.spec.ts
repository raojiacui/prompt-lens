import { test, expect } from "@playwright/test";
import { createHmac } from "node:crypto";
import { quoteAnalysis } from "../../lib/billing/pricing-v6";
test.beforeEach(async ({ context }) => {
  const expiresAt = Date.now() + 3600_000;
  const session = { session: { id: "isolated-astra", userId: "fixture-user", token: "local-fixture", expiresAt: new Date(expiresAt).toISOString() }, user: { id: "fixture-user", name: "Test", email: "raojiacui@gmail.com" }, updatedAt: Date.now(), version: "1" };
  const signature = createHmac("sha256", "isolated-astra-browser-secret-123456789").update(JSON.stringify({ ...session, expiresAt })).digest("base64url");
  await context.addCookies([{ name: "better-auth.session_data", value: Buffer.from(JSON.stringify({ session, expiresAt, signature })).toString("base64url"), domain: "localhost", path: "/" }]);
});
for (const locale of ["zh", "en"]) for (const width of [390, 1440]) for (const payer of ["platform", "infistar", "kie"]) {
  test(`Astra selection and quote ${locale} ${width} ${payer}`, async ({ page, context }) => {
    const zh = locale === "zh";
    await page.setViewportSize({ width, height: 1100 });
    await context.addCookies([{ name: "NEXT_LOCALE", value: locale, domain: "localhost", path: "/" }]);
    const projectId = "11111111-1111-4111-8111-111111111111";
    let quoted: Record<string, unknown> | undefined;
    let confirmed = false;
    await page.route("**/api/**", async route => {
      const path = new URL(route.request().url()).pathname;
      let body: unknown = {};
      if (path.includes("/auth/get-session")) body = { user: { id: "fixture-user", email: "raojiacui@gmail.com", name: "Test" }, session: { id: "local", token: "local", expiresAt: "2099-01-01T00:00:00Z" } };
      else if (path === "/api/credits/me") body = { commercialConsumptionEnabled: true, mode: "byok", hasUserApiKey: true, byokProvider: payer === "platform" ? "kie" : payer, balance: 0, commercial: { enabled: true, credits: 500, rewrites: 20 }, trial: { remaining: 0 }, linkImports: { remaining: 10 } };
      else if (path === "/api/workflow/projects") body = route.request().method() === "POST" ? { project: { id: projectId } } : { projects: [] };
      else if (path === "/api/media/resolve-link") body = { mediaUrl: "http://localhost:3137/fixture.mp4", filename: "synthetic-video.mp4", mediaType: "video", duration: 10, platform: "douyin", metadata: { duration: 10 } };
      else if (path === "/api/commercial/analysis") {
        const data = route.request().postDataJSON();
        const scenes = [{ id: "one", startUs: 0, endUs: 10_000_000 }];
        if (data.action === "prepare") body = { id: "preview", durationUs: 10_000_000, scenes };
        else {
          quoted = data;
          body = { id: "astra-task", modelId: "gpt-6.3-astra", provider: payer === "platform" ? "kie" : payer, ...quoteAnalysis({ payer: data.payer, model: "astra", sourceDurationUs: 10_000_000, automaticSplit: true, paidSplitReusable: false, scenes }) };
        }
      } else if (path === "/api/commercial/tasks/astra-task") {
        if (route.request().method() === "POST") confirmed = true;
        body = { id: "astra-task", state: "running", phase: "analyzing", totalScenes: 1, completedScenes: 0 };
      }
      await route.fulfill({ json: body });
    });
    await page.goto("/dashboard?tab=analyze");
    const model = page.getByRole("combobox", { name: zh ? "分析模型" : "Analysis model", exact: true });
    await expect(model).toHaveValue("analysis-deepseek-v4-1-flash");
    await model.selectOption("analysis-gpt-6.3-astra");
    await page.getByTestId("analysis-action-row").getByRole("combobox").selectOption(payer === "platform" ? "platform" : "byok");
    await page.getByRole("tab", { name: zh ? "粘贴链接" : "Paste link" }).click();
    await page.getByLabel(zh ? "视频链接" : "Video link", { exact: true }).fill("https://v.douyin.com/synthetic/");
    await page.getByTestId("analysis-action-row").getByRole("button").click();
    const panel = page.getByRole("region", { name: zh ? "镜头选择与费用" : "Shots and analysis cost" });
    await expect(panel).toBeVisible();
    await expect(panel.getByText(/GPT-6.3 Astra/)).toBeVisible();
    const credits = payer === "platform" ? 47 : 2;
    const confirm = panel.getByRole("button", { name: zh ? `确认分析 · ${credits} 积分` : `Confirm analysis · ${credits} credits` });
    await expect(confirm).toBeEnabled();
    expect(quoted).toMatchObject({ model: "astra", modelId: "analysis-gpt-6.3-astra", payer: payer === "platform" ? "platform" : "byok_split" });
    if (payer === "platform") await expect(panel.getByText(zh ? /每镜头 40 积分/ : /40 credits per shot/)).toBeVisible();
    else await expect(panel.getByText(zh ? new RegExp(`模型费用由你的 ${payer === "infistar" ? "无限星河 Infistar" : "KIE"}`) : new RegExp(`Model fees are billed to your ${payer === "infistar" ? "Infistar" : "KIE"}`))).toBeVisible();
    await confirm.click();
    await expect.poll(() => confirmed).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}
