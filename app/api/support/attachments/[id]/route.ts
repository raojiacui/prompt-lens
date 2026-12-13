import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { db, supportAttachments, supportMessages, supportTickets } from "@/lib/db";
import { supportActor, supportFailure } from "@/lib/support/http";
import { readScreenshot } from "@/lib/support/screenshots";
import { SupportError, validId } from "@/lib/support/service";
export const runtime='nodejs';
export async function GET(request:NextRequest,{params}:{params:Promise<{id:string}>}){
  try{
    const actor=await supportActor(request),{id}=await params;if(!validId(id))throw new SupportError('INVALID_ATTACHMENT');
    const attachment=await db.query.supportAttachments.findFirst({where:eq(supportAttachments.id,id)});
    if(!attachment)throw new SupportError('ATTACHMENT_NOT_FOUND',404);
    if(attachment.userId!==actor.userId){
      if(!attachment.messageId)throw new SupportError('ATTACHMENT_NOT_FOUND',404);
      const message=await db.query.supportMessages.findFirst({where:eq(supportMessages.id,attachment.messageId)});
      const ticket=message && await db.query.supportTickets.findFirst({where:eq(supportTickets.id,message.ticketId)});
      if(!ticket || (!actor.admin && ticket.userId!==actor.userId))throw new SupportError('ATTACHMENT_NOT_FOUND',404);
    }
    return new Response(new Uint8Array(await readScreenshot(attachment.storageKey)),{headers:{'Content-Type':attachment.mime,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Disposition':'inline'}});
  }catch(error){return supportFailure('support.screenshot.read_failed',error);}
}
