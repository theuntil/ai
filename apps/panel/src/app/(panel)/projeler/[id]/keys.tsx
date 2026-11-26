"use client";
import { useState } from "react";
import { KeyRound, Plus, ShieldAlert, Trash2 } from "lucide-react";
import { createKey, deleteKey, toggleKey } from "@/lib/server/actions/projects";
import { ActionForm } from "@/components/ui/action-form";
import { Button, SubmitButton } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/field";
import { ConfirmButton, CopyButton, ToggleSwitch } from "@/components/ui/controls";
import { Badge, Empty, Mono } from "@/components/ui/bits";
import { ago, dateTime } from "@/lib/format";

export interface KeyRow {
  id: string; name: string; prefix: string; is_enabled: boolean; expires_at: string | null;
  rpm_limit: number | null; last_used_at: string | null; created_at: string; created_by_name: string | null;
}

export function NewKeyDialog({ projectId, canEdit, baseUrl }: { projectId: string; canEdit: boolean; baseUrl: string }) {
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState<string | null>(null);

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setTimeout(() => setKey(null), 200); }}>
      <DialogTrigger asChild><Button size="sm" variant="primary" disabled={!canEdit}><Plus />Yeni anahtar</Button></DialogTrigger>
      {key ? (
        <DialogContent title="Anahtarın hazır" description="Bu anahtar yalnızca şimdi gösterilir. Kopyalayıp güvenli bir yere kaydet.">
          <div className="anim-enter space-y-4">
            <div className="rounded-xl border border-border bg-surface-2 p-3">
              <p className="break-all font-mono text-[13px]">{key}</p>
            </div>
            <CopyButton value={key} label="Anahtarı kopyala" className="w-full" />
            <div className="space-y-2">
              <p className="text-[13px] font-medium">Projenin .env dosyasına:</p>
              <pre className="whitespace-pre-wrap break-all rounded-xl bg-surface-3 p-3 font-mono text-[12px] leading-relaxed">{`OPENAI_BASE_URL=${baseUrl}\nOPENAI_API_KEY=${key}`}</pre>
              <CopyButton value={`OPENAI_BASE_URL=${baseUrl}\nOPENAI_API_KEY=${key}`} label=".env satırlarını kopyala" />
            </div>
            <p className="flex items-start gap-2 rounded-xl bg-warn-soft px-3 py-2.5 text-xs leading-relaxed text-warn">
              <ShieldAlert className="mt-0.5 size-4 shrink-0" />
              Anahtarı tarayıcıda çalışan koda (web sitesi, mobil uygulama) koyma. Yalnızca sunucu tarafında kullan.
            </p>
          </div>
          <DialogFooter><DialogClose asChild><Button variant="primary">Kaydettim, kapat</Button></DialogClose></DialogFooter>
        </DialogContent>
      ) : (
        <DialogContent title="Yeni API anahtarı" description="Bu proje adına istek atmak için kullanılır.">
          <ActionForm action={createKey} silent onSuccess={(s) => setKey((s.data as { key: string }).key)} className="space-y-4">
            {({ errors }) => (
              <>
                <input type="hidden" name="project_id" value={projectId} />
                <Field label="Anahtar adı" hint="Nerede kullanılacağını yaz, ör. “haber-ai sunucu”" error={errors.name}>
                  <Input name="name" autoFocus placeholder="haber-ai sunucu" aria-invalid={!!errors.name} />
                </Field>
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="Geçerlilik (gün)" hint="Boş = süresiz" error={errors.expires_days}>
                    <Input name="expires_days" inputMode="numeric" placeholder="365" />
                  </Field>
                  <Field label="Dakikalık istek sınırı" hint="Boş = proje sınırı" error={errors.rpm_limit}>
                    <Input name="rpm_limit" inputMode="numeric" placeholder="60" />
                  </Field>
                </div>
                <DialogFooter>
                  <DialogClose asChild><Button type="button">Vazgeç</Button></DialogClose>
                  <SubmitButton><KeyRound />Anahtar üret</SubmitButton>
                </DialogFooter>
              </>
            )}
          </ActionForm>
        </DialogContent>
      )}
    </Dialog>
  );
}

export function KeysList({ keys, canEdit }: { keys: KeyRow[]; canEdit: boolean }) {
  if (keys.length === 0) {
    return <Empty icon={<KeyRound />} title="Anahtar yok" description="Bu projenin istek atabilmesi için bir anahtar üret." />;
  }
  return (
    <ul className="divide-y divide-border">
      {keys.map((k) => {
        const expired = k.expires_at && new Date(k.expires_at) < new Date();
        return (
          <li key={k.id} className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[13.5px] font-medium">{k.name}</span>
                <Mono>{k.prefix}…</Mono>
                {expired ? <Badge tone="bad">Süresi doldu</Badge> : !k.is_enabled ? <Badge>Kapalı</Badge> : null}
                {k.rpm_limit ? <Badge tone="neutral">{k.rpm_limit}/dk</Badge> : null}
              </div>
              <p className="mt-1 text-xs text-text-3">
                Son kullanım: {ago(k.last_used_at)} · Oluşturma: {dateTime(k.created_at)}{k.created_by_name ? ` · ${k.created_by_name}` : ""}
                {k.expires_at ? ` · Bitiş: ${dateTime(k.expires_at)}` : ""}
              </p>
            </div>
            <div className="flex items-center gap-3">
              <ToggleSwitch action={toggleKey} fields={{ id: k.id }} checked={k.is_enabled} disabled={!canEdit} label="Anahtar açık/kapalı" />
              <ConfirmButton action={deleteKey} fields={{ id: k.id }} disabled={!canEdit} size="icon" variant="ghost"
                title="Anahtar silinsin mi?" description={<>“{k.name}” anahtarıyla gelen istekler hemen reddedilecek. Bu işlem geri alınamaz.</>}>
                <Trash2 />
              </ConfirmButton>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
