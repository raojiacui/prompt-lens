import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { SCREENSHOT_MAX_BYTES, screenshotMime } from "./types";
import { SupportError } from "./service";

function key() {
  const secret=process.env.BYOK_ENCRYPTION_KEY || process.env.BETTER_AUTH_SECRET;
  if(!secret || secret.length<32) throw new Error("SUPPORT_SCREENSHOT_ENCRYPTION_UNAVAILABLE");
  return createHash('sha256').update('prompt-lens:support-screenshots:v1:').update(secret).digest();
}
export function encryptScreenshot(bytes: Uint8Array, storageKey: string) {
  const iv=randomBytes(12), cipher=createCipheriv('aes-256-gcm',key(),iv);
  cipher.setAAD(Buffer.from(storageKey));
  const ciphertext=Buffer.concat([cipher.update(bytes),cipher.final()]);
  return Buffer.concat([Buffer.from('PLS1'),iv,cipher.getAuthTag(),ciphertext]);
}
export function decryptScreenshot(bytes: Uint8Array, storageKey: string) {
  const data=Buffer.from(bytes);
  if(data.length<33 || data.subarray(0,4).toString()!=='PLS1') throw new Error('INVALID_SUPPORT_SCREENSHOT');
  const cipher=createDecipheriv('aes-256-gcm',key(),data.subarray(4,16));
  cipher.setAAD(Buffer.from(storageKey)); cipher.setAuthTag(data.subarray(16,32));
  return Buffer.concat([cipher.update(data.subarray(32)),cipher.final()]);
}
function storage() {
  const bucket=process.env.R2_BUCKET_NAME;
  if(!bucket || !process.env.R2_ACCESS_KEY_ID || !process.env.R2_SECRET_ACCESS_KEY) throw new Error('SUPPORT_STORAGE_UNAVAILABLE');
  return {bucket,client:new S3Client({region:'auto',forcePathStyle:true,endpoint:process.env.R2_ENDPOINT || `https://${process.env.R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,credentials:{accessKeyId:process.env.R2_ACCESS_KEY_ID,secretAccessKey:process.env.R2_SECRET_ACCESS_KEY}})};
}
export async function saveScreenshot(bytes: Uint8Array, storageKey: string) {
  const {bucket,client}=storage();
  await client.send(new PutObjectCommand({Bucket:bucket,Key:storageKey,Body:encryptScreenshot(bytes,storageKey),ContentType:'application/octet-stream',CacheControl:'no-store'}));
}
export async function readScreenshot(storageKey: string) {
  const {bucket,client}=storage();
  const response=await client.send(new GetObjectCommand({Bucket:bucket,Key:storageKey}));
  if(!response.Body || Number(response.ContentLength)>SCREENSHOT_MAX_BYTES+32) throw new Error('INVALID_SUPPORT_SCREENSHOT');
  return decryptScreenshot(await response.Body.transformToByteArray(),storageKey);
}
export async function readScreenshotUpload(request: Request) {
  if(Number(request.headers.get('content-length'))>SCREENSHOT_MAX_BYTES) throw new SupportError('SCREENSHOT_TOO_LARGE',413);
  if(!request.body) throw new SupportError('SCREENSHOT_REQUIRED');
  const reader=request.body.getReader(), chunks:Uint8Array[]=[]; let size=0;
  try {
    while(true){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>SCREENSHOT_MAX_BYTES)throw new SupportError('SCREENSHOT_TOO_LARGE',413);chunks.push(value);}
  } finally { await reader.cancel().catch(()=>{});reader.releaseLock(); }
  const bytes=Buffer.concat(chunks), mime=screenshotMime(bytes);
  if(!mime)throw new SupportError('INVALID_SCREENSHOT');
  return {bytes,mime};
}
