"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Check, KeyRound, Plus, Settings2, Trash2 } from "lucide-react";
import { toast } from "sonner";
import {
  createPipeline, deleteStep, moveStep, regenerateWebhookSecret, setStepThreshold, updatePipeline,
} from "@/lib/server/actions/pipelines";
import { ActionForm } from "@/components/ui/action-form";
import { Button, SubmitButton } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { ConfirmButton, CopyButton } from "@/components/ui/controls";
import { cn } from "@/lib/format";
import type { Option } from "./step-dialog";

/* ------------------------------------------------------------------
   Yeni hat
   ------------------------------------------------------------------ */
export function NewPipelineDialog({ projects, routes, engines, canEdit }: {
  projects: Option[]; routes: Option[]; engines: Option[]; canEdit: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [tpl, setTpl] = useState<"news" | "empty">("news");
  const router = useRouter();
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild><Button variant="primary" disabled={!canEdit || projects.length === 0}><Plus />Yeni hat</Button></DialogTrigger>
      <DialogContent wide title="Yeni işlem hattı" description="Bir proje, hatta iş bırakır; hat sırayla adımları çalıştırır.">
        <ActionForm action={createPipeline} className="space-y-5"
          onSuccess={(s) => { setOpen(false); const id = (s.data as { id?: string })?.id; if (id) router.push(`/hatlar/${id}`); }}>
          {({ errors }) => (
            <>
              <input type="hidden" name="template" value={tpl} />
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Proje" error={errors.project_id}>
                  <Select name="project_id">{projects.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</Select>
                </Field>
                <Field label="Hat adı" error={errors.name}><Input name="name" defaultValue="Haber işleme" /></Field>
              </div>
              <Field label="Kısa ad" hint="API isteğinde kullanılır: { pipeline: &quot;haber&quot; }" error={errors.slug}>
                <Input name="slug" defaultValue="haber" className="font-mono text-[13px]" />
              </Field>

              <div className="grid gap-2 sm:grid-cols-2">
                {([["news", "Haber işleme", "Değerlendirme (önem, çocuğa uygun, Instagram başlığı) + önem yüksekse özet + çeviri motoruyla çeviri"], ["empty", "Boş hat", "Adımları kendin eklersin"]] as const).map(([v, t, d]) => (
                  <button type="button" key={v} onClick={() => setTpl(v)}
                    className={cn("rounded-xl border p-4 text-left transition-all duration-150", tpl === v ? "border-accent bg-accent-soft/60 ring-1 ring-accent/30" : "border-border hover:border-border-strong")}>
                    <span className="flex items-center justify-between text-[13px] font-semibold">{t}{tpl === v && <Check className="size-4 text-accent" />}</span>
                    <span className="mt-1 block text-xs leading-relaxed text-text-3">{d}</span>
                  </button>
                ))}
              </div>

              <div className={cn("grid transition-[grid-template-rows,opacity] duration-300", tpl === "news" ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0")}>
                <div className="overflow-hidden">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Field label="Değerlendirme modeli"><Select name="eval_alias">{routes.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</Select></Field>
                    <Field label="Özet modeli"><Select name="summary_alias">{routes.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</Select></Field>
                    <Field label="Çeviri motoru" hint={engines.length ? undefined : "Henüz yok — Modeller › Sağlayıcılar'dan ekleyebilirsin"}>
                      <Select name="engine_model_id"><option value="">Yok</option>{engines.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}</Select>
                    </Field>
                    <Field label="Çeviri için yedek AI">
                      <Select name="fallback_alias" defaultValue=""><option value="">Yok</option>{routes.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</Select>
                    </Field>
                  </div>
                </div>
              </div>

              <DialogFooter>
                <DialogClose asChild><Button type="button">Vazgeç</Button></DialogClose>
                <SubmitButton>Oluştur</SubmitButton>
              </DialogFooter>
            </>
          )}
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------
   Hat ayarları
   ------------------------------------------------------------------ */
export function PipelineSettingsDialog({ p, canEdit }: {
  p: { id: string; name: string; slug: string; description: string | null; default_priority: number; callback_url: string | null; is_enabled: boolean };
  canEdit: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState(p.is_enabled);
  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (o) setEnabled(p.is_enabled); }}>
      <DialogTrigger asChild><Button disabled={!canEdit}><Settings2 />Ayarlar</Button></DialogTrigger>
      <DialogContent title="Hat ayarları">
        <ActionForm action={updatePipeline} onSuccess={() => setOpen(false)} className="space-y-4">
          {({ errors }) => (
            <>
              <input type="hidden" name="id" value={p.id} />
              <input type="hidden" name="is_enabled" value={enabled ? "1" : "0"} />
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Ad" error={errors.name}><Input name="name" defaultValue={p.name} /></Field>
                <Field label="Kısa ad" error={errors.slug}><Input name="slug" defaultValue={p.slug} className="font-mono text-[13px]" /></Field>
              </div>
              <Field label="Açıklama"><Textarea name="description" defaultValue={p.description ?? ""} rows={2} className="min-h-0" /></Field>
              <Field label="Varsayılan öncelik" hint="-100 ile 100 arası. Büyük olan önce işlenir; istekte 'priority' ile değiştirilebilir." error={errors.default_priority}>
                <Input name="default_priority" defaultValue={p.default_priority} inputMode="numeric" className="max-w-32" />
              </Field>
              <Field label="Webhook adresi" hint="İş bitince sonuç bu adrese POST edilir. Boş bırakırsan proje sonuçları sorgulayarak alır." error={errors.callback_url}>
                <Input name="callback_url" defaultValue={p.callback_url ?? ""} placeholder="https://site.com/api/ai-sonuc" />
              </Field>
              <label className="flex items-center justify-between gap-4 rounded-xl border border-border p-4">
                <span>
                  <span className="block text-[13px] font-medium">Hat açık</span>
                  <span className="block text-xs text-text-3">Kapalıyken yeni işler reddedilir, sıradakiler bekler</span>
                </span>
                <Switch checked={enabled} onCheckedChange={setEnabled} />
              </label>
              <DialogFooter>
                <DialogClose asChild><Button type="button">Vazgeç</Button></DialogClose>
                <SubmitButton>Kaydet</SubmitButton>
              </DialogFooter>
            </>
          )}
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

export function WebhookSecretButton({ id, has, canEdit }: { id: string; has: boolean; canEdit: boolean }) {
  const [secret, setSecret] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <>
      <Button size="sm" disabled={!canEdit} loading={pending}
        onClick={() => start(async () => {
          const fd = new FormData(); fd.set("id", id);
          const r = await regenerateWebhookSecret(null, fd);
          if (r?.ok) setSecret((r.data as { secret: string }).secret); else toast.error(r?.error ?? "Başarısız");
        })}>
        <KeyRound />{has ? "Anahtarı yenile" : "İmza anahtarı oluştur"}
      </Button>
      <Dialog open={!!secret} onOpenChange={(o) => !o && setSecret(null)}>
        <DialogContent title="Webhook imza anahtarı" description="Yalnızca şimdi gösterilir. Alıcı uygulamada isteği doğrulamak için kullan.">
          <div className="anim-enter space-y-3">
            <div className="break-all rounded-xl border border-border bg-surface-2 p-3 font-mono text-[13px]">{secret}</div>
            <CopyButton value={secret ?? ""} label="Kopyala" className="w-full" />
          </div>
          <DialogFooter><DialogClose asChild><Button variant="primary">Kaydettim</Button></DialogClose></DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

/* ------------------------------------------------------------------
   Adım kartındaki küçük denetimler
   ------------------------------------------------------------------ */
export function ThresholdEditor({ stepId, value, label, canEdit }: { stepId: string; value: number; label: string; canEdit: boolean }) {
  const [v, setV] = useState(String(value));
  const [pending, start] = useTransition();
  const dirty = v !== String(value);
  return (
    <form className="inline-flex items-center gap-2" onSubmit={(e) => {
      e.preventDefault();
      start(async () => {
        const fd = new FormData(); fd.set("id", stepId); fd.set("value", v);
        const r = await setStepThreshold(null, fd);
        if (r?.ok) toast.success(r.message); else { toast.error(r?.error ?? "Başarısız"); setV(String(value)); }
      });
    }}>
      <span className="text-[13px] text-text-2">{label}</span>
      <Input value={v} onChange={(e) => setV(e.target.value)} disabled={!canEdit} inputMode="numeric"
        className="h-8 w-16 text-center font-semibold tabular" aria-label="Eşik değeri" />
      <Button size="sm" variant={dirty ? "primary" : "ghost"} type="submit" disabled={!dirty || pending || !canEdit} loading={pending}
        className={cn("transition-opacity", dirty ? "opacity-100" : "pointer-events-none opacity-0")}>Kaydet</Button>
    </form>
  );
}

export function StepMenu({ id, name, first, last, canEdit }: { id: string; name: string; first: boolean; last: boolean; canEdit: boolean }) {
  const [pending, start] = useTransition();
  const move = (dir: "up" | "down") => start(async () => {
    const fd = new FormData(); fd.set("id", id); fd.set("dir", dir);
    const r = await moveStep(null, fd);
    if (!r?.ok) toast.error(r?.error ?? "Başarısız");
  });
  return (
    <>
      <Button size="icon" variant="ghost" disabled={!canEdit || first || pending} onClick={() => move("up")} aria-label="Yukarı"><ArrowUp /></Button>
      <Button size="icon" variant="ghost" disabled={!canEdit || last || pending} onClick={() => move("down")} aria-label="Aşağı"><ArrowDown /></Button>
      <ConfirmButton action={deleteStep} fields={{ id }} disabled={!canEdit} size="icon" variant="ghost"
        title={`“${name}” adımı silinsin mi?`} description="Sıradaki işlerde bu adımın görevleri çalışmaz.">
        <Trash2 />
      </ConfirmButton>
    </>
  );
}
