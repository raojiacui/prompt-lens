import {test,expect} from '@playwright/test';
import {supportFixture,supportTicket} from './support-fixture';
for(const width of [1440,390]) for(const decision of ['approve','reject']) test(`unified refund review ${decision} ${width}`,async({page,context,baseURL})=>{
 await page.setViewportSize({width,height:1000});const fixture=await supportFixture(page,context,baseURL!,'zh',true);fixture.seedRefund();
 await page.goto(`/dashboard?tab=tickets&scope=admin&ticketId=${supportTicket}`);
 const button=page.getByRole('button',{name:decision==='approve'?'同意并执行退款':'拒绝并恢复权益'});
 await expect(button).toBeDisabled();await page.getByLabel('审核备注（必填）').fill('核对无使用记录，可以办理');
 await expect(button).toBeDisabled();await page.getByRole('checkbox',{name:/已沟通并核对订单/}).check();
 await expect(button).toBeEnabled();await page.screenshot({path:`test-results/unified-refund-${decision}-${width}.png`,fullPage:true});await button.click();
 await expect(page.getByText(decision==='approve'?'退款成功':'申请未通过或退款未成功，请查看客服说明',{exact:true})).toBeVisible();
 expect(fixture.state.actions).toHaveLength(1);expect(fixture.state.actions[0]).toMatchObject({action:decision,customerContacted:true,approveConfirmed:true});
 expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
});

test("homepage lists support WeChat and partnership email", async ({ page, context, baseURL }) => {
  await supportFixture(page,context,baseURL!,"zh");
  await page.goto("/");
  const popup=page.getByRole("dialog",{name:"合作伙伴"});
  if(await popup.isVisible())await popup.getByRole("button").first().click();
  const support = page.locator("#support");
  await expect(support.getByText(/13117177652/)).toBeVisible();
  await expect(page.locator('a[href="mailto:489543971@qq.com"]')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await support.scrollIntoViewIfNeeded();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await page.screenshot({ path: "test-results/support-footer-mobile.png", fullPage: false });
});


for(const width of [1440,390]) test(`query refund inside support ${width}`,async({page,context,baseURL})=>{
 await page.setViewportSize({width,height:1000});const fixture=await supportFixture(page,context,baseURL!,'zh',true);fixture.seedRefund('review');
 await page.goto(`/dashboard?tab=tickets&scope=admin&ticketId=${supportTicket}`);
 await page.getByRole('button',{name:'查询退款结果'}).click();await expect(page.getByText('退款成功',{exact:true})).toBeVisible();
 expect(fixture.state.actions).toEqual([{action:'query',note:'',customerContacted:false,approveConfirmed:false}]);
});
