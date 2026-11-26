"use client";
import { useEffect } from "react";
import { useRouter } from "next/navigation";

/** Açık iş varken listeyi 5 sn'de bir tazeler (sekme görünürken). */
export function AutoRefresh({ active }: { active: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, 5000);
    return () => clearInterval(t);
  }, [active, router]);
  return null;
}
