"use client";

import { useState } from "react";
import Image from "next/image";
import { ArrowUpRight, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { INFISTAR_REGISTRATION_URL, KIE_REGISTRATION_URL, HIAPI_REGISTRATION_URL } from "@/lib/ai/providers";

const partners = [
  { name: "Infistar", logo: "/partners/infistar-logo.jpg", href: INFISTAR_REGISTRATION_URL, offer: "announcementOffer" },
  { name: "KIE", logo: "/partners/kie-logo.png", href: KIE_REGISTRATION_URL, offer: "announcementKieOffer" },
  { name: "HiAPI", logo: "/partners/hiapi-logo.svg", href: HIAPI_REGISTRATION_URL, offer: "announcementHiapiOffer" },
] as const;

export function ProviderAnnouncement() {
  const t = useTranslations("home");
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;

  return (
    <aside aria-label={t("announcementLabel")} className="relative border-b border-[#5B8193] bg-[#587F92] bg-cover bg-center pl-4 pr-11 py-2.5 text-center text-xs leading-5 text-white sm:text-sm lg:pl-3 lg:text-xs" style={{ backgroundImage: "linear-gradient(rgba(18,48,66,0.25), rgba(18,48,66,0.25)), url('/partners/announcement-blue-texture.png')" }}>
      <div className="mx-auto grid max-w-[1680px] items-center gap-x-3 gap-y-2 lg:grid-cols-[auto_minmax(0,1.8fr)_minmax(0,1fr)_minmax(0,1fr)]">
        <strong className="hidden shrink-0 items-center gap-1 whitespace-nowrap font-semibold lg:inline-flex">
          <Image src="/prompt-lens-icon.png" alt="" width={22} height={22} className="h-[22px] w-[22px] shrink-0 object-contain" />PromptLens
          <span aria-hidden="true" className="ml-1">×</span>
        </strong>
        {partners.map((partner) => (
          <a key={partner.name} href={partner.href} target="_blank" rel="noopener noreferrer sponsored" className="inline-flex min-w-0 items-center justify-center gap-x-1.5 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white/80 lg:border-white/40 lg:px-2 lg:[&:not(:first-of-type)]:border-l">
            <strong className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-semibold">
              <Image src={partner.logo} alt="" width={22} height={22} className="h-[22px] w-[22px] shrink-0 rounded-md object-contain" />{partner.name}
            </strong>
            <span className="min-w-0 text-balance">{t(partner.offer)}{" "}<span className="inline-flex items-center gap-0.5 whitespace-nowrap font-semibold underline underline-offset-4">{t("announcementRegister")}<ArrowUpRight size={14} /></span></span>
          </a>
        ))}
      </div>
      <button type="button" aria-label={t("announcementClose")} onClick={() => setDismissed(true)} className="absolute right-1.5 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md hover:bg-white/15 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white/80"><X size={16} /></button>
    </aside>
  );
}
