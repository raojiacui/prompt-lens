import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const RETENTION_MS = 7 * 86400000;
function signer(userId: string, apiKey: string) {
  const secret = process.env.BETTER_AUTH_SECRET;
  if (!secret) throw new Error("HIAPI_IMAGE_RECEIPT_UNAVAILABLE");
  const keyHash = createHash("sha256").update(apiKey).digest("hex");
  return (payload: string) => createHmac("sha256", secret).update(JSON.stringify(["hiapi-image-task:v1", userId, keyHash, payload])).digest();
}

/** Acquire signing configuration before submitting a paid task. No user/key data enters the receipt. */
export function createHiapiImageTaskSigner(userId: string, apiKey: string) {
  const sign = signer(userId, apiKey);
  return (taskId: string) => {
    const encoded = Buffer.from(JSON.stringify({ taskId, expiresAt: Date.now() + RETENTION_MS })).toString("base64url");
    return `${encoded}.${sign(encoded).toString("base64url")}`;
  };
}

/** Upstream tasks belong to a provider account, so enforce our own user and original-key boundary. */
export function verifyHiapiImageTaskReceipt(receipt: string, userId: string, apiKey: string, taskId: string) {
  const sign = signer(userId, apiKey);
  try {
    if (receipt.length > 2048) return false;
    const [encoded, supplied, extra] = receipt.split(".");
    if (!encoded || !supplied || extra) return false;
    const expected = sign(encoded), actual = Buffer.from(supplied, "base64url");
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return false;
    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    return payload.taskId === taskId && Number.isSafeInteger(payload.expiresAt) && payload.expiresAt > Date.now();
  } catch { return false; }
}
