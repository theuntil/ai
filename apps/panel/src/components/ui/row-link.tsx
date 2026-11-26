"use client";
import type { ReactNode } from "react";

/**
 * Yalnızca adres çubuğundaki sorgu değişen satır bağlantısı (ör. ?id=… ile ayrıntı paneli).
 * Sunucuya gidip sayfayı yeniden çizmek yerine tarayıcı geçmişini doğrudan günceller;
 * Next.js bunu useSearchParams'a yansıtır. Yeni sekmede açma (Ctrl/⌘/orta tık) normal çalışır.
 */
export function RowLink({ href, className, children }: { href: string; className?: string; children: ReactNode }) {
  return (
    <a
      href={href}
      className={className}
      onClick={(e) => {
        if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        window.history.pushState(null, "", href);
      }}
    >
      {children}
    </a>
  );
}
