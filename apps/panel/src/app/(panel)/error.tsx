"use client";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function PanelError({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="flex flex-col items-center justify-center py-24 text-center">
      <div className="mb-4 flex size-12 items-center justify-center rounded-2xl bg-bad-soft text-bad"><AlertTriangle className="size-5" /></div>
      <p className="text-sm font-medium">Bu sayfa yüklenirken bir sorun oldu</p>
      <p className="mt-1 max-w-sm text-[13px] text-text-3">Veritabanı geçici olarak erişilemiyor olabilir. Biraz sonra tekrar dene.</p>
      <Button className="mt-5" onClick={reset}>Tekrar dene</Button>
    </div>
  );
}
