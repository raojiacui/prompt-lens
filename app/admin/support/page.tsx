"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useLocale } from "next-intl";
import { ArrowLeft, LifeBuoy, Loader2 } from "lucide-react";
import { SupportTickets } from "@/components/support/support-tickets";

export default function AdminSupportPage() {
  const zh = useLocale() === "zh";
  const [access, setAccess] = useState<"checking" | "allowed" | "denied" | "unavailable">("checking");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setAccess("checking");
    void fetch("/api/admin/me", { cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]) })
      .then(async response => {
        const data = await response.json().catch(() => null);
        if (!controller.signal.aborted) setAccess(response.ok && data?.isAdmin === true ? "allowed" : [401,403].includes(response.status) || data?.isAdmin === false ? "denied" : "unavailable");
      })
      .catch(() => { if (!controller.signal.aborted) setAccess("unavailable"); });
    return () => controller.abort();
  }, [retry]);
  return <main className="min-h-screen bg-[var(--color-bg-base)] px-4 py-6 text-[var(--color-text-primary)] md:px-8">
    <div className="mx-auto max-w-6xl">
      <nav aria-label={zh ? "工单管理导航" : "Support navigation"} className="mb-8 flex flex-wrap items-center justify-between gap-4 text-sm text-[var(--color-text-secondary)]">
        <Link href="/dashboard?tab=admin" className="inline-flex min-h-10 items-center gap-2 hover:text-[var(--color-text-primary)]"><ArrowLeft size={16}/>{zh ? "返回管理后台" : "Back to administration"}</Link>
        <Link href="/dashboard?tab=tickets" className="inline-flex min-h-10 items-center gap-2 hover:text-[var(--color-text-primary)]"><LifeBuoy size={16}/>{zh ? "我的工单" : "My tickets"}</Link>
      </nav>
      {access === "allowed" ? <SupportTickets admin/> : <section className="rounded-2xl border border-[var(--color-border-default)] bg-[var(--color-bg-raised)] p-8">
        <h1 className="text-2xl font-semibold">{zh ? "工单管理" : "Support inbox"}</h1>
        {access === "checking" ? <p role="status" className="mt-5 flex items-center gap-2 text-sm"><Loader2 className="animate-spin" size={16}/>{zh ? "正在验证管理员身份…" : "Verifying administrator access…"}</p> : <>
          <p role="alert" className="mt-5 text-sm">{access === "denied" ? (zh ? "此页面仅管理员可访问，请使用管理员账号登录。" : "This page requires an administrator account.") : (zh ? "暂时无法验证管理员身份，请重试。" : "Unable to verify administrator access. Please retry.")}</p>
          {access === "denied" ? <Link href="/login?next=%2Fadmin%2Fsupport" className="mt-4 inline-flex min-h-10 items-center text-sm underline">{zh ? "前往登录" : "Sign in"}</Link> : <button onClick={() => setRetry(value => value + 1)} className="mt-4 min-h-10 rounded-lg border border-[var(--color-border-default)] px-4 text-sm">{zh ? "重试" : "Retry"}</button>}
        </>}
      </section>}
    </div>
  </main>;
}
