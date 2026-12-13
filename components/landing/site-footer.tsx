"use client";

import Image from "next/image";
import Link from "next/link";
import { Mail } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { SUPPORT_WECHAT, PARTNERSHIP_EMAIL } from "@/lib/support-contact";
import { POLICY_LINKS } from "@/lib/legal-content";

export function SiteFooter() {
  const t = useTranslations("home");
  const zh = useLocale() === "zh";

  const footerLinks = [
    {
      title: t("footerProduct"),
      links: [
        { label: t("footerAnalysis"), href: "/#video-analysis" },
        { label: t("footerRewrite"), href: "/#prompt-rewrite" },
        { label: t("footerGeneration"), href: "/#video-generation" },
        { label: t("footerPricing"), href: "/pricing" },
      ],
    },
    {
      title: t("footerGettingStarted"),
      links: [
        { label: t("footerGuide"), href: "/guide" },
        { label: t("footerImport"), href: "/guide#import" },
        { label: t("footerPrompts"), href: "/guide#prompts" },
        { label: t("footerGenerateGuide"), href: "/guide#generate" },
        { label: t("heroCtaSecondary"), href: "/samples" },
        { label: t("footerFaq"), href: "/#faq" },
      ],
    },
  ];

  return (
    <footer className="bg-[var(--color-bg-base)] border-t border-[var(--color-border-subtle)] py-12 md:py-16">
      <div className="max-w-6xl mx-auto px-4 md:px-6 lg:px-8">
        <div className="mb-12 grid grid-cols-1 gap-10 sm:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1fr_1.2fr]">
          <div className="min-w-0">
            <Link href="/" className="mb-4 inline-flex items-center gap-3" aria-label="Prompt Lens">
              <Image
                src="/prompt-lens-icon.png"
                alt="Prompt Lens"
                width={541}
                height={563}
                className="h-12 w-auto object-contain"
              />
              <span className="text-xl font-semibold text-[var(--color-text-primary)]">Prompt Lens</span>
            </Link>
            <p className="max-w-xs text-sm leading-7 text-[var(--color-text-secondary)]">
              {t("footerTagline")}
            </p>
          </div>

          {footerLinks.map((group) => (
            <div key={group.title} className="min-w-0">
              <h4 className="text-sm font-medium text-[var(--color-text-primary)] mb-4">{group.title}</h4>
              <ul className="space-y-3">
                {group.links.map((link) => (
                  <li key={link.label}>
                    <Link href={link.href} className="text-sm text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)] transition-colors">
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <div className="min-w-0">
            <h4 className="mb-4 text-sm font-medium text-[var(--color-text-primary)]">{t("footerContactTitle")}</h4>
            <a href={`mailto:${PARTNERSHIP_EMAIL}`} className="inline-flex max-w-full items-center gap-2 text-sm text-[var(--color-text-secondary)] hover:text-[var(--color-text-primary)]">
              <Mail className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-all underline underline-offset-4">{PARTNERSHIP_EMAIL}</span>
            </a>
          </div>
        </div>

        <div id="support" className="mb-8 border-t border-[var(--color-border-subtle)] pt-8 text-sm">
          <div><h4 className="font-medium">{zh ? "如有问题，请联系客服" : "Questions? Contact customer support"}</h4><p className="mt-2 break-words text-[var(--color-text-secondary)]">{zh ? "微信添加：" : "Add us on WeChat: "}{SUPPORT_WECHAT}</p><p className="mt-2 text-[var(--color-text-secondary)]">{zh ? "客服服务时间：每天 9:00–22:00，工单提交后将在 24 小时内处理。报错、扣费与退款问题可在我的工单中提交并查看进度。" : "Support: daily 09:00–22:00 (UTC+8). We begin handling tickets within 24 hours. Report errors, billing and refund issues in My tickets."}</p><Link href="/dashboard?tab=tickets" className="mt-2 inline-block underline underline-offset-4">{zh ? "前往我的工单" : "Go to My tickets"}</Link></div>
        </div>
        <div className="pt-8 border-t border-[var(--color-border-subtle)] flex flex-col md:flex-row items-center justify-between gap-4">
          <p className="text-sm text-[var(--color-text-muted)]">{t("footer")}</p>
          <nav aria-label={zh ? "法律与政策" : "Legal and policies"} className="flex flex-wrap justify-center gap-x-5 gap-y-1 text-sm text-[var(--color-text-secondary)]">
            {POLICY_LINKS.map(link => <Link key={link.kind} href={link.href} className="inline-flex min-h-11 items-center underline underline-offset-4">{zh ? link.zh : link.en}</Link>)}
          </nav>
        </div>
      </div>
    </footer>
  );
}
