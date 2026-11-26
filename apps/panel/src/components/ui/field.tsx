"use client";
import { forwardRef, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/format";

const control =
  "w-full rounded-xl border border-border bg-surface px-3 text-sm text-text placeholder:text-text-3 " +
  "shadow-[var(--shadow-sm)] transition-[border-color,box-shadow] duration-150 " +
  "hover:border-border-strong focus:border-accent focus:outline-none focus:shadow-[0_0_0_3px_var(--ring)] " +
  "disabled:opacity-60 disabled:cursor-not-allowed aria-[invalid=true]:border-bad";

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function Input({ className, ...p }, ref) {
  return <input ref={ref} className={cn(control, "h-10", className)} {...p} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...p }, ref) {
  return <textarea ref={ref} className={cn(control, "min-h-24 py-2.5 leading-relaxed", className)} {...p} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement>>(function Select({ className, children, ...p }, ref) {
  return (
    <div className="relative">
      <select ref={ref} className={cn(control, "h-10 appearance-none pr-9", className)} {...p}>{children}</select>
      <ChevronDown className="pointer-events-none absolute right-3 top-1/2 size-4 -translate-y-1/2 text-text-3" />
    </div>
  );
});

export function Field({
  label, hint, error, children, className, htmlFor,
}: { label?: ReactNode; hint?: ReactNode; error?: string; children: ReactNode; className?: string; htmlFor?: string }) {
  return (
    <div className={cn("space-y-1.5", className)}>
      {label && <label htmlFor={htmlFor} className="block text-[13px] font-medium text-text">{label}</label>}
      {children}
      {error ? <p className="text-xs text-bad">{error}</p> : hint ? <p className="text-xs leading-relaxed text-text-3">{hint}</p> : null}
    </div>
  );
}
