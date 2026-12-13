import { expect, type Page, type BrowserContext } from "@playwright/test";
import { createHmac } from "node:crypto";
export const supportOrder='11111111-1111-4111-8111-111111111111';
export const supportTicket='22222222-2222-4222-8222-222222222222';
export const supportPng=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
export async function supportFixture(page:Page,context:BrowserContext,baseURL:string,locale='zh',admin=false){
 const host=new URL(baseURL).hostname;
 expect(['localhost','127.0.0.1']).toContain(host);
 const secret=process.env.SUPPORT_UI_TEST_AUTH_SECRET||process.env.PROVIDER_UI_TEST_AUTH_SECRET;
 if(secret){
   const expiresAt=Date.now()+3600_000,session={session:{id:'support-ui-local',userId:'fixture',token:'fixture',expiresAt:new Date(expiresAt).toISOString()},user:{id:'fixture',name:'Test',email:admin?'raojiacui@gmail.com':'raojinbo@gmail.com'},updatedAt:Date.now(),version:'1'};
   const signature=createHmac('sha256',secret).update(JSON.stringify({...session,expiresAt})).digest('base64url');
   await context.addCookies([{name:'better-auth.session_data',value:Buffer.from(JSON.stringify({session,expiresAt,signature})).toString('base64url'),domain:host,path:'/'}]);
 }
 await context.addCookies([{name:'NEXT_LOCALE',value:locale,domain:host,path:'/'}]);
 const now=new Date().toISOString();
 const state={tickets:[] as Record<string,any>[],messages:[] as Record<string,any>[],refund:null as Record<string,any>|null,actions:[] as Record<string,any>[],uploads:0};
 const order={id:supportOrder,packageId:'v6_trial_200',packageName:'体验包',status:'paid',amountCents:3490,currency:'cny',createdAt:now};
 const ticket=()=>({id:supportTicket,userId:'fixture',email:'raojinbo@gmail.com',name:'Customer',category:'error',status:'pending',subject:'视频分析没有返回结果',orderId:null,taskId:null,refundId:null,snapshot:{},createdAt:now,updatedAt:now,unread:true});
 await page.route('**/api/**',async route=>{
   const url=new URL(route.request().url()),path=url.pathname,method=route.request().method();
   if(path.includes('/auth/get-session'))return route.fulfill({json:{session:{id:'local-fixture',token:'local',expiresAt:'2099-01-01T00:00:00Z'},user:{id:'fixture',email:admin?'raojiacui@gmail.com':'raojinbo@gmail.com',name:'Test'}}});
   if(path==='/api/admin/me')return route.fulfill({json:{isAdmin:admin}});
   if(path==='/api/support/context')return route.fulfill({json:{orders:[order],tasks:[],ticketId:url.searchParams.get('orderId')&&state.tickets.length?supportTicket:null}});
   if(path==='/api/payments/account')return route.fulfill({json:{wallet:{credits:200,rewrites:20,heldCredits:0,heldRewrites:0},orders:[order],refunds:[],tasks:[]}});
   if(path==='/api/support/attachments'&&method==='POST'){state.uploads++;return route.fulfill({status:201,json:{id:'33333333-3333-4333-8333-333333333333'}});}
   if(path.startsWith('/api/support/attachments/'))return route.fulfill({contentType:'image/png',body:supportPng});
   if(path===`/api/support/tickets/${supportTicket}/refund`){
     const body=route.request().postDataJSON();state.actions.push(body);
     const refundState=body.action==='approve'||body.action==='query'?'succeeded':body.action==='reject'?'failed':'requested';
     state.refund={id:supportOrder,state:refundState,reason:'Purchased by mistake'};
     state.tickets[0].refundId=supportOrder;state.tickets[0].status=['succeeded','failed'].includes(refundState)?'completed':'pending';
     return route.fulfill({json:state.refund});
   }
   if(path==='/api/support/tickets'){
     if(method==='POST'){const body=route.request().postDataJSON();const row={...ticket(),...body,subject:body.body};state.tickets.push(row);state.messages.push({id:'message-1',authorRole:'customer',body:body.body,createdAt:now,attachments:(body.attachments||[]).map((id:string)=>({id,mime:'image/png'}))});return route.fulfill({status:201,json:row});}
     const tickets=state.tickets.filter(t=>!url.searchParams.get('status')||t.status===url.searchParams.get('status'));
     return route.fulfill({json:{tickets,total:tickets.length,unread:state.tickets.filter(t=>t.unread).length,pending:1,page:1}});
   }
   if(path===`/api/support/tickets/${supportTicket}`){
     if(method==='POST'){const body=route.request().postDataJSON();state.actions.push(body);state.messages.push({id:Math.random().toString(),authorRole:admin?'admin':'customer',body:body.body,createdAt:now,attachments:[]});state.tickets[0].status=admin?body.status:'pending';return route.fulfill({status:201,json:{id:'new-message'}});}
     return route.fulfill({json:{ticket:state.tickets[0],messages:state.messages,refund:state.refund,order:state.tickets[0]?.orderId?order:null}});
   }
   return route.fulfill({json:{wallet:{credits:200,rewrites:20,heldCredits:0,heldRewrites:0}}});
 });
 return {...state,state,seedRefund:(refundState='requested')=>{state.tickets.push({...ticket(),category:'refund',orderId:supportOrder,refundId:supportOrder});state.messages.push({id:'legacy-message',authorRole:'customer',body:'希望退回未使用套餐',createdAt:now,attachments:[]});state.refund={id:supportOrder,state:refundState,reason:'未使用套餐'};}};
}
