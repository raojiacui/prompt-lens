"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { LifeBuoy } from "lucide-react";
import { useLocale } from "next-intl";

export function SupportUnreadBadge({admin=false}:{admin?:boolean}){
  const [count,setCount]=useState(0),zh=useLocale()==='zh';
  useEffect(()=>{
    const controller=new AbortController();let pending=false;
    const load=async()=>{if(pending||document.visibilityState==='hidden')return;pending=true;try{
      const response=await fetch(`/api/support/tickets?countOnly=1${admin?'&scope=admin':''}`,{cache:'no-store',signal:controller.signal});
      if(response.ok){const data=await response.json();setCount(data.unread||0);}
    }catch{/* The full inbox shows fetch errors; never show a fabricated unread count. */}finally{pending=false;}};
    void load();window.addEventListener('focus',load);window.addEventListener('support-tickets-changed',load);
    return()=>{controller.abort();window.removeEventListener('focus',load);window.removeEventListener('support-tickets-changed',load);};
  },[admin]);
  return count>0?<span aria-label={zh?`${count} 条工单更新`:`${count} ticket updates`} className="ml-auto inline-flex min-w-5 items-center justify-center rounded-full bg-[#D97757] px-1.5 py-0.5 text-[10px] leading-none text-white">{count>99?'99+':count}</span>:null;
}
export function SupportInboxLink(){
  const zh=useLocale()==='zh';
  return <Link href="/dashboard?tab=tickets&scope=admin" className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-border px-3 text-sm hover:bg-[var(--color-bg-base)]"><LifeBuoy className="h-4 w-4"/>{zh?'工单管理':'Support inbox'}<SupportUnreadBadge admin/></Link>;
}
