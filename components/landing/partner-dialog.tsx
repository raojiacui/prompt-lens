"use client";

import { useEffect, useId, useRef, useState } from "react";
import Image from "next/image";
import { ArrowUpRight, Check, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { INFISTAR_REGISTRATION_URL, KIE_REGISTRATION_URL, HIAPI_REGISTRATION_URL } from "@/lib/ai/providers";
import { isPartnerDialogDismissed, PARTNER_DIALOG_DISMISS_KEY, partnerDialogDay } from "@/lib/partner-dialog";

const partners = [
  { name: "Infistar", logo: "/partners/infistar-logo.jpg", href: INFISTAR_REGISTRATION_URL, offer: "partnerInfistarOffer" },
  { name: "KIE", logo: "/partners/kie-logo.png", href: KIE_REGISTRATION_URL, category: "partnerKieCategory",
    features: ["partnerKieFeature1", "partnerKieFeature2", "partnerKieFeature3"], bonus: "80", bonusUnit: "partnerKieBonusUnit", bonusNote: "partnerKieBonusNote" },
  { name: "HiAPI", logo: "/partners/hiapi-logo.svg", href: HIAPI_REGISTRATION_URL, category: "partnerHiapiCategory",
    features: ["partnerHiapiFeature1", "partnerHiapiFeature2", "partnerHiapiFeature3"], bonus: "200", bonusUnit: "partnerHiapiBonusUnit", bonusNote: "partnerHiapiBonusNote" },
] as const;

export function PartnerDialog() {
  const t = useTranslations("home");
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const dismissedDay = useRef<string | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    function checkDay() {
      if (document.hidden) return;
      let stored: string | null = null;
      try { stored = localStorage.getItem(PARTNER_DIALOG_DISMISS_KEY); } catch { /* Browsing still works when storage is blocked. */ }
      setOpen(!isPartnerDialogDismissed(dismissedDay.current) && !isPartnerDialogDismissed(stored));
    }
    function syncDismissal(event: StorageEvent) {
      if (event.key === PARTNER_DIALOG_DISMISS_KEY && isPartnerDialogDismissed(event.newValue)) {
        dismissedDay.current = event.newValue;
        setOpen(false);
      }
    }
    checkDay();
    window.addEventListener("pageshow", checkDay);
    document.addEventListener("visibilitychange", checkDay);
    window.addEventListener("storage", syncDismissal);
    return () => {
      window.removeEventListener("pageshow", checkDay);
      document.removeEventListener("visibilitychange", checkDay);
      window.removeEventListener("storage", syncDismissal);
    };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !open) return;
    // Native modal behavior provides focus containment and an inert background.
    if (!dialog.open) dialog.showModal();
    const previousOverflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    return () => {
      if (dialog.open) dialog.close();
      document.documentElement.style.overflow = previousOverflow;
    };
  }, [open]);

  function dismiss() {
    const day = partnerDialogDay();
    dismissedDay.current = day;
    try { localStorage.setItem(PARTNER_DIALOG_DISMISS_KEY, day); } catch { /* Keep the dismissal in memory for this visit. */ }
    setOpen(false);
  }

  return (
    <dialog ref={dialogRef} aria-labelledby={titleId} aria-describedby={descriptionId} aria-modal="true"
      onCancel={event => { event.preventDefault(); dismiss(); }}
      className="fixed inset-0 m-auto max-h-[calc(100dvh_-_2rem)] w-[calc(100%_-_2rem)] max-w-3xl overflow-hidden rounded-2xl border border-[#e1d5c6] bg-[#f8f5ef] p-0 text-[#342722] shadow-2xl backdrop:bg-[#241c17]/60 backdrop:backdrop-blur-sm">
      <div className="flex max-h-[calc(100dvh_-_2rem)] flex-col">
        <header className="relative shrink-0 px-5 pb-5 pt-6 sm:px-8 sm:pb-6 sm:pt-8">
          <button type="button" aria-label={t("announcementClose")} onClick={dismiss}
            className="absolute right-3 top-3 flex h-11 w-11 items-center justify-center rounded-lg text-[#685447] transition-colors hover:bg-[#eae0d4] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9b422a] sm:right-5 sm:top-5"><X size={21} aria-hidden="true" /></button>
          <div className="mb-4 flex items-center gap-2 pr-12 text-xs font-semibold tracking-wide text-[#806b59]">
            <Image src="/prompt-lens-icon.png" alt="" width={24} height={24} className="h-6 w-6 object-contain" />
            <span>PromptLens</span><span aria-hidden="true">/</span><span>{t("announcementLabel")}</span>
          </div>
          <h2 id={titleId} className="pr-7 text-2xl font-semibold leading-snug sm:text-3xl" style={{ fontFamily: "var(--font-heading)" }}>{t("partnerDialogTitle")}</h2>
          <p id={descriptionId} className="mt-3 max-w-2xl text-base leading-relaxed text-[#756052]">{t("partnerDialogDescription")}</p>
        </header>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-5 pb-5 sm:px-8 sm:pb-8">
          <div className="flex flex-col gap-4">
            {partners.map(partner => (
              <article key={partner.name} aria-label={partner.name} className="flex min-w-0 flex-col rounded-xl border border-[#e2d7c9] bg-[#fffcf6] p-5">
                <div className="flex flex-wrap items-center gap-3">
                  <Image src={partner.logo} alt="" width={44} height={44} className="h-11 w-11 shrink-0 rounded-lg object-contain" />
                  <h3 className="text-xl font-semibold">{partner.name}</h3>
                </div>
                {"offer" in partner ? (
                  <p className="mt-4 text-base leading-relaxed text-[#756052]">{t(partner.offer)}</p>
                ) : (
                  <div className="mt-4 grid gap-5 sm:grid-cols-[minmax(0,1fr)_15rem]">
                    <div>
                      <p className="text-base font-medium leading-relaxed">{t(partner.category)}</p>
                      <ul aria-label={t("partnerFeatures", { provider: partner.name })} className="mt-3 space-y-3 text-base leading-relaxed text-[#756052]">
                        {partner.features.map(feature => <li key={feature} className="flex items-start gap-2"><Check size={16} aria-hidden="true" className="mt-1.5 shrink-0 text-[#9b5e42]" /><span>{t(feature)}</span></li>)}
                      </ul>
                    </div>
                    <section aria-label={t("partnerSignupBenefit")} className="self-start rounded-lg border border-[#ead9c5] bg-[#f6ebdc] p-4">
                      <h4 className="text-sm font-medium text-[#80624d]">{t("partnerSignupBenefit")}</h4>
                      <p className="mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1"><strong className="text-3xl font-semibold tracking-tight text-[#914128]">{partner.bonus}</strong><span className="text-sm font-medium text-[#694e3e]">{t(partner.bonusUnit)}</span></p>
                      <p className="mt-2 text-sm leading-relaxed text-[#756052]">{t(partner.bonusNote)}</p>
                    </section>
                  </div>
                )}
                <a href={partner.href} aria-label={t("partnerVisitProvider", { provider: partner.name })} target="_blank" rel="noopener noreferrer sponsored"
                  className="mt-5 inline-flex min-h-11 items-center justify-between sm:self-end gap-3 rounded-lg border border-[#ddc7b3] px-3 py-2 text-base font-semibold text-[#924128] transition-colors hover:bg-[#f5e9dd] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9b422a]">
                  {t("announcementRegister")}<ArrowUpRight size={17} aria-hidden="true" />
                </a>
              </article>
            ))}
          </div>
          <p className="mt-5 text-sm leading-relaxed text-[#756052]">{t("partnerBenefitsNote")}</p>
        </div>
        <footer className="flex shrink-0 flex-col gap-3 border-t border-[#e5dbcf] bg-[#f2ece3] px-5 py-4 sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <p className="text-sm leading-relaxed text-[#756052]">{t("partnerDismissHint")}</p>
          <button type="button" onClick={dismiss} className="min-h-11 rounded-lg bg-[#aa4d32] px-6 py-2.5 text-base font-semibold text-white transition-colors hover:bg-[#913d26] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9b422a]">{t("partnerContinue")}</button>
        </footer>
      </div>
    </dialog>
  );
}
