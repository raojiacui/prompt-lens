import { and, desc, eq, inArray } from "drizzle-orm";
import { db, userApiKeys } from "@/lib/db";
import { isUserProvider, USER_PROVIDERS, type UserProvider } from "@/lib/ai/providers";
import { decodeStoredApiKey, getUserApiKeyForProvider } from "./keys";

export type UserCredential = { provider: UserProvider; apiKey: string };

/** Rows arrive in newest-first order. Preserve the historical default until explicitly changed. */
export function selectPreferredApiKey<T extends { provider: string; isPreferred?: boolean }>(records: readonly T[]): (T & { provider: UserProvider }) | undefined {
  const supported = records.filter((record): record is T & { provider: UserProvider } => isUserProvider(record.provider));
  return supported.find(record => record.isPreferred)
    ?? supported.find(record => record.provider === "kie")
    ?? supported.find(record => record.provider === "infistar")
    ?? supported[0];
}

/** Explicit provider pins historical tasks; current preference only affects new work. */
export async function getUserCredential(userId: string, provider?: UserProvider): Promise<UserCredential | null> {
  if (provider) {
    const apiKey = await getUserApiKeyForProvider(userId, provider);
    return apiKey ? { provider, apiKey } : null;
  }
  const records = await db.query.userApiKeys.findMany({
    where: and(eq(userApiKeys.userId, userId), inArray(userApiKeys.provider, [...USER_PROVIDERS]), eq(userApiKeys.isActive, true)),
    orderBy: [desc(userApiKeys.updatedAt), desc(userApiKeys.createdAt)],
  });
  const record = selectPreferredApiKey(records);
  if (!record) return null;
  const apiKey = decodeStoredApiKey(record.apiKey);
  if (!apiKey) throw new Error("保存的 API Key 无法解密，请在设置中重新保存。");
  return { provider: record.provider, apiKey };
}
