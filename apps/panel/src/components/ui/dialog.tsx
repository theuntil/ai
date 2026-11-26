"use client";
import type { ReactNode } from "react";
import { Dialog as D } from "radix-ui";
import { X } from "lucide-react";
import { cn } from "@/lib/format";

export const Dialog = D.Root;
export const DialogTrigger = D.Trigger;
export const DialogClose = D.Close;

export function DialogContent({
  title, description, children, className, wide,
}: { title: ReactNode; description?: ReactNode; children: ReactNode; className?: string; wide?: boolean }) {
  return (
    <D.Portal>
      <D.Overlay className="overlay fixed inset-0 z-50 bg-black/30 backdrop-blur-[2px]" />
      <D.Content
        className={cn(
          "dialog fixed left-1/2 top-1/2 z-50 max-h-[calc(100dvh-2rem)] w-[calc(100vw-2rem)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto",
          "rounded-2xl border border-border bg-surface p-5 shadow-[var(--shadow-lg)] sm:p-6",
          wide ? "max-w-2xl" : "max-w-lg",
          className,
        )}
      >
        <div className="mb-5 flex items-start justify-between gap-4">
          <div className="space-y-1">
            <D.Title className="text-base font-semibold tracking-tight">{title}</D.Title>
            {description ? <D.Description className="text-sm leading-relaxed text-text-2">{description}</D.Description>
              : <D.Description className="sr-only">{typeof title === "string" ? title : "Pencere"}</D.Description>}
          </div>
          <D.Close className="-m-1.5 rounded-lg p-1.5 text-text-3 transition-colors hover:bg-surface-3 hover:text-text" aria-label="Kapat">
            <X className="size-4" />
          </D.Close>
        </div>
        {children}
      </D.Content>
    </D.Portal>
  );
}

export function DialogFooter({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}>{children}</div>;
}

/** Yandan açılan panel (ayrıntılar, mobil menü) */
export function SheetContent({
  title, children, side = "right", className, description,
}: { title: ReactNode; children: ReactNode; side?: "right" | "left"; className?: string; description?: ReactNode }) {
  return (
    <D.Portal>
      <D.Overlay className="overlay fixed inset-0 z-50 bg-black/30 backdrop-blur-[2px]" />
      <D.Content
        className={cn(
          "fixed top-0 z-50 flex h-dvh flex-col border-border bg-surface shadow-[var(--shadow-lg)]",
          side === "right" ? "sheet-right right-0 w-full max-w-xl border-l" : "sheet-left left-0 w-72 border-r",
          className,
        )}
      >
        <div className="flex items-center justify-between gap-4 border-b border-border px-5 py-4">
          <div className="min-w-0">
            <D.Title className="truncate text-base font-semibold tracking-tight">{title}</D.Title>
            {description ? <D.Description className="mt-0.5 text-xs text-text-3">{description}</D.Description>
              : <D.Description className="sr-only">Ayrıntılar</D.Description>}
          </div>
          <D.Close className="rounded-lg p-1.5 text-text-3 transition-colors hover:bg-surface-3 hover:text-text" aria-label="Kapat">
            <X className="size-4" />
          </D.Close>
        </div>
        <div className="flex-1 overflow-y-auto">{children}</div>
      </D.Content>
    </D.Portal>
  );
}
