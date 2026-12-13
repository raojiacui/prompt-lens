import { and, desc, eq, inArray } from "drizzle-orm";
import { NextRequest, NextResponse } from "next/server";
import { db, commercialTasks, paymentOrders, supportTickets } from "@/lib/db";
import { supportActor, supportFailure } from "@/lib/support/http";
import { validId, SupportError } from "@/lib/support/service";
export async function GET(request:NextRequest){
  try{
    const {userId}=await supportActor(request), orderId=request.nextUrl.searchParams.get('orderId');
    if(orderId&&!validId(orderId))throw new SupportError('INVALID_REFERENCE');
    const [orders,tasks,existing]=await Promise.all([
      db.select({id:paymentOrders.id,packageName:paymentOrders.packageName,status:paymentOrders.status,amountCents:paymentOrders.amountCents,currency:paymentOrders.currency}).from(paymentOrders).where(eq(paymentOrders.userId,userId)).orderBy(desc(paymentOrders.createdAt)).limit(100),
      db.select({id:commercialTasks.id,kind:commercialTasks.kind,state:commercialTasks.state,createdAt:commercialTasks.createdAt}).from(commercialTasks).where(and(eq(commercialTasks.userId,userId),inArray(commercialTasks.kind,['analysis','workflow_analysis','generation']))).orderBy(desc(commercialTasks.createdAt)).limit(100),
      orderId?db.query.supportTickets.findFirst({where:and(eq(supportTickets.userId,userId),eq(supportTickets.category,'refund'),eq(supportTickets.orderId,orderId)),columns:{id:true}}):Promise.resolve(null),
    ]);
    return NextResponse.json({orders,tasks,ticketId:existing?.id||null},{headers:{'Cache-Control':'no-store'}});
  }catch(error){return supportFailure('support.context.failed',error);}
}
