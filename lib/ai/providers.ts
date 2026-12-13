export const USER_PROVIDERS = ["infistar", "kie", "hiapi"] as const;
export type UserProvider = (typeof USER_PROVIDERS)[number];

export const INFISTAR_REGISTRATION_URL = "https://www.infistar.cc/register?aff=PROMPTLENS&ref_source=link";
export const KIE_REGISTRATION_URL = "https://kie.ai?ref=082d122f93c37c64ad05646afa7280bf";
export const HIAPI_REGISTRATION_URL = "https://hiapi.ai/invite/prompt-lens";
export const MODEL_VERIFICATION_URL = "https://mozhenzhen.com/go/prompt-lens";

export function isUserProvider(value: unknown): value is UserProvider {
  return (USER_PROVIDERS as readonly unknown[]).includes(value);
}

export function providerName(provider: string, locale?: string) {
  return provider === "infistar" ? (locale === "zh" ? "无限星河 Infistar" : "Infistar") : provider === "kie" ? "KIE" : provider === "hiapi" ? "HiAPI" : provider;
}

export function ownKeyPaymentLabel(provider: unknown, locale: string) {
  const label = locale === "zh" ? "自带 Key" : "Own key";
  return isUserProvider(provider) ? `${label} · ${providerName(provider)}` : label;
}
