"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Plus, Pencil } from "lucide-react";
import { saveProject } from "@/lib/server/actions/projects";
import { ActionForm } from "@/components/ui/action-form";
import { Button, SubmitButton } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/format";

export interface ProjectData {
  id?: string; name: string; slug: string; description: string | null;
  daily_budget_usd: number | null; monthly_budget_usd: number | null; rpm_limit: number | null;
  default_route_id: string | null; allow_all_routes: boolean; routes: string[]; is_enabled: boolean;
}
export interface RouteOption { id: string; alias: string; is_enabled: boolean }

const EMPTY: ProjectData = {
  name: "", slug: "", description: null, daily_budget_usd: null, monthly_budget_usd: null, rpm_limit: null,
  default_route_id: null, allow_all_routes: true, routes: [], is_enabled: true,
};

export function ProjectDialog({ project, routes, canEdit }: { project?: ProjectData; routes: RouteOption[]; canEdit: boolean }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const p = project ?? EMPTY;
  const [allowAll, setAllowAll] = useState(p.allow_all_routes);
  const [enabled, setEnabled] = useState(p.is_enabled);
  const [selected, setSelected] = useState<string[]>(p.routes);

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (o) { setAllowAll(p.allow_all_routes); setEnabled(p.is_enabled); setSelected(p.routes); } }}>
      <DialogTrigger asChild>
        {project ? <Button size="sm" disabled={!canEdit}><Pencil />Düzenle</Button>
          : <Button variant="primary" disabled={!canEdit}><Plus />Yeni proje</Button>}
      </DialogTrigger>
      <DialogContent wide title={project ? "Projeyi düzenle" : "Yeni proje"}
        description="Her proje kendi anahtarlarına, bütçesine ve sınırlarına sahiptir.">
        <ActionForm action={saveProject} className="space-y-5"
          onSuccess={(s) => {
            setOpen(false);
            const id = (s.data as { id?: string; created?: boolean })?.id;
            if (!project && id) router.push(`/projeler/${id}`);
          }}>
          {({ errors }) => (
            <>
              <input type="hidden" name="id" value={p.id ?? ""} />
              <input type="hidden" name="allow_all_routes" value={allowAll ? "1" : "0"} />
              <input type="hidden" name="is_enabled" value={enabled ? "1" : "0"} />
              {selected.map((r) => <input key={r} type="hidden" name="routes[]" value={r} />)}

              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Proje adı" error={errors.name}>
                  <Input name="name" defaultValue={p.name} placeholder="Kuzeybatı Haber" autoFocus aria-invalid={!!errors.name} />
                </Field>
                <Field label="Kısa ad" hint="Boş bırakırsan addan üretilir" error={errors.slug}>
                  <Input name="slug" defaultValue={p.slug} placeholder="kuzeybati" />
                </Field>
              </div>
              <Field label="Açıklama" error={errors.description}>
                <Textarea name="description" defaultValue={p.description ?? ""} rows={2} className="min-h-0" placeholder="Bu proje ne için kullanılıyor?" />
              </Field>

              <div className="grid gap-4 sm:grid-cols-3">
                <Field label="Günlük bütçe ($)" hint="Boş = sınırsız" error={errors.daily_budget_usd}>
                  <Input name="daily_budget_usd" inputMode="decimal" defaultValue={p.daily_budget_usd ?? ""} placeholder="5" />
                </Field>
                <Field label="Aylık bütçe ($)" hint="Boş = sınırsız" error={errors.monthly_budget_usd}>
                  <Input name="monthly_budget_usd" inputMode="decimal" defaultValue={p.monthly_budget_usd ?? ""} placeholder="100" />
                </Field>
                <Field label="Dakikalık istek" hint="Boş = sınırsız" error={errors.rpm_limit}>
                  <Input name="rpm_limit" inputMode="numeric" defaultValue={p.rpm_limit ?? ""} placeholder="120" />
                </Field>
              </div>

              <div className="rounded-xl border border-border p-4">
                <div className="flex items-center justify-between gap-4">
                  <div>
                    <p className="text-[13px] font-medium">Tüm modeller</p>
                    <p className="text-xs text-text-3">Kapalıysa proje yalnızca seçtiğin takma adları kullanabilir</p>
                  </div>
                  <Switch checked={allowAll} onCheckedChange={setAllowAll} />
                </div>
                <div className={cn("grid transition-[grid-template-rows,opacity] duration-300", allowAll ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100")}>
                  <div className="overflow-hidden">
                    <div className="flex flex-wrap gap-2 pt-4">
                      {routes.length === 0 && <p className="text-xs text-text-3">Henüz takma ad yok. Önce Modeller sayfasından oluştur.</p>}
                      {routes.map((r) => {
                        const on = selected.includes(r.id);
                        return (
                          <button type="button" key={r.id}
                            onClick={() => setSelected((s) => (on ? s.filter((x) => x !== r.id) : [...s, r.id]))}
                            className={cn("rounded-full border px-3 py-1 font-mono text-xs transition-all duration-150",
                              on ? "border-accent bg-accent-soft text-accent-text" : "border-border text-text-2 hover:border-border-strong")}>
                            {r.alias}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              </div>

              <Field label="Varsayılan model" hint="İstekte model belirtilmezse (veya 'default' yazılırsa) bu kullanılır" error={errors.default_route_id}>
                <Select name="default_route_id" defaultValue={p.default_route_id ?? ""}>
                  <option value="">Genel varsayılan</option>
                  {routes.map((r) => <option key={r.id} value={r.id}>{r.alias}{r.is_enabled ? "" : " (kapalı)"}</option>)}
                </Select>
              </Field>

              <label className="flex items-center justify-between gap-4 rounded-xl border border-border p-4">
                <span>
                  <span className="block text-[13px] font-medium">Proje açık</span>
                  <span className="block text-xs text-text-3">Kapalıyken bu projenin tüm istekleri reddedilir</span>
                </span>
                <Switch checked={enabled} onCheckedChange={setEnabled} />
              </label>

              <DialogFooter>
                <DialogClose asChild><Button type="button">Vazgeç</Button></DialogClose>
                <SubmitButton>{project ? "Kaydet" : "Oluştur"}</SubmitButton>
              </DialogFooter>
            </>
          )}
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
