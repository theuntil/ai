import { cn } from "@/lib/format";

export type Variant = "primary" | "secondary" | "ghost" | "danger" | "danger-soft";
export type Size = "sm" | "md" | "icon";

export const base =
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl font-medium select-none " +
  "transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-out " +
  "active:scale-[0.98] disabled:pointer-events-none disabled:opacity-50 [&_svg]:shrink-0";

export const variants: Record<Variant, string> = {
  primary: "bg-accent text-white hover:bg-accent-hover shadow-[0_1px_2px_rgba(0,0,0,0.08)]",
  secondary: "bg-surface text-text border border-border hover:bg-surface-2 hover:border-border-strong shadow-[var(--shadow-sm)]",
  ghost: "text-text-2 hover:bg-surface-3 hover:text-text",
  danger: "bg-bad text-white hover:opacity-90",
  "danger-soft": "text-bad hover:bg-bad-soft",
};
export const sizes: Record<Size, string> = {
  sm: "h-8 px-3 text-[13px] [&_svg]:size-3.5",
  md: "h-10 px-4 text-sm [&_svg]:size-4",
  icon: "size-9 [&_svg]:size-4",
};

export function buttonClass(variant: Variant = "secondary", size: Size = "md", className?: string): string {
  return cn(base, variants[variant], sizes[size], className);
}
