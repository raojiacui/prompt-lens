"use client";

import Link from "next/link";
import { ReceivedGifts, type ReceivedGift } from "./received-gifts";
import React, { useCallback, useEffect, useState } from "react";
import { useLocale } from "next-intl";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { AlipayCheckoutDialog } from "@/components/payments/alipay-checkout-dialog";
import { WaffoCheckoutDialog } from "@/components/payments/waffo-checkout-dialog";
import { COMMERCIAL_PACKAGES } from "@/lib/billing/pricing-v6";
import { refreshWalletBalance, useWalletBalance } from "@/lib/billing/use-wallet-balance";
import { formatPaymentAmount, paymentCurrency } from "@/lib/payments/currencies";

type Order = { id: string; provider?: string; currency?: string; packageId: string; packageName: string; amountCents: number; paidTotalMinor?: number | null; status: string; createdAt: string };
type Account = {
  wallet: { credits: number; rewrites: number; heldCredits: number; heldRewrites: number; frozen: boolean };
  orders: Order[];
  gifts?: ReceivedGift[];
  refunds: { id: string; orderId: string; state: string; reason?: string; contact?: string; createdAt?: string }[];
  tasks: { id: string; taskKey: string; state: string; credits: number; rewrites: number; settledCredits: number | null; settledRewrites: number | null; refundedCredits?: number; refundNote?: string | null; refundNoteEn?: string | null; createdAt: string }[];
};

export function BillingAccount({ embedded = false }: { embedded?: boolean }) {
  const Container = embedded ? "section" : "main";
  const zh = useLocale() === "zh";
  const { wallet, failed: walletFailed } = useWalletBalance();
  const [account, setAccount] = useState<Account | null>(null);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<Order | null>(null);
  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/payments/account", { cache: "no-store" });
      if (response.status === 401) { window.location.href = "/login?next=%2Fbilling"; return; }
      if (!response.ok) throw new Error();
      setAccount(await response.json()); setError(""); refreshWalletBalance();
    } catch { setError(zh ? "暂时无法读取账户，请稍后重试。" : "Unable to load your account. Try again later."); }
  }, [zh]);
  useEffect(() => { void load(); }, [load]);
  const status = (value: string) => zh ? ({ pending: "待确认", paid: "已到账", refunded: "已退款", cancelled: "已取消", failed: "失败", requested: "等待客服审核", processing: "退款处理中", succeeded: "退款成功", rejected: "退款申请未通过", review: "人工复核中", held: "任务处理中", settled: "已结算" }[value] || value) : ({ requested: "Awaiting support review", rejected: "Refund request declined" }[value] || value);
  const pack = COMMERCIAL_PACKAGES.find((p) => p.id === selected?.packageId);
  return <Container className={embedded ? "mx-auto w-full max-w-5xl text-foreground" : "mx-auto min-h-screen max-w-5xl px-4 py-8 text-foreground md:px-8"}>
    <header className="flex items-center justify-between gap-4 border-b border-border pb-5">
      {embedded ? <h1 className="text-2xl font-semibold">{zh ? "账户" : "Account"}</h1> : <Link href="/dashboard" className="flex items-center gap-2 text-sm"><ArrowLeft size={18} />{zh ? "工作台" : "Workspace"}</Link>}
      <button onClick={() => void load()} title={zh ? "刷新" : "Refresh"} aria-label={zh ? "刷新" : "Refresh"} className="flex h-10 w-10 items-center justify-center rounded-lg border border-border"><RefreshCw size={18} /></button>
    </header>
    {!embedded && <h1 className="mt-8 text-2xl font-semibold">{zh ? "余额与订单" : "Balance and orders"}</h1>}
    {error && <p role="alert" className="mt-4 text-sm text-red-700">{error}</p>}
    {!account && !error && <p className="mt-6" role="status">{zh ? "加载中…" : "Loading…"}</p>}
    {account && <>
      {account.wallet.frozen && <p className="mt-5 text-red-700">{zh ? "账户正在进行资金复核，暂不可启动付费任务。" : "Your wallet is under review. Paid tasks are temporarily unavailable."}</p>}
      <dl className="my-8 grid grid-cols-2 gap-6 border-b border-border pb-8 sm:grid-cols-4">
        {[ [zh ? "可用积分" : "Available credits", wallet?.credits], [zh ? "可用改写" : "Rewrites", wallet?.rewrites], [zh ? "任务预留积分" : "Reserved credits", wallet?.heldCredits], [zh ? "任务预留改写" : "Reserved rewrites", wallet?.heldRewrites] ].map(([label, value]) => <div key={label}><dt className="text-sm text-muted-foreground">{label}</dt><dd className="mt-2 text-2xl font-semibold">{walletFailed ? (zh ? "暂不可用" : "Unavailable") : value ?? "…"}</dd></div>)}
      </dl>
      {!!wallet?.refundHeldCredits && <p role="status" className="mb-5 text-sm text-muted-foreground">{zh ? `${wallet.refundHeldCredits} 积分正在退款审核中，暂不可使用；申请未通过后会恢复。` : `${wallet.refundHeldCredits} credits are unavailable during refund review and will be restored if the request is declined.`}</p>}
      <ReceivedGifts gifts={account.gifts ?? []} zh={zh} />
      <div className="flex items-center justify-between"><h2 className="text-lg font-semibold">{zh ? "购买记录" : "Purchases"}</h2><Link href="/pricing#pricing" className="text-sm underline">{zh ? "购买积分" : "Buy credits"}</Link></div>
      {!account.orders.length && <p className="py-6 text-sm text-muted-foreground">{zh ? "暂无购买记录" : "No purchases yet"}</p>}
      {account.orders.map((order) => {
        const refundInfo = account.refunds.find((r) => r.orderId === order.id);
        return <div key={order.id} className="flex flex-wrap items-center justify-between gap-4 border-b border-border py-5">
          <div className="min-w-0"><p className="font-medium">{order.packageName} · {formatPaymentAmount(order.paidTotalMinor ?? order.amountCents, order.currency || "CNY", zh ? "zh-CN" : "en-US")}</p><p className="mt-1 text-sm text-muted-foreground">{new Date(order.createdAt).toLocaleString(zh ? "zh-CN" : "en-US")}</p><p className="mt-1 break-all text-xs text-muted-foreground">{order.id}</p></div>
          <div className="flex flex-wrap items-center gap-3 text-sm"><span>{status(refundInfo?.state || order.status)}</span>
            {order.status === "pending" && <button className="min-h-10 rounded-lg border border-border px-3" onClick={() => setSelected(order)}>{zh ? "查看订单" : "View order"}</button>}
            {(refundInfo || order.status === "paid" || order.status === "refunded") && <Link className="inline-flex min-h-10 items-center rounded-lg border border-border px-3" href={`/dashboard?tab=tickets&orderId=${order.id}`}>{refundInfo ? (zh ? "查看工单" : "View ticket") : (zh ? "退款与问题反馈" : "Refund or report an issue")}</Link>}
          </div>
        </div>;
      })}
      <div className="my-8 rounded-xl border border-border p-5"><h2 className="font-semibold">{zh ? "需要帮助？" : "Need help?"}</h2><p className="mt-2 text-sm text-muted-foreground">{zh ? "报错、扣费与退款问题统一在我的工单中提交和沟通。" : "Manage errors, billing and refunds in My tickets."}</p><Link className="mt-3 inline-block text-sm underline" href="/dashboard?tab=tickets">{zh ? "前往我的工单" : "Go to My tickets"}</Link></div>
      <h2 className="mt-10 text-lg font-semibold">{zh ? "任务消费" : "Task usage"}</h2>
      {!account.tasks.length && <p className="py-6 text-sm text-muted-foreground">{zh ? "暂无任务消费" : "No task usage yet"}</p>}
      {account.tasks.map((task) => <div key={task.id} className="flex flex-wrap justify-between gap-3 border-b border-border py-4 text-sm"><div><p>{task.taskKey.startsWith("commercial:") ? <Link className="underline" href={`/billing/tasks/${task.taskKey.slice(11)}`}>{zh ? "查看创作任务" : "View creation task"}</Link> : task.taskKey.startsWith("rewrite:") ? (zh ? "AI 脚本改写" : "AI rewrite") : (zh ? "创作任务" : "Creation task")}</p><p className="mt-1 break-all text-xs text-muted-foreground">{task.id}</p>{task.refundNote && <p className="mt-2 text-sm text-muted-foreground">{zh ? task.refundNote : task.refundNoteEn || "Analysis credits returned."}</p>}</div><div>{status(task.state)} · {Math.max(0, (task.settledCredits ?? task.credits) - (task.refundedCredits ?? 0))} {zh ? "积分" : "credits"} · {task.settledRewrites ?? task.rewrites} {zh ? "次改写" : "rewrites"}</div></div>)}
    </>}
    {selected && pack && (selected.provider === "waffo" ? <WaffoCheckoutDialog pack={pack} currency={paymentCurrency(selected.currency || "CNY")} existingOrderId={selected.id} onClose={() => setSelected(null)} onPaid={() => void load()} /> : <AlipayCheckoutDialog pack={pack} requestId="" existingOrderId={selected.id} onClose={() => setSelected(null)} onPaid={() => void load()} />)}
  </Container>;
}
