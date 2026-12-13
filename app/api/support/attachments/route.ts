import { randomUUID } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { db, mediaCleanupJobs, supportAttachments } from "@/lib/db";
import { supportActor, supportFailure, supportLimit } from "@/lib/support/http";
import { readScreenshotUpload, saveScreenshot } from "@/lib/support/screenshots";
export const runtime='nodejs';
export async function POST(request:NextRequest){
  try{
    const actor=await supportActor(request,true);await supportLimit(actor.userId,'screenshot',12);
    const {bytes,mime}=await readScreenshotUpload(request), storageKey=`support-encrypted/${actor.userId}/${randomUUID()}.bin`;
    // Schedule orphan cleanup before upload; attaching extends retention to 180 days.
    await db.insert(mediaCleanupJobs).values({storageKey,nextAttemptAt:new Date(Date.now()+86400_000)});
    await saveScreenshot(bytes,storageKey);
    const [row]=await db.insert(supportAttachments).values({userId:actor.userId,storageKey,mime,size:bytes.length}).returning({id:supportAttachments.id});
    return NextResponse.json(row,{status:201,headers:{'Cache-Control':'no-store'}});
  }catch(error){return supportFailure('support.screenshot.upload_failed',error);}
}
