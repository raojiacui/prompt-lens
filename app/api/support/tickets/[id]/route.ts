import { NextRequest, NextResponse } from "next/server";
import { replyTicket, ticketDetail, SupportError } from "@/lib/support/service";
import { supportActor, supportFailure, supportLimit } from "@/lib/support/http";
type Context={params:Promise<{id:string}>};
export async function GET(request:NextRequest,{params}:Context){
  try{const actor=await supportActor(request);return NextResponse.json(await ticketDetail(actor.userId,actor.admin,(await params).id),{headers:{'Cache-Control':'no-store'}});}
  catch(error){return supportFailure('support.ticket.read_failed',error);}
}
export async function POST(request:NextRequest,{params}:Context){
  try{const actor=await supportActor(request,true);await supportLimit(actor.userId,'reply',30);const body=await request.json().catch(()=>null);if(!body||typeof body!=='object')throw new SupportError('INVALID_DESCRIPTION');
    const result=await replyTicket(actor.userId,actor.admin,(await params).id,body);return NextResponse.json({id:result.id},{status:201});
  }catch(error){return supportFailure('support.ticket.reply_failed',error);}
}
