import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { beforeAll, afterAll, beforeEach, it, expect, vi } from "vitest";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import * as schema from "@/lib/db/schema";
const state=vi.hoisted(()=>({db:null as unknown,session:vi.fn(),admin:vi.fn(),save:vi.fn(),read:vi.fn()}));
vi.mock('@/lib/db',async()=>({...await import('@/lib/db/schema'),get db(){return state.db;}}));
vi.mock('@/lib/auth',()=>({auth:{api:{getSession:state.session}},getAdminUserFromHeaders:state.admin}));
import { createTicket, listTickets, replyTicket, ticketDetail } from "@/lib/support/service";
import { encryptScreenshot, decryptScreenshot, readScreenshotUpload } from "@/lib/support/screenshots";
import { POST as createRoute } from "@/app/api/support/tickets/route";
import { GET as detailRoute } from "@/app/api/support/tickets/[id]/route";
import { GET as attachmentRoute } from "@/app/api/support/attachments/[id]/route";
const pg=new PGlite(),db=drizzle(pg,{schema});state.db=db;
const customer=randomUUID(),other=randomUUID(),admin=randomUUID();
beforeAll(async()=>{
 await pg.exec('CREATE ROLE anon; CREATE ROLE authenticated;');
 const journal=JSON.parse(readFileSync('drizzle/meta/_journal.json','utf8'));
 for(const item of journal.entries)await pg.exec(readFileSync(`drizzle/${item.tag}.sql`,'utf8').split('--> statement-breakpoint').join('\n'));
 await db.insert(schema.user).values([customer,other,admin].map((id,i)=>({id,email:`support-${i}@example.test`,name:'Test',emailVerified:true})));
},30000);
beforeEach(async()=>{
 vi.unstubAllEnvs();vi.stubEnv('BYOK_ENCRYPTION_KEY','test-support-key-test-support-key-test-support-key');
 await pg.exec('TRUNCATE support_tickets, commercial_refunds, payment_orders, media_cleanup_jobs, api_rate_limits CASCADE;');
 state.session.mockResolvedValue({user:{id:customer}});state.admin.mockResolvedValue(null);
});
afterAll(async()=>{vi.unstubAllEnvs();await pg.close();});
const req=(path:string,body?:unknown,scope='')=>new NextRequest(`https://example.test${path}${scope}`,body?{method:'POST',headers:{origin:'https://example.test','content-type':'application/json'},body:JSON.stringify(body)}:{});
it('isolates customer tickets and attachments, including anonymous and forged admin access',async()=>{
 const ticket=await createTicket(customer,{category:'error',body:'模型未返回结果'});
 expect((await listTickets(other,false)).total).toBe(0);
 await expect(ticketDetail(other,false,ticket.id)).rejects.toMatchObject({status:404});
 state.session.mockResolvedValue({user:{id:other}});
 expect((await detailRoute(req(`/api/support/tickets/${ticket.id}`),{params:Promise.resolve({id:ticket.id})})).status).toBe(404);
 expect((await detailRoute(req(`/api/support/tickets/${ticket.id}`,undefined,'?scope=admin'),{params:Promise.resolve({id:ticket.id})})).status).toBe(403);
 const [attachment]=await db.insert(schema.supportAttachments).values({userId:customer,storageKey:'support-encrypted/fixture',mime:'image/png',size:8}).returning();
 expect((await attachmentRoute(req(`/api/support/attachments/${attachment.id}`),{params:Promise.resolve({id:attachment.id})})).status).toBe(404);
 state.session.mockResolvedValue(null);
 expect((await createRoute(req('/api/support/tickets',{category:'error',body:'test'}))).status).toBe(401);
});
it('tracks read cursors, admin replies and reopening completed work with only three states',async()=>{
 const ticket=await createTicket(customer,{category:'other',body:'需要协助'});
 expect((await listTickets(admin,true)).unread).toBe(1);
 await ticketDetail(admin,true,ticket.id);
 expect((await listTickets(admin,true)).unread).toBe(0);
 await replyTicket(admin,true,ticket.id,{body:'已经处理',status:'completed'});
 expect((await listTickets(customer,false)).unread).toBe(1);
 expect((await ticketDetail(customer,false,ticket.id)).ticket.status).toBe('completed');
 await replyTicket(customer,false,ticket.id,{body:'补充信息'});
 expect((await ticketDetail(admin,true,ticket.id)).ticket.status).toBe('pending');
 await expect(replyTicket(customer,false,ticket.id,{body:'篡改',status:'completed'})).rejects.toMatchObject({code:'INVALID_STATUS'});
});
it('rejects foreign references and atomically rolls back attachment theft or reuse',async()=>{
 const [order]=await db.insert(schema.paymentOrders).values({userId:other,provider:'alipay',providerOrderId:randomUUID(),packageId:'v6_trial_200',packageName:'test',credits:200,amountCents:3490,currency:'cny',status:'paid'}).returning();
 await expect(createTicket(customer,{category:'refund',body:'退款',orderId:order.id})).rejects.toMatchObject({code:'REFERENCE_NOT_FOUND'});
 const [attachment]=await db.insert(schema.supportAttachments).values({userId:other,storageKey:'support-encrypted/foreign',mime:'image/png',size:8}).returning();
 await db.insert(schema.mediaCleanupJobs).values({storageKey:attachment.storageKey,nextAttemptAt:new Date(Date.now()+86400_000)});
 await expect(createTicket(customer,{category:'error',body:'盗取截图',attachments:[attachment.id]})).rejects.toMatchObject({code:'ATTACHMENT_UNAVAILABLE'});
 expect((await listTickets(customer,false)).total).toBe(0);
 const ticket=await createTicket(other,{category:'error',body:'自己的截图',attachments:[attachment.id]});
 expect((await ticketDetail(other,false,ticket.id)).messages[0].attachments).toHaveLength(1);
 await expect(createTicket(other,{category:'error',body:'重复截图',attachments:[attachment.id]})).rejects.toMatchObject({code:'ATTACHMENT_UNAVAILABLE'});
});
it('merges existing refund engine records into one ticket and synchronizes financial progress',async()=>{
 const [order]=await db.insert(schema.paymentOrders).values({userId:customer,provider:'alipay',providerOrderId:randomUUID(),packageId:'v6_trial_200',packageName:'体验包',credits:200,amountCents:3490,currency:'cny',status:'paid'}).returning();
 const ticket=await createTicket(customer,{category:'refund',body:'希望退款',orderId:order.id});
 const [refund]=await db.insert(schema.commercialRefunds).values({userId:customer,orderId:order.id,reason:'希望退款'}).returning();
 expect((await listTickets(customer,false)).total).toBe(1);
 expect((await ticketDetail(customer,false,ticket.id)).ticket.refundId).toBe(refund.id);
 await db.update(schema.commercialRefunds).set({state:'processing'}).where(eq(schema.commercialRefunds.id,refund.id));
 expect((await ticketDetail(customer,false,ticket.id)).ticket.status).toBe('processing');
 await expect(replyTicket(admin,true,ticket.id,{body:'关闭',status:'completed'})).rejects.toMatchObject({code:'REFUND_STILL_PROCESSING'});
 await db.update(schema.commercialRefunds).set({state:'succeeded'}).where(eq(schema.commercialRefunds.id,refund.id));
 expect((await ticketDetail(customer,false,ticket.id)).ticket.status).toBe('completed');
});
it('stores authenticated ciphertext and rejects tampering, wrong object keys and oversized streams',async()=>{
 const bytes=Buffer.from([137,80,78,71,13,10,26,10,1,2,3,4]), encrypted=encryptScreenshot(bytes,'key-a');
 expect(encrypted.includes(bytes)).toBe(false);
 expect(decryptScreenshot(encrypted,'key-a')).toEqual(bytes);
 expect(()=>decryptScreenshot(encrypted,'key-b')).toThrow();
 const tampered=Buffer.from(encrypted);tampered[35]^=1;expect(()=>decryptScreenshot(tampered,'key-a')).toThrow();
 await expect(readScreenshotUpload(new Request('https://example.test',{method:'POST',body:'<svg>bad</svg>'}))).rejects.toMatchObject({code:'INVALID_SCREENSHOT'});
 await expect(readScreenshotUpload(new Request('https://example.test',{method:'POST',body:new Uint8Array(3145729)}))).rejects.toMatchObject({code:'SCREENSHOT_TOO_LARGE'});
});
it('blocks cross-origin mutation and validates content before persistence',async()=>{
 const foreign=new NextRequest('https://example.test/api/support/tickets',{method:'POST',headers:{origin:'https://evil.test'},body:'{}'});
 expect((await createRoute(foreign)).status).toBe(403);
 expect((await createRoute(req('/api/support/tickets',{category:'invalid',body:'test'}))).status).toBe(400);
 expect((await createRoute(req('/api/support/tickets',{category:'error',body:'  '}))).status).toBe(400);
 expect((await listTickets(customer,false)).total).toBe(0);
});

it('backfills pre-existing refund records and their original descriptions',async()=>{
 const legacy=new PGlite(),legacyDb=drizzle(legacy,{schema});
 try{
   await legacy.exec('CREATE ROLE anon; CREATE ROLE authenticated;');
   const journal=JSON.parse(readFileSync('drizzle/meta/_journal.json','utf8'));
   for(const item of journal.entries){if(item.tag==='0030_support_tickets')break;await legacy.exec(readFileSync(`drizzle/${item.tag}.sql`,'utf8').split('--> statement-breakpoint').join('\n'));}
   const userId=randomUUID();await legacyDb.insert(schema.user).values({id:userId,email:'legacy@example.test',name:'Legacy',emailVerified:true});
   const [order]=await legacyDb.insert(schema.paymentOrders).values({userId,provider:'alipay',providerOrderId:randomUUID(),packageId:'v6_trial_200',packageName:'体验包',credits:200,amountCents:3490,currency:'cny',status:'paid'}).returning();
   const [refund]=await legacyDb.insert(schema.commercialRefunds).values({userId,orderId:order.id,state:'review',reason:'原有退款原因',evidence:{contact:'old-contact'}}).returning();
   await legacy.exec(readFileSync('drizzle/0030_support_tickets.sql','utf8'));
   const tickets=await legacyDb.select().from(schema.supportTickets),messages=await legacyDb.select().from(schema.supportMessages);
   expect(tickets).toHaveLength(1);expect(tickets[0]).toMatchObject({id:refund.id,refundId:refund.id,orderId:order.id,status:'processing'});
   expect(messages).toHaveLength(1);expect(messages[0].body).toBe('原有退款原因');
   expect((await legacyDb.select().from(schema.commercialRefunds))[0].evidence).toEqual({contact:'old-contact'});
 }finally{await legacy.close();}
});

it('uses the existing auth encryption secret when no BYOK secret is configured',()=>{
 vi.stubEnv('BYOK_ENCRYPTION_KEY','');vi.stubEnv('BETTER_AUTH_SECRET','production-auth-secret-with-at-least-32-characters');
 const bytes=Buffer.from('private support screenshot'),encrypted=encryptScreenshot(bytes,'fallback-key');
 expect(decryptScreenshot(encrypted,'fallback-key')).toEqual(bytes);
 vi.stubEnv('BETTER_AUTH_SECRET','');expect(()=>encryptScreenshot(bytes,'missing-key')).toThrow('SUPPORT_SCREENSHOT_ENCRYPTION_UNAVAILABLE');
});
