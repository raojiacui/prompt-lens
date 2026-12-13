import { NextRequest, NextResponse } from "next/server";
import { createTicket, listTickets, SupportError } from "@/lib/support/service";
import { supportActor, supportFailure, supportLimit } from "@/lib/support/http";
export async function GET(request:NextRequest){
  try{const actor=await supportActor(request);const page=Number(request.nextUrl.searchParams.get('page')||1);if(!Number.isSafeInteger(page)||page<1||page>10000)throw new SupportError('INVALID_PAGE');
    return NextResponse.json(await listTickets(actor.userId,actor.admin,page,request.nextUrl.searchParams.get('status')||undefined,request.nextUrl.searchParams.get('countOnly')==='1'),{headers:{'Cache-Control':'no-store'}});
  }catch(error){return supportFailure('support.tickets.list_failed',error);}
}
export async function POST(request:NextRequest){
  try{const actor=await supportActor(request,true);await supportLimit(actor.userId,'create');const body=await request.json().catch(()=>null);if(!body||typeof body!=='object')throw new SupportError('INVALID_DESCRIPTION');
    return NextResponse.json(await createTicket(actor.userId,body),{status:201,headers:{'Cache-Control':'no-store'}});
  }catch(error){return supportFailure('support.ticket.create_failed',error);}
}
