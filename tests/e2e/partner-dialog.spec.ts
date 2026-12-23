import { expect, test, type BrowserContext, type Page } from "@playwright/test";

const title = (locale = "zh") => locale === "zh" ? "合作伙伴" : "Our partners";
const closeName = (locale = "zh") => locale === "zh" ? "关闭合作伙伴弹窗" : "Dismiss partner dialog";
const dialog = (page: Page, locale = "zh") => page.getByRole("dialog", { name: title(locale) });
async function prepare(page: Page, context: BrowserContext, locale = "zh", width = 1440) {
  await page.setViewportSize({ width, height: width < 500 ? 760 : 1000 });
  await context.addCookies([{ name: "NEXT_LOCALE", value: locale, domain: "localhost", path: "/" }]);
}

for (const locale of ["zh", "en"]) for (const width of [1440, 390]) {
  test(`three partner modal, referral links and responsive layout ${locale} ${width}`, async ({ page, context }) => {
    await prepare(page, context, locale, width);
    await context.addCookies([{ name: "promptlens-infistar-announcement-v1", value: "closed", domain: "localhost", path: "/" }]);
    await page.goto("/"); const modal = dialog(page, locale); await expect(modal).toBeVisible();
    await expect(modal).toHaveAttribute("aria-modal", "true");
    const links = [["Infistar", "https://www.infistar.cc/register?aff=PROMPTLENS&ref_source=link"], ["KIE", "https://kie.ai?ref=082d122f93c37c64ad05646afa7280bf"], ["HiAPI", "https://hiapi.ai/invite/prompt-lens"]];
    await expect(modal.getByText(locale === "zh" ? "新伙伴" : "New partner", { exact: true })).toHaveCount(0);
    const bounds = (await modal.boundingBox())!;
    expect(bounds.width).toBeLessThanOrEqual(560);
    expect(bounds.height).toBeLessThanOrEqual(Math.min(680, page.viewportSize()!.height * 0.85) + 1);
    const positions: Array<{top: number; height: number}> = [];
    for (const [name, href] of links) {
      const card = modal.getByRole("article", { name, exact: true });
      await card.scrollIntoViewIfNeeded();
      if (name === "Infistar") {
        await expect(card.getByText(/Claude Code|coding tools/)).toBeVisible();
        await expect(card.getByText(locale === "zh" ? /0.1 折/ : /99% off/).first()).toBeVisible();
        await expect(card.getByText(/¥5/)).toBeVisible();
      }
      if (name === "KIE") {
        await expect(card.getByText(/Veo/)).toBeVisible();
        await expect(card.getByText(/Claude Code|Codex/)).toHaveCount(0);
        await expect(card.getByText(locale === "zh" ? /登录并创建 API Key/ : /signing in and creating an API key/)).toBeVisible();
      }
      if (name === "HiAPI") {
        await expect(card.getByText(/MCP/)).toBeVisible();
        await expect(card.getByText(locale === "zh" ? /无需兑换码/ : /no redemption code/)).toBeVisible();
      }
      const links = card.getByRole("link");
      await expect(links).toHaveCount(2);
      for (const link of await links.all()) {
        await expect(link).toHaveAttribute("href", href);
        await expect(link).toHaveAttribute("target", "_blank");
        await expect(link).toHaveAttribute("rel", /sponsored/);
      }
      await expect.poll(() => card.locator("img").evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
      positions.push(await card.evaluate(element => ({ top: (element as HTMLElement).offsetTop, height: element.clientHeight })));
      await expect(modal.getByRole("button", { name: closeName(locale) })).toBeInViewport();
      await expect(modal.getByRole("button", { name: locale === "zh" ? "关闭" : "Close", exact: true })).toBeInViewport();
    }
    // Every viewport keeps the requested vertical order, including the third provider.
    expect(await modal.getByRole("article").evaluateAll(elements => elements.map(element => element.getAttribute("aria-label")))).toEqual(["Infistar", "KIE", "HiAPI"]);
    for (let index = 0; index < positions.length - 1; index++) {
      expect(positions[index].top + positions[index].height).toBeLessThanOrEqual(positions[index + 1].top);
    }
    expect(await modal.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (locale === "en") expect(await modal.innerText()).not.toMatch(/\p{Script=Han}/u);
    await modal.getByRole("article", { name: "Infistar", exact: true }).evaluate(element => element.scrollIntoView({ block: "start" }));
    await page.screenshot({ path: test.info().outputPath(`partners-${locale}-${width}.png`) });
    await modal.getByRole("button", { name: closeName(locale) }).click(); await expect(modal).toBeHidden();
  });
}

test("reloading an open or dismissed dialog stays quiet until the next homepage entry", async ({ page, context }) => {
  await prepare(page, context);
  await page.goto("/");
  const modal = dialog(page);
  await expect(modal).toBeVisible();
  await page.reload();
  await expect(modal).toBeHidden();
  await page.reload();
  await expect(modal).toBeHidden();
  await page.goto("/privacy");
  await page.goto("/");
  await expect(modal).toBeVisible();
  await modal.getByRole("button", { name: closeName() }).click();
  await page.reload();
  await expect(modal).toBeHidden();
  const newTab = await context.newPage();
  await newTab.goto("/");
  await expect(dialog(newTab)).toBeVisible();
});

test("a restored homepage shows the dialog on history return", async ({ page, context }) => {
  await prepare(page, context);
  await page.goto("/");
  await dialog(page).getByRole("button", { name: closeName() }).click();
  await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
  await expect(dialog(page)).toBeVisible();
});

test("Escape closes and remembers the choice, with modal focus and scroll restoration", async ({ page, context }) => {
  await prepare(page, context); await page.goto("/"); const modal=dialog(page); const close=modal.getByRole("button", { name: closeName() });
  await expect(modal).toBeVisible(); await expect(close).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.style.overflow)).toBe("hidden");
  await page.keyboard.press("Tab"); await expect(modal.getByRole("article", { name: "Infistar", exact: true }).getByRole("link", { name: /Infistar/ })).toBeFocused();
  await page.keyboard.press("Shift+Tab"); await expect(close).toBeFocused(); await page.keyboard.press("Escape"); await expect(modal).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.style.overflow)).not.toBe("hidden");
  await page.reload(); await expect(modal).toBeHidden();
});

test("the footer button dismisses the dialog without reopening on reload", async ({ page, context }) => {
  await prepare(page, context); await page.goto("/"); await dialog(page).getByRole("button", { name: "关闭", exact: true }).click(); await expect(dialog(page)).toBeHidden();
  await page.reload(); await expect(dialog(page)).toBeHidden();
});
