import { NextRequest, NextResponse } from "next/server";
import { auth, getAdminUserFromHeaders } from "@/lib/auth";
import { taskErrorDetails } from "@/lib/billing/task-diagnostics";
import { checkRateLimit } from "@/lib/utils/rate-limit";
import { SupportError } from "./service";

export async function supportActor(request: NextRequest, mutation=false, adminOnly=false) {
  const session=await auth.api.getSession({headers:request.headers});
  if(!session?.user)throw new SupportError('UNAUTHORIZED',401);
  if(mutation && request.headers.get('origin')!==new URL(request.url).origin)throw new SupportError('INVALID_ORIGIN',403);
  const admin=adminOnly || request.nextUrl.searchParams.get('scope')==='admin';
  if(admin && !await getAdminUserFromHeaders(request.headers))throw new SupportError('FORBIDDEN',403);
  return {userId:session.user.id,admin};
}
export async function supportLimit(userId:string,action:string,limit=12) {
  if(!(await checkRateLimit(`support:${action}:${userId}`,limit,10*60_000)).allowed)throw new SupportError('RATE_LIMITED',429);
}
export function supportFailure(event:string,error:unknown) {
  if(!(error instanceof SupportError) || error.status>=500)console.error(event,{diagnostic:taskErrorDetails(error)});
  return NextResponse.json({code:error instanceof SupportError?error.code:'SUPPORT_UNAVAILABLE'}, {status:error instanceof SupportError?error.status:500,headers:{'Cache-Control':'no-store'}});
}
