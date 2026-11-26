import Link from "next/link";
import { buttonClass } from "@/components/ui/button-styles";

export default function NotFound() {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center px-4 text-center">
      <p className="text-5xl font-semibold tracking-tight text-text-3">404</p>
      <p className="mt-3 text-sm text-text-2">Aradığın sayfa bulunamadı.</p>
      <Link href="/" className={buttonClass("secondary", "md", "mt-6")}>Ana sayfaya dön</Link>
    </main>
  );
}
