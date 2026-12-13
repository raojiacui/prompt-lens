"use client";

import { useEffect, useId, useRef, useState } from "react";
import Image from "next/image";
import { ArrowUpRight, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { INFISTAR_REGISTRATION_URL, KIE_REGISTRATION_URL, HIAPI_REGISTRATION_URL } from "@/lib/ai/providers";
import { isPartnerDialogDismissed, PARTNER_DIALOG_DISMISS_KEY, partnerDialogDay } from "@/lib/partner-dialog";

const partners = [
  { name: "Infistar", logo: "/partners/infistar-logo.jpg", href: INFISTAR_REGISTRATION_URL },
  { name: "KIE", logo: "/partners/kie-logo.png", href: KIE_REGISTRATION_URL },
  { name: "HiAPI", logo: "/partners/hiapi-logo.svg", href: HIAPI_REGISTRATION_URL },
] as const;

export function PartnerDialog({ previewEveryVisit = false }: { previewEveryVisit?: boolean }) {
  const t = useTranslations("home");
  const settings = useTranslations("settings");
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const dismissedDay = useRef<string | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (previewEveryVisit) { setOpen(true); return; }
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
  }, [previewEveryVisit]);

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
    if (previewEveryVisit) { setOpen(false); return; }
    const day = partnerDialogDay();
    dismissedDay.current = day;
    try { localStorage.setItem(PARTNER_DIALOG_DISMISS_KEY, day); } catch { /* Keep the dismissal in memory for this visit. */ }
    setOpen(false);
  }

  return (
    <dialog ref={dialogRef} aria-labelledby={titleId} aria-describedby={descriptionId} aria-modal="true"
      onCancel={event => { event.preventDefault(); dismiss(); }}
      className="fixed inset-0 m-auto max-h-[min(680px,85dvh)] w-[calc(100%_-_2rem)] max-w-[560px] overflow-hidden rounded-2xl border border-[#e1d5c6] bg-[#f8f5ef] p-0 text-[#342722] shadow-2xl backdrop:bg-[#241c17]/50">
      <div className="flex max-h-[min(680px,85dvh)] flex-col">
        <header className="relative shrink-0 border-b border-[#e5dbcf] px-5 py-4">
          <button type="button" aria-label={t("announcementClose")} onClick={dismiss}
            className="absolute right-2 top-2 flex h-11 w-11 items-center justify-center rounded-lg text-[#685447] hover:bg-[#eae0d4] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#9b422a]"><X size={20} aria-hidden="true" /></button>
          <h2 id={titleId} className="pr-10 text-xl font-semibold" style={{ fontFamily: "var(--font-heading)" }}>{t("partnerDialogTitle")}</h2>
          <p id={descriptionId} className="mt-1 text-sm leading-relaxed text-[#756052]">{t("partnerDialogDescription")}</p>
        </header>
        <div className="min-h-0 overflow-y-auto overscroll-contain px-5">
          <div className="divide-y divide-[#e5dbcf]">
            {partners.map(partner => (
              <article key={partner.name} aria-label={partner.name} className="py-4">
                <div className="flex items-center gap-2.5">
                  <Image src={partner.logo} alt="" width={28} height={28} className="h-7 w-7 shrink-0 rounded-md object-contain" />
                  <h3 className="text-base font-semibold">{partner.name}</h3>
                  <a href={partner.href} aria-label={t("partnerVisitProvider", { provider: partner.name })} target="_blank" rel="noopener noreferrer sponsored"
                    className="ml-auto inline-flex min-h-11 shrink-0 items-center gap-1 text-sm font-semibold text-[#924128] underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#9b422a]">
                    {t("announcementRegister")}<ArrowUpRight size={15} aria-hidden="true" />
                  </a>
                </div>
                <div className="mt-1 space-y-2 text-base leading-relaxed text-[#756052]">
                  {partner.name === "Infistar" ? <>
                    <p>{settings("infistarDesc").replace(/^\s*\|\s*/, "")}</p>
                    <p>{settings("infistarPricing")}</p>
                    <p>{settings("infistarCoding")}</p>
                    <p className="font-medium text-[#924128]"><a href={INFISTAR_REGISTRATION_URL} target="_blank" rel="noopener noreferrer sponsored" className="underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#9b422a]">{settings("infistarGift")}</a></p>
                  </> : partner.name === "KIE" ? <>
                    <p>{t("partnerKieDescription")}</p>
                    <p className="font-medium text-[#924128]"><a href={partner.href} target="_blank" rel="noopener noreferrer sponsored" className="underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#9b422a]">{t("partnerKieBenefit")}</a></p>
                  </> : <>
                    <p>{t("partnerHiapiDescription")}</p>
                    <p className="font-medium text-[#924128]"><a href={partner.href} target="_blank" rel="noopener noreferrer sponsored" className="underline-offset-4 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#9b422a]">{t("partnerHiapiBenefit")}</a></p>
                  </>}
                </div>
              </article>
            ))}
          </div>
          <p className="border-t border-[#e5dbcf] py-3 text-xs leading-relaxed text-[#756052]">{t("partnerBenefitsNote")}</p>
        </div>
        <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-[#e5dbcf] px-5 py-3">
          <p className="text-xs leading-relaxed text-[#756052]">{t(previewEveryVisit ? "partnerPreviewHint" : "partnerDismissHint")}</p>
          <button type="button" onClick={dismiss} className="min-h-11 shrink-0 rounded-lg bg-[#aa4d32] px-4 py-2 text-sm font-semibold text-white hover:bg-[#913d26] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9b422a]">{t("partnerContinue")}</button>
        </footer>
      </div>
    </dialog>
  );
}
