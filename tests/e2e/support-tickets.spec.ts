import { expect,test } from '@playwright/test';
import { supportFixture,supportPng } from './support-fixture';
for(const locale of ['zh','en'])for(const width of [1440,390])test(`support create and reply ${locale} ${width}`,async({page,context,baseURL})=>{
 const zh=locale==='zh';await page.setViewportSize({width,height:1000});const fixture=await supportFixture(page,context,baseURL!,locale);
 await page.goto('/dashboard?tab=tickets');
 await expect(page.getByRole('heading',{name:zh?'我的工单':'My tickets',exact:true})).toBeVisible();
 await expect(page.getByRole('heading',{name:zh?'还没有工单':'No tickets here yet'})).toBeVisible();
 await page.getByRole('button',{name:zh?'提交工单':'New ticket',exact:true}).first().click();
 const dialog=page.getByRole('dialog');
 await expect(dialog.getByRole('button',{name:zh?'提交工单':'Submit ticket',exact:true})).toBeDisabled();
 await dialog.getByLabel(zh?'问题描述':'Description',{exact:true}).fill('视频分析没有返回结果');
 await dialog.locator('input[type=file]').setInputFiles({name:'screenshot.png',mimeType:'image/png',buffer:supportPng});
 await expect(dialog.getByAltText(zh?'待上传截图':'Screenshot preview')).toBeVisible();
 await page.screenshot({path:`test-results/support-compose-${locale}-${width}.png`,fullPage:true});
 await dialog.getByRole('button',{name:zh?'提交工单':'Submit ticket',exact:true}).click();
 await expect(page.getByRole('heading',{name:'视频分析没有返回结果'})).toBeVisible();
 await expect(page.getByAltText(zh?'工单截图':'Ticket screenshot')).toBeVisible();
 expect(fixture.state.uploads).toBe(1);
 await page.getByLabel(zh?'补充说明':'Add a reply',{exact:true}).fill('补充：刷新后依旧没有结果');
 await page.getByRole('button',{name:zh?'发送补充':'Send reply'}).click();
 await expect(page.getByText('补充：刷新后依旧没有结果',{exact:true})).toBeVisible();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth)).toBe(false);
 await page.screenshot({path:`test-results/support-detail-${locale}-${width}.png`,fullPage:true});
});

test('admin replies with three-state control and no automatic refund',async({page,context,baseURL})=>{
 const fixture=await supportFixture(page,context,baseURL!,'zh',true);fixture.seedRefund();
 await page.goto('/admin/support');
 await page.getByRole('button',{name:/视频分析没有返回结果/}).click();
 await page.getByLabel('回复用户',{exact:true}).fill('已收到，正在核对原任务和扣费记录。');
 await page.getByLabel('处理状态',{exact:true}).selectOption('processing');
 await page.getByRole('button',{name:'回复并更新状态'}).click();
 await expect(page.getByText('已收到，正在核对原任务和扣费记录。',{exact:true})).toBeVisible();
 expect(fixture.state.actions).toHaveLength(1);
 expect(fixture.state.actions[0]).toMatchObject({status:'processing'});
});

test('owner switching to My tickets leaves the admin reply mode',async({page,context,baseURL})=>{
 const fixture=await supportFixture(page,context,baseURL!,'zh',true);fixture.seedRefund();
 await page.goto('/admin/support');
 await page.getByRole('button',{name:/视频分析没有返回结果/}).click();
 await expect(page.getByLabel('回复用户',{exact:true})).toBeVisible();
 await page.getByRole('link',{name:'我的工单',exact:true}).click();
 await expect(page).not.toHaveURL(/scope=admin/);
 await expect(page).not.toHaveURL(/ticketId=/);
 await page.getByRole('button',{name:/视频分析没有返回结果/}).click();
 await expect(page.getByLabel('补充说明',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'发送补充',exact:true})).toBeVisible();
 await expect(page.getByLabel('回复用户',{exact:true})).toHaveCount(0);
 await expect(page.getByLabel('处理状态',{exact:true})).toHaveCount(0);
});

test('legacy admin link opens separate inbox and non-admin access stays denied',async({page,context,baseURL})=>{
 await supportFixture(page,context,baseURL!,'zh',false);
 await page.goto('/dashboard?tab=tickets&scope=admin');
 await expect(page).toHaveURL(/\/admin\/support/);
 await expect(page.getByRole('heading',{name:'工单管理',exact:true})).toBeVisible();
 await expect(page.getByRole('alert').filter({hasText:'此页面仅管理员可访问'})).toBeVisible();
 await expect(page.getByLabel('回复用户',{exact:true})).toHaveCount(0);
});
