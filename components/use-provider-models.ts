"use client";

import { useEffect, useState } from "react";
import type { ModelCategory, ModelRegistryEntry } from "@/lib/ai/model-registry";
import { providerName, type UserProvider } from "@/lib/ai/providers";

type Catalog = { provider: UserProvider; category: ModelCategory; models: ModelRegistryEntry[] | null; error: string };
/** Private catalogs must never survive a provider/key change or fall back to another provider. */
export function useProviderModels(provider: UserProvider, category: ModelCategory, locale: string) {
  const dynamic = provider !== "kie";
  const [revision, setRevision] = useState(0);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  useEffect(() => {
    const refresh = () => { setCatalog(null); setRevision(value => value + 1); };
    window.addEventListener("promptlens:provider-change", refresh);
    return () => window.removeEventListener("promptlens:provider-change", refresh);
  }, []);
  useEffect(() => {
    if (!dynamic) return;
    let active = true;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    setCatalog({ provider, category, models: null, error: "" });
    void fetch(`/api/models?category=${category}&provider=${provider}`, { cache: "no-store", signal: controller.signal })
      .then(async response => {
        const body = await response.json();
        if (!response.ok || !Array.isArray(body.models)) throw new Error("Model catalog unavailable");
        return body.models.filter((model: ModelRegistryEntry) => model.provider === provider && model.enabled && model.category === category);
      })
      .then(models => { if (active) setCatalog({ provider, category, models, error: models.length ? "" : locale === "zh" ? "当前 Key 没有可用模型，请检查模型权限或更换 Key。" : "No models are available for this key. Check its permissions or use another key." }); })
      .catch(() => { if (active) setCatalog({ provider, category, models: [], error: locale === "zh" ? `无法加载 ${providerName(provider)} 模型，请检查 Key 或重试。` : `Unable to load ${providerName(provider)} models. Check your key or retry.` }); })
      .finally(() => clearTimeout(timer));
    return () => { active = false; clearTimeout(timer); controller.abort(); };
  }, [provider, category, dynamic, revision, locale]);
  const current = catalog?.provider === provider && catalog.category === category ? catalog : null;
  return { models: dynamic ? current?.models ?? null : null, loading: dynamic && (!current || (current.models === null && !current.error)),
    error: dynamic ? current?.error || "" : "", reload: () => { setCatalog(null); setRevision(value => value + 1); } };
}
