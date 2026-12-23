import { test, expect, type Page } from "@playwright/test";
import { listModels } from "../../lib/ai/model-registry";
const invite="https://hiapi.ai/invite/prompt-lens";
async function fixture(page: Page, analysisCatalogReady?: Promise<void>) {
 const state={ preferred: "kie", keys: [{id:"kie",provider:"kie",isActive:true,apiKey:"kie-••••1234"}], rejectSave:true, catalog:"ok", submissions:[] as Record<string,unknown>[], catalogCalls:0 };
 await page.route("**/api/**",async route=>{
  const request=route.request(),url=new URL(request.url()),path=url.pathname;let body:unknown={};
  if(path.includes("/auth/get-session")) body={user:{id:"alice",name:"Test",email:"raojiacui@gmail.com"},session:{id:"local",token:"local",expiresAt:"2099-01-01T00:00:00Z"}};
  else if(path==="/api/settings/api-key") {
   if(request.method()==="POST") {if(state.rejectSave){state.rejectSave=false;return route.fulfill({status:400,json:{code:"KEY_VALIDATION_FAILED"}});} state.keys.push({id:"hiapi",provider:"hiapi",isActive:true,apiKey:"hiapi-••••5678"});}
   if(request.method()==="PATCH") state.preferred=request.postDataJSON().provider;
   body={apiKeys:state.keys,preferredProvider:state.preferred,success:true};
  } else if(path==="/api/credits/me") body={commercialConsumptionEnabled:true,mode:"byok",hasUserApiKey:true,byokProvider:state.preferred,balance:0,commercial:{enabled:true,credits:500,rewrites:5},trial:{remaining:0,isAdmin:false}};
  else if(path==="/api/commercial/config") body={commercialConsumptionEnabled:true};
  else if(path==="/api/workflow/projects") body={projects:[]};
  else if(path==="/api/generation-history") body={history:[]};
  else if(path==="/api/models") {
   state.catalogCalls++;
   if (url.searchParams.get("category") === "analysis") await analysisCatalogReady;
   if(state.catalog==="error") return route.fulfill({status:502,json:{code:"HIAPI_UPSTREAM_ERROR"}});
   body={provider:"hiapi",models:state.catalog==="empty"?[]:url.searchParams.get("category")==="analysis"?[{...listModels("analysis").find(m=>m.id==="analysis-deepseek-v4-1-flash")!,provider:"hiapi",providerModelId:"deepseek-v4.1-flash",displayName:"DeepSeek V4.1 Flash"}]:listModels("video_generation","hiapi")};
  } else if(path==="/api/generation-jobs"&&request.method()==="POST") {
   state.submissions.push(request.postDataJSON());return route.fulfill({status:504,json:{code:"HIAPI_TIMEOUT",outcome:"unknown",error:"Provider request timed out"}});
  }
  await route.fulfill({json:body});
 });return state;
}
for(const locale of ["zh","en"]) for(const width of [1440,390]) {
 test(`HiAPI key save, preference and referral ${locale} ${width}`,async({page,context,baseURL})=>{
  await page.setViewportSize({width,height:1100});await context.addCookies([{name:"NEXT_LOCALE",value:locale,domain:new URL(baseURL!).hostname,path:"/"}]);
  const state=await fixture(page);await page.goto("/dashboard?tab=settings");
  const card=page.getByRole("region",{name:"HiAPI",exact:true});
  await expect(card.locator(`a[href="${invite}"]`)).toBeVisible({timeout:15000});await expect(card.locator('img[src*="hiapi-logo"]')).toBeVisible();
  const input=page.getByPlaceholder(locale==="zh"?"输入 HiAPI API Key":"Enter your HiAPI API key");await input.fill("hiapi-fake-local-ui-key-long-enough");
  const save=card.getByRole("button",{name:locale==="zh"?"保存":"Save",exact:true});await save.click();
  await expect(card.getByRole("alert")).toBeVisible();await expect(input).toHaveValue("hiapi-fake-local-ui-key-long-enough");expect(state.preferred).toBe("kie");
  await save.click();await expect(card.getByText("hiapi-••••5678")).toBeVisible();expect(state.preferred).toBe("kie");
  await card.getByRole("button",{name:locale==="zh"?"设为首选":"Set as preferred",exact:true}).click();await expect.poll(()=>state.preferred).toBe("hiapi");
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  await page.screenshot({path:test.info().outputPath("hiapi-settings.png"),fullPage:true});
  await card.screenshot({path:test.info().outputPath("hiapi-card.png")});
 });
 test(`HiAPI video model permissions and unknown submission ${locale} ${width}`,async({page,context,baseURL})=>{
  await page.setViewportSize({width,height:1100});await context.addCookies([{name:"NEXT_LOCALE",value:locale,domain:new URL(baseURL!).hostname,path:"/"}]);
  const state=await fixture(page);state.preferred="hiapi";await page.goto("/dashboard?tab=video-gen&videoGenPrompt=A%20cat%20on%20a%20boat");
  await page.getByLabel(locale==="zh"?"费用来源":"Payment source").selectOption("byok");
  await expect(page.locator('select option[value="seedance-2.5/text-to-video"]')).toHaveCount(1);
  await expect(page.locator('select option[value="doubao-seedance-2.0-mini"]')).toHaveCount(0);
  const generate=page.getByRole("button",{name:locale==="zh"?/^生成视频/:/^Generate Video/i});await expect(generate).toBeEnabled();await generate.click();
  await expect.poll(()=>state.submissions.length).toBe(1);expect(state.submissions[0]).toMatchObject({provider:"hiapi",payer:"byok",model:"seedance-2.5/text-to-video"});
  await expect(page.getByText(locale==="zh"?/任务是否创建尚未确认/:/Check generation history or the provider before resubmitting/)).toBeVisible();
  await page.reload();await expect(page.getByText(locale==="zh"?/任务是否创建尚未确认/:/Check generation history or the provider before resubmitting/)).toBeVisible();expect(state.submissions).toHaveLength(1);
 });
 test(`HiAPI analysis lists shared models ${locale} ${width}`,async({page,context,baseURL})=>{
  await page.setViewportSize({width,height:1000});await context.addCookies([{name:"NEXT_LOCALE",value:locale,domain:new URL(baseURL!).hostname,path:"/"}]);
  const { promise: catalogReady, resolve: releaseCatalog } = Promise.withResolvers<void>();
  const state = await fixture(page, catalogReady);
  state.preferred = "hiapi";
  await page.goto("/dashboard?tab=analyze");
  const payer = page.getByLabel(locale === "zh" ? "费用来源" : "Payment source").first();
  const model = page.getByLabel(locale === "zh" ? "分析模型" : "Analysis model");
  try {
    await expect(payer).toHaveValue("platform");
    await expect.poll(() => state.catalogCalls).toBe(1);
    await payer.selectOption("byok");
    await expect(model).toBeDisabled();
    await expect(model.locator("option")).toHaveText([locale === "zh" ? "正在加载可用模型…" : "Loading available models…"]);
  } finally {
    releaseCatalog();
  }
  await expect(model.locator("option")).toHaveText(["DeepSeek V4.1 Flash"]);
  await expect(model).toBeEnabled();
  await payer.selectOption("platform");
  await expect(model.locator('option[value="analysis-deepseek-v4-1-flash"]')).toHaveCount(1);
  await payer.selectOption("byok");
  await expect(model).toHaveValue("analysis-deepseek-v4-1-flash");
  expect(state.catalogCalls).toBe(1);
 });
}
for(const catalog of ["empty","error"])test(`HiAPI ${catalog} catalog blocks submission and supports retry`,async({page,context,baseURL})=>{
 await context.addCookies([{name:"NEXT_LOCALE",value:"zh",domain:new URL(baseURL!).hostname,path:"/"}]);
 const state=await fixture(page);state.preferred="hiapi";state.catalog=catalog;await page.goto("/dashboard?tab=video-gen&videoGenPrompt=A%20cat");await page.getByLabel("费用来源").selectOption("byok");
 await expect(page.getByRole("button",{name:/^生成视频/})).toBeDisabled();const retry=page.getByRole("button",{name:"重试加载模型"});await expect(retry).toBeVisible();state.catalog="ok";await retry.click();await expect(page.getByRole("button",{name:/^生成视频/})).toBeEnabled();expect(state.submissions).toHaveLength(0);
});
