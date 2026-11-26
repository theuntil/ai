"use client";
import { useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Check, Copy } from "lucide-react";
import { toast } from "sonner";
import type { ActionState } from "@/lib/action-state";
import { Switch } from "./switch";
import { Button, type ButtonProps } from "./button";
import { Dialog, DialogContent, DialogFooter, DialogTrigger, DialogClose } from "./dialog";
import { cn } from "@/lib/format";

type Action = (prev: ActionState, fd: FormData) => Promise<ActionState>;

function run(action: Action, fields: Record<string, string>): Promise<ActionState> {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return action(null, fd);
}

/**
 * Anında aç/kapa. Ekranda hemen değişir (iyimser güncelleme);
 * sunucu reddederse eski haline döner.
 */
export function ToggleSwitch({
  action, fields, checked, disabled, label, onLabel, offLabel,
}: {
  action: Action; fields: Record<string, string>; checked: boolean; disabled?: boolean;
  label?: string; onLabel?: string; offLabel?: string;
}) {
  const [value, setValue] = useState(checked);
  const [pending, start] = useTransition();
  const [prevChecked, setPrevChecked] = useState(checked);
  if (checked !== prevChecked) { setPrevChecked(checked); setValue(checked); }

  return (
    <label className={cn("inline-flex items-center gap-2.5", disabled ? "cursor-not-allowed" : "cursor-pointer")}>
      <Switch
        checked={value}
        disabled={disabled || pending}
        aria-label={label}
        onCheckedChange={(v) => {
          setValue(v);
          start(async () => {
            const r = await run(action, { ...fields, enabled: v ? "1" : "0" });
            if (!r?.ok) { setValue(!v); toast.error(r?.error ?? "İşlem başarısız"); }
            else toast.success(r.message);
          });
        }}
      />
      {(onLabel || offLabel) && <span className="text-[13px] text-text-2">{value ? onLabel : offLabel}</span>}
    </label>
  );
}

/** Onay isteyen işlem (silme gibi geri alınamaz şeyler) */
export function ConfirmButton({
  action, fields, title, description, confirmLabel = "Sil", children, variant = "danger-soft", size = "sm", disabled, tone = "danger", redirectTo,
}: {
  action: Action; fields: Record<string, string>; title: string; description: ReactNode; confirmLabel?: string;
  children: ReactNode; variant?: ButtonProps["variant"]; size?: ButtonProps["size"]; disabled?: boolean; tone?: "danger" | "primary"; redirectTo?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button variant={variant} size={size} disabled={disabled}>{children}</Button></DialogTrigger>
      <DialogContent title={title} description={description}>
        <DialogFooter>
          <DialogClose asChild><Button variant="secondary">Vazgeç</Button></DialogClose>
          <Button
            variant={tone === "danger" ? "danger" : "primary"}
            loading={pending}
            onClick={() => start(async () => {
              const r = await run(action, fields);
              if (r?.ok) { toast.success(r.message); setOpen(false); if (redirectTo) router.push(redirectTo); }
              else toast.error(r?.error ?? "İşlem başarısız");
            })}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function CopyButton({ value, label = "Kopyala", className }: { value: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false);
  return (
    <Button
      type="button" size="sm" variant="secondary" className={className}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setDone(true);
          setTimeout(() => setDone(false), 1500);
        } catch { toast.error("Kopyalanamadı; elle seçip kopyala."); }
      }}
    >
      {done ? <Check className="text-good" /> : <Copy />}
      {done ? "Kopyalandı" : label}
    </Button>
  );
}
