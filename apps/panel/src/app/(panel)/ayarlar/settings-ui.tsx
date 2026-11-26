"use client";
import { useState } from "react";
import { Power } from "lucide-react";
import { saveSettings, toggleGateway } from "@/lib/server/actions/users";
import { ActionForm } from "@/components/ui/action-form";
import { SubmitButton } from "@/components/ui/button";
import { Field, Input } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { ToggleSwitch } from "@/components/ui/controls";
import { cn } from "@/lib/format";

export interface SettingsData {
  gateway_enabled: boolean; log_bodies: boolean; body_retention_days: number; log_retention_days: number;
  timezone: string; global_daily_budget_usd: number | null;
  job_ai_concurrency: number; job_translate_concurrency: number; job_retention_days: number; job_max_attempts: number;
}

export function GatewaySwitch({ on, canEdit }: { on: boolean; canEdit: boolean }) {
  return (
    <div className={cn("flex flex-col gap-4 rounded-2xl border p-5 transition-colors duration-300 sm:flex-row sm:items-center",
      on ? "border-border bg-surface" : "border-bad/30 bg-bad-soft")}>
      <div className={cn("flex size-11 shrink-0 items-center justify-center rounded-xl", on ? "bg-good-soft text-good" : "bg-bad/10 text-bad")}>
        <Power className="size-5" />
      </div>
      <div className="flex-1">
        <p className="text-[15px] font-semibold">{on ? "Geçit çalışıyor" : "Geçit kapalı"}</p>
        <p className="text-[13px] leading-relaxed text-text-2">
          {on ? "Tüm projelerin istekleri kabul ediliyor. Acil durumda buradan tek tıkla hepsini durdurabilirsin."
            : "Tüm API istekleri 503 hatasıyla reddediliyor. Panel denemeleri çalışmaya devam eder."}
        </p>
      </div>
      <ToggleSwitch action={toggleGateway} fields={{}} checked={on} disabled={!canEdit} label="Geçit açık/kapalı" />
    </div>
  );
}

export function SettingsForm({ s, canEdit }: { s: SettingsData; canEdit: boolean }) {
  const [logBodies, setLogBodies] = useState(s.log_bodies);
  return (
    <ActionForm action={saveSettings} className="space-y-5">
      {({ errors }) => (
        <fieldset disabled={!canEdit} className="space-y-5">
          <input type="hidden" name="log_bodies" value={logBodies ? "1" : "0"} />
          <label className="flex items-center justify-between gap-4 rounded-xl border border-border p-4">
            <span>
              <span className="block text-[13px] font-medium">İstek ve yanıt içeriğini sakla</span>
              <span className="block text-xs leading-relaxed text-text-3">Hata ayıklamak için faydalı. Kişisel veri işliyorsan kapatabilirsin; istatistikler etkilenmez.</span>
            </span>
            <Switch checked={logBodies} onCheckedChange={setLogBodies} disabled={!canEdit} />
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="İçerik saklama süresi (gün)" hint="Sonra yalnızca içerik silinir" error={errors.body_retention_days}>
              <Input name="body_retention_days" inputMode="numeric" defaultValue={s.body_retention_days} />
            </Field>
            <Field label="Kayıt saklama süresi (gün)" hint="Günlük istatistik özetleri hiç silinmez" error={errors.log_retention_days}>
              <Input name="log_retention_days" inputMode="numeric" defaultValue={s.log_retention_days} />
            </Field>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Saat dilimi" hint="Gün sınırı ve günlük bütçe buna göre" error={errors.timezone}>
              <Input name="timezone" defaultValue={s.timezone} className="font-mono text-[13px]" />
            </Field>
            <Field label="Genel günlük bütçe ($)" hint="Tüm projeler toplamı. Boş = sınırsız" error={errors.global_daily_budget_usd}>
              <Input name="global_daily_budget_usd" inputMode="decimal" defaultValue={s.global_daily_budget_usd ?? ""} />
            </Field>
          </div>
          <div className="rounded-xl border border-border p-4">
            <p className="text-[13px] font-medium">İşlem hatları</p>
            <p className="mb-4 text-xs leading-relaxed text-text-3">Aynı anda kaç görev çalışır. 0 = o hat durur (işler sırada bekler). Çeviri motoru CPU'da çalıştığı için 1 önerilir; motor içeride cümleleri zaten toplu çevirir.</p>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Field label="AI eşzamanlı" hint="0–64" error={errors.job_ai_concurrency}>
                <Input name="job_ai_concurrency" inputMode="numeric" defaultValue={s.job_ai_concurrency} />
              </Field>
              <Field label="Çeviri eşzamanlı" hint="0–16" error={errors.job_translate_concurrency}>
                <Input name="job_translate_concurrency" inputMode="numeric" defaultValue={s.job_translate_concurrency} />
              </Field>
              <Field label="Deneme sayısı" hint="Görev başına 1–10 (yeni işlerde)" error={errors.job_max_attempts}>
                <Input name="job_max_attempts" inputMode="numeric" defaultValue={s.job_max_attempts} />
              </Field>
              <Field label="İş saklama (gün)" hint="Sonuçlar projeye ulaştıktan sonra" error={errors.job_retention_days}>
                <Input name="job_retention_days" inputMode="numeric" defaultValue={s.job_retention_days} />
              </Field>
            </div>
          </div>
          {canEdit && <div className="flex justify-end"><SubmitButton>Kaydet</SubmitButton></div>}
        </fieldset>
      )}
    </ActionForm>
  );
}
