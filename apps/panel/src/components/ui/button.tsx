"use client";
import { forwardRef, type ButtonHTMLAttributes } from "react";
import { useFormStatus } from "react-dom";
import { useFormPending } from "./action-form";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/format";

import { base, variants, sizes, type Variant, type Size } from "./button-styles";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "secondary", size = "md", loading, className, children, disabled, ...p }, ref,
) {
  return (
    <button ref={ref} className={cn(base, variants[variant], sizes[size], className)} disabled={disabled || loading} {...p}>
      {loading && <Loader2 className="animate-spin" />}
      {children}
    </button>
  );
});

export { buttonClass } from "./button-styles";

/** Form gönderilirken kendiliğinden "yükleniyor" olur */
export function SubmitButton({ children, variant = "primary", ...p }: ButtonProps) {
  const { pending } = useFormStatus();
  const ctxPending = useFormPending();
  return <Button type="submit" variant={variant} loading={pending || ctxPending} {...p}>{children}</Button>;
}
