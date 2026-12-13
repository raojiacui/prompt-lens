import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, commercialRefunds, commercialTasks, mediaCleanupJobs, paymentOrders, supportAttachments, supportMessages, supportTickets, user } from "@/lib/db";
import { safeDiagnosticText } from "@/lib/billing/task-diagnostics";
import { ticketCategories, ticketStatuses, type TicketCategory, type TicketStatus } from "./types";

export class SupportError extends Error {
  constructor(public code: string, public status = 400) { super(code); }
}
export const validId = (id: unknown): id is string => typeof id === "string" && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
function text(value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > 5000) throw new SupportError("INVALID_DESCRIPTION");
  return value.trim();
}
function attachmentIds(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 3 || !value.every(validId) || new Set(value).size !== value.length) throw new SupportError("INVALID_ATTACHMENTS");
  return value;
}
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
async function attach(tx: Transaction, ids: string[], authorId: string, messageId: string) {
  if (!ids.length) return;
  const rows = await tx.update(supportAttachments).set({ messageId }).where(and(inArray(supportAttachments.id, ids), eq(supportAttachments.userId, authorId), isNull(supportAttachments.messageId))).returning();
  if (rows.length !== ids.length) throw new SupportError("ATTACHMENT_UNAVAILABLE", 409);
  const retained=await tx.update(mediaCleanupJobs).set({ nextAttemptAt: new Date(Date.now() + 180 * 86400_000) }).where(and(inArray(mediaCleanupJobs.storageKey, rows.map(row => row.storageKey)),eq(mediaCleanupJobs.state,'pending'),sql`${mediaCleanupJobs.nextAttemptAt}>now()`)).returning({id:mediaCleanupJobs.id});
  if(retained.length!==ids.length)throw new SupportError('ATTACHMENT_UNAVAILABLE',409);
}

export async function createTicket(userId: string, input: Record<string, unknown>) {
  const body = text(input.body), ids = attachmentIds(input.attachments);
  if (!ticketCategories.includes(input.category as TicketCategory)) throw new SupportError("INVALID_CATEGORY");
  for (const key of ["orderId", "taskId"]) if (input[key] && !validId(input[key])) throw new SupportError("INVALID_REFERENCE");
  const orderId = input.orderId as string | undefined || null, taskId = input.taskId as string | undefined || null;
  return db.transaction(async tx => {
    const order = orderId ? await tx.query.paymentOrders.findFirst({ where: and(eq(paymentOrders.id, orderId), eq(paymentOrders.userId, userId)) }) : null;
    const task = taskId ? await tx.query.commercialTasks.findFirst({ where: and(eq(commercialTasks.id, taskId), eq(commercialTasks.userId, userId)) }) : null;
    if ((orderId && !order) || (taskId && !task)) throw new SupportError("REFERENCE_NOT_FOUND", 404);
    const taskInput = task?.input as { payload?: { model?: string }; modelId?: string } | undefined;
    const result = task?.result as { failureCode?: unknown; code?: unknown; lastQueryError?: { diagnostic?: { message?: unknown } } } | undefined;
    const snapshot = task ? { kind: task.kind, state: task.state, credits: task.credits, model: taskInput?.payload?.model || taskInput?.modelId || null,
      failureCode: typeof (result?.failureCode || result?.code) === "string" ? safeDiagnosticText(String(result?.failureCode || result?.code)) : null,
      error: typeof result?.lastQueryError?.diagnostic?.message === "string" ? safeDiagnosticText(result.lastQueryError.diagnostic.message) : null } : {};
    const [ticket] = await tx.insert(supportTickets).values({ userId, category: input.category as string, subject: body.slice(0,120), orderId, taskId, snapshot }).onConflictDoNothing().returning();
    if (!ticket) throw new SupportError("REFUND_TICKET_EXISTS", 409);
    const [message] = await tx.insert(supportMessages).values({ ticketId: ticket.id, authorId: userId, authorRole: "customer", body }).returning();
    await attach(tx, ids, userId, message.id);
    return ticket;
  });
}

export async function listTickets(userId: string, admin: boolean, page = 1, status?: string, countOnly = false) {
  const filter = and(admin ? undefined : eq(supportTickets.userId, userId), status && ticketStatuses.includes(status as TicketStatus) ? eq(supportTickets.status, status) : undefined);
  const unread = admin ? sql`${supportTickets.adminReadAt} < ${supportTickets.updatedAt}` : sql`${supportTickets.customerReadAt} < ${supportTickets.updatedAt}`;
  const [counts] = await db.select({ total: sql<number>`count(*)::int`, unread: sql<number>`count(*) filter (where ${unread})::int`, pending: sql<number>`count(*) filter(where ${supportTickets.status}='pending')::int` }).from(supportTickets).where(filter);
  const tickets = countOnly ? [] : await db.select({ id: supportTickets.id, userId: supportTickets.userId, category: supportTickets.category, status: supportTickets.status, subject: supportTickets.subject, orderId: supportTickets.orderId, taskId: supportTickets.taskId, refundId: supportTickets.refundId,
    createdAt: supportTickets.createdAt, updatedAt: supportTickets.updatedAt, unread: sql<boolean>`${unread}`, ...(admin ? { email: user.email, name: user.name } : {}) }).from(supportTickets).leftJoin(user, eq(user.id, supportTickets.userId)).where(filter).orderBy(desc(supportTickets.updatedAt), desc(supportTickets.id)).limit(20).offset((page-1)*20);
  return { tickets, ...counts, page };
}

export async function ticketDetail(userId: string, admin: boolean, id: string) {
  if (!validId(id)) throw new SupportError("INVALID_TICKET");
  return db.transaction(async tx => {
    const [ticket] = await tx.select().from(supportTickets).where(and(eq(supportTickets.id,id), admin ? undefined : eq(supportTickets.userId,userId))).for("update");
    if (!ticket) throw new SupportError("TICKET_NOT_FOUND",404);
    await tx.update(supportTickets).set(admin ? { adminReadAt: ticket.updatedAt } : { customerReadAt: ticket.updatedAt }).where(eq(supportTickets.id,id));
    const messages = await tx.select({ id: supportMessages.id, authorRole: supportMessages.authorRole, body: supportMessages.body, createdAt: supportMessages.createdAt }).from(supportMessages).where(eq(supportMessages.ticketId,id)).orderBy(asc(supportMessages.createdAt),asc(supportMessages.id));
    const attachments = messages.length ? await tx.select({ id:supportAttachments.id,messageId:supportAttachments.messageId,mime:supportAttachments.mime }).from(supportAttachments).where(inArray(supportAttachments.messageId,messages.map(m=>m.id))) : [];
    const refundRecord = ticket.refundId ? await tx.query.commercialRefunds.findFirst({ where:eq(commercialRefunds.id,ticket.refundId),columns:{id:true,state:true,reason:true,evidence:true} }) : null;
    const refund = refundRecord ? { id:refundRecord.id,state:refundRecord.state,reason:refundRecord.reason,...(admin?{contact:String((refundRecord.evidence as Record<string,unknown>)?.contact || '')}:{}) } : null;
    const orderRows = ticket.orderId ? await tx.select({id:paymentOrders.id,packageName:paymentOrders.packageName,status:paymentOrders.status,currency:paymentOrders.currency,
      amountCents:sql<number>`CASE WHEN ${paymentOrders.provider}='waffo' THEN coalesce((${paymentOrders.metadata}->>'paidTotalCents')::int,${paymentOrders.amountCents}) ELSE ${paymentOrders.amountCents} END`
    }).from(paymentOrders).where(eq(paymentOrders.id,ticket.orderId)).limit(1) : [];
    const order=orderRows[0] || null;
    const owner = admin ? await tx.query.user.findFirst({ where:eq(user.id,ticket.userId),columns:{email:true,name:true} }) : null;
    return { ticket:{...ticket,...owner},messages:messages.map(m=>({...m,attachments:attachments.filter(a=>a.messageId===m.id).map(a=>({id:a.id,mime:a.mime}))})),refund,order };
  });
}

export async function replyTicket(userId: string, admin: boolean, id: string, input: Record<string,unknown>) {
  if (!validId(id)) throw new SupportError("INVALID_TICKET");
  const body = text(input.body), ids=attachmentIds(input.attachments);
  if (input.status!==undefined && (!admin || !ticketStatuses.includes(input.status as TicketStatus))) throw new SupportError("INVALID_STATUS");
  return db.transaction(async tx=>{
    const [ticket] = await tx.select().from(supportTickets).where(and(eq(supportTickets.id,id),admin?undefined:eq(supportTickets.userId,userId))).for("update");
    if(!ticket) throw new SupportError("TICKET_NOT_FOUND",404);
    if(input.status==='completed' && ticket.refundId){
      const refund=await tx.query.commercialRefunds.findFirst({where:eq(commercialRefunds.id,ticket.refundId)});
      if(refund && ['requested','processing','review'].includes(refund.state)) throw new SupportError("REFUND_STILL_PROCESSING",409);
    }
    const [message]=await tx.insert(supportMessages).values({ticketId:id,authorId:userId,authorRole:admin?'admin':'customer',body}).returning();
    await attach(tx,ids,userId,message.id);
    await tx.update(supportTickets).set({status:admin ? (input.status as string || 'processing') : 'pending',updatedAt:message.createdAt,...(admin?{adminReadAt:message.createdAt}:{customerReadAt:message.createdAt})}).where(eq(supportTickets.id,id));
    return message;
  });
}
