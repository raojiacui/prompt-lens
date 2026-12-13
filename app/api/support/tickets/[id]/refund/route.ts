import { eq } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db, supportTickets, user } from "@/lib/db";
import { supportActor, supportFailure, supportLimit } from "@/lib/support/http";
import { SupportError, validId, replyTicket } from "@/lib/support/service";
import { requestCommercialRefund, reviewCommercialRefund, reconcileCommercialRefund } from "@/lib/payments/commercial-refunds";
export async function POST(request:NextRequest,{params}:{params:Promise<{id:string}>}){
  try{
    const actor=await supportActor(request,true,true);await supportLimit(actor.userId,'refund-review',20);
    const {id}=await params;if(!validId(id))throw new SupportError('INVALID_TICKET');
    const body=await request.json().catch(()=>null),ticket=await db.query.supportTickets.findFirst({where:eq(supportTickets.id,id)});
    if(!ticket || ticket.category!=='refund' || !ticket.orderId)throw new SupportError('REFUND_ORDER_REQUIRED',409);
    if(body?.action==='prepare'){
      const owner=await db.query.user.findFirst({where:eq(user.id,ticket.userId),columns:{email:true}});
      const refund=await requestCommercialRefund(ticket.userId,ticket.orderId,ticket.subject.slice(0,80),owner?.email || '站内工单');
      return NextResponse.json({id:refund.id,state:refund.state});
    }
    if(!ticket.refundId)throw new SupportError('REFUND_REVIEW_REQUIRED',409);
    if(body?.action==='query')return NextResponse.json(await reconcileCommercialRefund(actor.userId,ticket.refundId));
    if(!['approve','reject'].includes(body?.action)||body.customerContacted!==true||typeof body.note!=='string'||!body.note.trim()||body.note.length>2000||(body.action==='approve'&&body.approveConfirmed!==true))throw new SupportError('REFUND_CONFIRMATION_REQUIRED');
    const refund=await reviewCommercialRefund(actor.userId,ticket.refundId,body.action,body.note.trim());
    // The financial decision note is part of the customer conversation, not a hidden resolution.
    await replyTicket(actor.userId,true,ticket.id,{body:body.note.trim(),status:['succeeded','failed'].includes(refund.state)?'completed':'processing'});
    return NextResponse.json({id:refund.id,state:refund.state});
  }catch(error){
    if(error instanceof Error && ['PACKAGE_USED_OR_RESERVED','ORDER_NOT_PAID','REFUND_REQUIRES_REVIEW','REFUND_ALREADY_REVIEWED'].includes(error.message))return supportFailure('support.refund.needs_review',new SupportError(error.message,409));
    return supportFailure('support.refund.action_failed',error);
  }
}
