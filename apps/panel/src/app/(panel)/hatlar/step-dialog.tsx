"use client";
import { useMemo, useState } from "react";
import { Languages, Pencil, Plus, Sparkles, Trash2 } from "lucide-react";
import type { AiJsonConfig, ConditionOp, FieldType, OutputField, StepCondition, TranslateConfig } from "@aip/core/pipeline";
import { LANG_LABEL } from "@aip/core/pipeline";
import { saveStep } from "@/lib/server/actions/pipelines";
import { ActionForm } from "@/components/ui/action-form";
import { Button, SubmitButton } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { Mono } from "@/components/ui/bits";
import { cn } from "@/lib/format";

export interface StepData {
  id: string; key: string; name: string; kind: "ai_json" | "translate"; is_enabled: boolean;
  config: AiJsonConfig | TranslateConfig; condition: StepCondition | null;
}
export interface OtherStep { key: string; name: string; kind: string; fields: OutputField[] }
export interface Option { value: string; label: string }

const DEFAULT_AI: AiJsonConfig = {
  route_alias: "", system_prompt: "", user_template: "Başlık: {{title}}\n\nSpot: {{summary}}\n\nMetin:\n{{body}}",
  fields: [{ name: "sonuc", type: "string", description: "", required: true, max_length: 500 }],
  max_input_chars: 6000, temperature: null, max_output_tokens: 600,
};
const DEFAULT_TR: TranslateConfig = {
  source_lang: "tr", languages: ["en"], fields: ["title", "summary", "body"],
  engine_model_id: null, fallback_route_alias: null, beam_size: 2, check_numbers: true, engine_retry_first: true,
};
const COMMON_LANGS = ["en", "ru", "ar", "de", "fr", "es", "bg", "el", "fa", "uk", "az", "ka", "ro", "zh"];
const COMMON_FIELDS = ["title", "summary", "body"];
const TYPE_LABEL: Record<FieldType, string> = { integer: "Sayı", boolean: "Evet/Hayır", string: "Metin", string_list: "Liste" };
const OPS: ConditionOp[] = [">=", ">", "<=", "<", "==", "!="];

function Section({ title, children, hint }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-3 rounded-xl border border-border p-4">
      <div>
        <p className="text-[13px] font-semibold">{title}</p>
        {hint && <p className="mt-0.5 text-xs leading-relaxed text-text-3">{hint}</p>}
      </div>
      {children}
    </div>
  );
}

export function StepDialog({
  pipelineId, step, kind, routes, engines, others, canEdit,
}: {
  pipelineId: string; step?: StepData; kind?: "ai_json" | "translate";
  routes: Option[]; engines: Option[]; others: OtherStep[]; canEdit: boolean;
}) {
  const k = step?.kind ?? kind ?? "ai_json";
  const [open, setOpen] = useState(false);
  const init = () => ({
    key: step?.key ?? (k === "translate" ? "ceviri" : ""),
    name: step?.name ?? (k === "translate" ? "Çeviri" : ""),
    enabled: step?.is_enabled ?? true,
    ai: (k === "ai_json" ? { ...DEFAULT_AI, ...(step?.config as AiJsonConfig | undefined) } : DEFAULT_AI) as AiJsonConfig,
    tr: (k === "translate" ? { ...DEFAULT_TR, ...(step?.config as TranslateConfig | undefined) } : DEFAULT_TR) as TranslateConfig,
    cond: step?.condition ?? null,
  });
  const [s, setS] = useState(init);
  const [langInput, setLangInput] = useState("");
  const [fieldInput, setFieldInput] = useState("");

  const condSteps = others.filter((o) => o.kind === "ai_json" && o.key !== s.key);
  const condFields = useMemo(() => condSteps.find((o) => o.key === s.cond?.step)?.fields ?? [], [condSteps, s.cond?.step]);
  const condField = condFields.find((f) => f.name === s.cond?.field);

  const setAi = (p: Partial<AiJsonConfig>) => setS((x) => ({ ...x, ai: { ...x.ai, ...p } }));
  const setTr = (p: Partial<TranslateConfig>) => setS((x) => ({ ...x, tr: { ...x.tr, ...p } }));
  const setField = (i: number, p: Partial<OutputField>) => setAi({ fields: s.ai.fields.map((f, j) => (j === i ? { ...f, ...p } : f)) });

  const config = k === "ai_json" ? s.ai : s.tr;

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (o) setS(init()); }}>
      <DialogTrigger asChild>
        {step ? <Button size="icon" variant="ghost" disabled={!canEdit} aria-label="Düzenle"><Pencil /></Button>
          : <Button size="sm" disabled={!canEdit}>{k === "translate" ? <Languages /> : <Sparkles />}{k === "translate" ? "Çeviri adımı" : "AI adımı"}</Button>}
      </DialogTrigger>
      <DialogContent wide title={step ? `Adımı düzenle: ${step.name}` : k === "translate" ? "Çeviri adımı ekle" : "AI adımı ekle"}
        description={k === "translate" ? "Haberi çeviri motoruyla (AI değil) seçilen dillere çevirir." : "Haberi bir AI modeline gönderir ve tanımladığın alanları JSON olarak alır."}>
        <ActionForm action={saveStep} onSuccess={() => setOpen(false)} className="space-y-4">
          {({ errors }) => (
            <>
              <input type="hidden" name="pipeline_id" value={pipelineId} />
              <input type="hidden" name="id" value={step?.id ?? ""} />
              <input type="hidden" name="kind" value={k} />
              <input type="hidden" name="is_enabled" value={s.enabled ? "1" : "0"} />
              <input type="hidden" name="config_json" value={JSON.stringify(config)} />
              <input type="hidden" name="condition_json" value={s.cond ? JSON.stringify(s.cond) : ""} />

              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Adım adı" error={errors.name}>
                  <Input name="name" value={s.name} onChange={(e) => setS({ ...s, name: e.target.value })} placeholder="Değerlendirme" />
                </Field>
                <Field label="Anahtar" hint="Sonuçta bu adla görünür" error={errors.key}>
                  <Input name="key" value={s.key} onChange={(e) => setS({ ...s, key: e.target.value })} placeholder="degerlendirme" className="font-mono text-[13px]" />
                </Field>
              </div>

              {k === "ai_json" ? (
                <>
                  <Section title="Model ve talimat">
                    <Field label="Model (takma ad)">
                      <Select value={s.ai.route_alias} onChange={(e) => setAi({ route_alias: e.target.value })}>
                        <option value="">Seç…</option>
                        {routes.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                      </Select>
                    </Field>
                    <Field label="Talimat (sistem mesajı)" hint="Çıktı biçimi (JSON şeması) alanlardan otomatik eklenir; burada yazman gerekmez.">
                      <Textarea value={s.ai.system_prompt} onChange={(e) => setAi({ system_prompt: e.target.value })} rows={9} className="text-[13px]" />
                    </Field>
                    <Field label="Haber şablonu" hint={<>İş girdisindeki alanlar: <Mono>{"{{title}}"}</Mono> <Mono>{"{{summary}}"}</Mono> <Mono>{"{{body}}"}</Mono> ya da gönderdiğin başka bir alan</>}>
                      <Textarea value={s.ai.user_template} onChange={(e) => setAi({ user_template: e.target.value })} rows={5} className="font-mono text-[12px]" />
                    </Field>
                  </Section>

                  <Section title="Çıktı alanları" hint="Modelin döndüreceği alanlar. Türü ve sınırları geçit tarafından zorlanır: puan aralık dışındaysa düzeltilir, zorunlu alan eksikse tekrar denenir.">
                    <div className="space-y-2">
                      {s.ai.fields.map((f, i) => (
                        <div key={i} className="anim-enter grid gap-2 rounded-lg bg-surface-2 p-2.5 sm:grid-cols-[1fr_110px_1fr_auto]">
                          <Input value={f.name} onChange={(e) => setField(i, { name: e.target.value })} placeholder="alan_adi" className="h-9 font-mono text-[12px]" />
                          <Select value={f.type} onChange={(e) => setField(i, { type: e.target.value as FieldType })} className="h-9 text-[13px]">
                            {(Object.keys(TYPE_LABEL) as FieldType[]).map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}
                          </Select>
                          <Input value={f.description} onChange={(e) => setField(i, { description: e.target.value })} placeholder="Açıklama (modele gösterilir)" className="h-9 text-[13px]" />
                          <Button type="button" size="icon" variant="ghost" onClick={() => setAi({ fields: s.ai.fields.filter((_, j) => j !== i) })} aria-label="Alanı sil"><Trash2 /></Button>
                          <div className="flex flex-wrap items-center gap-3 sm:col-span-4">
                            {f.type === "integer" && (
                              <>
                                <label className="flex items-center gap-1.5 text-xs text-text-2">En az <Input value={f.min ?? ""} onChange={(e) => setField(i, { min: e.target.value === "" ? null : Number(e.target.value) })} className="h-8 w-16 text-[12px]" inputMode="numeric" /></label>
                                <label className="flex items-center gap-1.5 text-xs text-text-2">En çok <Input value={f.max ?? ""} onChange={(e) => setField(i, { max: e.target.value === "" ? null : Number(e.target.value) })} className="h-8 w-16 text-[12px]" inputMode="numeric" /></label>
                              </>
                            )}
                            {(f.type === "string" || f.type === "string_list") && (
                              <label className="flex items-center gap-1.5 text-xs text-text-2">{f.type === "string" ? "En fazla karakter" : "En fazla öğe"} <Input value={f.max_length ?? ""} onChange={(e) => setField(i, { max_length: e.target.value === "" ? null : Number(e.target.value) })} className="h-8 w-20 text-[12px]" inputMode="numeric" /></label>
                            )}
                            <label className="flex items-center gap-1.5 text-xs text-text-2">
                              <input type="checkbox" checked={f.required} onChange={(e) => setField(i, { required: e.target.checked })} className="accent-[var(--accent)]" /> Zorunlu
                            </label>
                          </div>
                        </div>
                      ))}
                      <Button type="button" size="sm" onClick={() => setAi({ fields: [...s.ai.fields, { name: "", type: "string", description: "", required: true }] })}><Plus />Alan ekle</Button>
                    </div>
                  </Section>

                  <Section title="Sınırlar">
                    <div className="grid gap-3 sm:grid-cols-3">
                      <Field label="Alan başına karakter" hint="Uzun haberde maliyeti sınırlar">
                        <Input value={s.ai.max_input_chars} onChange={(e) => setAi({ max_input_chars: Number(e.target.value) || 0 })} inputMode="numeric" />
                      </Field>
                      <Field label="En fazla çıkış token">
                        <Input value={s.ai.max_output_tokens} onChange={(e) => setAi({ max_output_tokens: Number(e.target.value) || 0 })} inputMode="numeric" />
                      </Field>
                      <Field label="Sıcaklık" hint="Boş = model varsayılanı">
                        <Input value={s.ai.temperature ?? ""} onChange={(e) => setAi({ temperature: e.target.value === "" ? null : Number(e.target.value.replace(",", ".")) })} inputMode="decimal" />
                      </Field>
                    </div>
                  </Section>
                </>
              ) : (
                <>
                  <Section title="Diller" hint="Her dil ayrı bir görev olarak çevrilir; biri başarısız olursa diğerleri etkilenmez.">
                    <div className="flex flex-wrap gap-1.5">
                      {Array.from(new Set([...COMMON_LANGS, ...s.tr.languages])).map((l) => {
                        const on = s.tr.languages.includes(l);
                        return (
                          <button type="button" key={l} onClick={() => setTr({ languages: on ? s.tr.languages.filter((x) => x !== l) : [...s.tr.languages, l] })}
                            className={cn("rounded-full border px-2.5 py-1 text-xs transition-all duration-150",
                              on ? "border-accent bg-accent-soft text-accent-text" : "border-border text-text-2 hover:border-border-strong")}>
                            <span className="font-mono">{l}</span> <span className="opacity-70">{LANG_LABEL[l] ?? ""}</span>
                          </button>
                        );
                      })}
                    </div>
                    <div className="flex gap-2">
                      <Input value={langInput} onChange={(e) => setLangInput(e.target.value.toLowerCase())} placeholder="Başka dil kodu (ör. sq)" className="h-9 max-w-48 font-mono text-[12px]" />
                      <Button type="button" size="sm" disabled={!langInput} onClick={() => { if (!s.tr.languages.includes(langInput)) setTr({ languages: [...s.tr.languages, langInput] }); setLangInput(""); }}><Plus />Ekle</Button>
                    </div>
                    <Field label="Kaynak dil">
                      <Input value={s.tr.source_lang} onChange={(e) => setTr({ source_lang: e.target.value.toLowerCase() })} className="h-9 max-w-24 font-mono text-[12px]" />
                    </Field>
                  </Section>

                  <Section title="Çevrilecek alanlar" hint="İş girdisindeki alan adları. Sonuç aynı adlarla döner.">
                    <div className="flex flex-wrap gap-1.5">
                      {Array.from(new Set([...COMMON_FIELDS, ...s.tr.fields])).map((f) => {
                        const on = s.tr.fields.includes(f);
                        return (
                          <button type="button" key={f} onClick={() => setTr({ fields: on ? s.tr.fields.filter((x) => x !== f) : [...s.tr.fields, f] })}
                            className={cn("rounded-full border px-2.5 py-1 font-mono text-xs transition-all duration-150",
                              on ? "border-accent bg-accent-soft text-accent-text" : "border-border text-text-2 hover:border-border-strong")}>{f}</button>
                        );
                      })}
                    </div>
                    <div className="flex gap-2">
                      <Input value={fieldInput} onChange={(e) => setFieldInput(e.target.value)} placeholder="Başka alan" className="h-9 max-w-48 font-mono text-[12px]" />
                      <Button type="button" size="sm" disabled={!fieldInput} onClick={() => { if (!s.tr.fields.includes(fieldInput)) setTr({ fields: [...s.tr.fields, fieldInput] }); setFieldInput(""); }}><Plus />Ekle</Button>
                    </div>
                  </Section>

                  <Section title="Motor ve yedek" hint="Motor hata verirse ya da kalite kontrolü (sayılar, boş çıktı, uzunluk) geçmezse yedek AI modeline geçilir. Yedek boşsa görev tekrar denenir.">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field label="Çeviri motoru">
                        <Select value={s.tr.engine_model_id ?? ""} onChange={(e) => setTr({ engine_model_id: e.target.value || null })}>
                          <option value="">Yok (yalnızca AI)</option>
                          {engines.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                        </Select>
                      </Field>
                      <Field label="Yedek AI modeli">
                        <Select value={s.tr.fallback_route_alias ?? ""} onChange={(e) => setTr({ fallback_route_alias: e.target.value || null })}>
                          <option value="">Yok</option>
                          {routes.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                        </Select>
                      </Field>
                      <Field label="Işın genişliği (beam)" hint="1 = en hızlı · 4 = daha kaliteli, ~2 kat yavaş">
                        <Select value={String(s.tr.beam_size)} onChange={(e) => setTr({ beam_size: Number(e.target.value) })}>
                          {[1, 2, 3, 4].map((b) => <option key={b} value={b}>{b}</option>)}
                        </Select>
                      </Field>
                      <label className="flex items-center justify-between gap-3 self-end rounded-xl border border-border px-3 py-2.5">
                        <span className="text-[13px]">Sayı kontrolü</span>
                        <Switch checked={s.tr.check_numbers} onCheckedChange={(v) => setTr({ check_numbers: v })} />
                      </label>
                    </div>
                    {s.tr.engine_model_id && s.tr.fallback_route_alias && (
                      <label className="anim-enter flex items-start justify-between gap-4 rounded-xl border border-border p-3">
                        <span>
                          <span className="block text-[13px] font-medium">Motor kısa süre kapalıysa önce bekle</span>
                          <span className="block text-xs leading-relaxed text-text-3">
                            Açık (önerilen): motor yeniden başlarken çeviriler birkaç dakika bekler, AI'ya yalnızca son denemede geçilir — ek maliyet olmaz.
                            Kapalı: motor yanıt vermezse hemen yedek AI ile çevrilir. Kalite kontrolünü geçmeyen çeviri her iki durumda da hemen yedeğe gider.
                          </span>
                        </span>
                        <Switch checked={s.tr.engine_retry_first !== false} onCheckedChange={(v) => setTr({ engine_retry_first: v })} />
                      </label>
                    )}
                  </Section>
                </>
              )}

              <Section title="Koşul" hint="Koşul koyarsan bu adım yalnızca önceki bir AI adımının sonucu uygunsa çalışır. Örnek: önem puanı 8 ve üzeriyse özet çıkar.">
                {s.cond ? (
                  <div className="flex flex-wrap items-end gap-2">
                    <Field label="Adım" className="min-w-36 flex-1">
                      <Select value={s.cond.step} onChange={(e) => {
                        const f = condSteps.find((o) => o.key === e.target.value)?.fields[0];
                        setS({ ...s, cond: { step: e.target.value, field: f?.name ?? "", op: ">=", value: f?.type === "boolean" ? true : 0 } });
                      }}>
                        {condSteps.map((o) => <option key={o.key} value={o.key}>{o.name}</option>)}
                      </Select>
                    </Field>
                    <Field label="Alan" className="min-w-36 flex-1">
                      <Select value={s.cond.field} onChange={(e) => {
                        const f = condFields.find((x) => x.name === e.target.value);
                        setS({ ...s, cond: { ...s.cond!, field: e.target.value, op: f?.type === "boolean" ? "==" : s.cond!.op, value: f?.type === "boolean" ? true : f?.type === "integer" ? 0 : "" } });
                      }}>
                        {condFields.map((f) => <option key={f.name} value={f.name}>{f.name}</option>)}
                      </Select>
                    </Field>
                    <Field label="İşleç" className="w-20">
                      <Select value={s.cond.op} onChange={(e) => setS({ ...s, cond: { ...s.cond!, op: e.target.value as ConditionOp } })}>
                        {(condField?.type === "boolean" || condField?.type === "string" ? ["==", "!="] : OPS).map((o) => <option key={o} value={o}>{o}</option>)}
                      </Select>
                    </Field>
                    <Field label="Değer" className="w-28">
                      {condField?.type === "boolean" ? (
                        <Select value={String(s.cond.value)} onChange={(e) => setS({ ...s, cond: { ...s.cond!, value: e.target.value === "true" } })}>
                          <option value="true">evet</option><option value="false">hayır</option>
                        </Select>
                      ) : (
                        <Input value={String(s.cond.value)} inputMode={condField?.type === "integer" ? "numeric" : "text"}
                          onChange={(e) => setS({ ...s, cond: { ...s.cond!, value: condField?.type === "integer" ? Number(e.target.value) : e.target.value } })} />
                      )}
                    </Field>
                    <Button type="button" variant="ghost" onClick={() => setS({ ...s, cond: null })}>Kaldır</Button>
                  </div>
                ) : condSteps.length > 0 ? (
                  <Button type="button" size="sm" onClick={() => {
                    const o = condSteps[0]!;
                    const f = o.fields.find((x) => x.type === "integer") ?? o.fields[0]!;
                    setS({ ...s, cond: { step: o.key, field: f.name, op: f.type === "boolean" ? "==" : ">=", value: f.type === "boolean" ? true : 8 } });
                  }}><Plus />Koşul ekle</Button>
                ) : <p className="text-xs text-text-3">Koşul için önce bir AI adımı olmalı.</p>}
              </Section>

              <label className="flex items-center justify-between gap-4 rounded-xl border border-border p-4">
                <span>
                  <span className="block text-[13px] font-medium">Adım açık</span>
                  <span className="block text-xs text-text-3">Kapalıyken yeni işlerde atlanır</span>
                </span>
                <Switch checked={s.enabled} onCheckedChange={(v) => setS({ ...s, enabled: v })} />
              </label>

              <DialogFooter>
                <DialogClose asChild><Button type="button">Vazgeç</Button></DialogClose>
                <SubmitButton>{step ? "Kaydet" : "Ekle"}</SubmitButton>
              </DialogFooter>
            </>
          )}
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
