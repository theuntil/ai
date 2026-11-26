"use client";
import { useState, useTransition } from "react";
import { ArrowDown, ArrowUp, FlaskConical, Pencil, Plug, Plus, Sparkles, X } from "lucide-react";
import { toast } from "sonner";
import { saveModel, saveProvider, saveRoute, testCompletion, testProvider } from "@/lib/server/actions/models";
import { ActionForm } from "@/components/ui/action-form";
import { Button, SubmitButton } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger } from "@/components/ui/dialog";
import { Field, Input, Select, Textarea } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { Badge, Mono } from "@/components/ui/bits";
import { cn, ms, num } from "@/lib/format";

export interface ProviderData {
  id: string; name: string; kind: "openai" | "anthropic" | "translator"; base_url: string; has_key: boolean;
  extra_headers: Record<string, string>; timeout_ms: number; is_enabled: boolean;
}
export interface ModelData {
  id: string; provider_id: string; provider_name: string; name: string; display_name: string | null;
  input_per_m: number; output_per_m: number; max_concurrency: number; queue_timeout_ms: number;
  request_overrides: Record<string, unknown>; is_enabled: boolean; provider_enabled: boolean; provider_kind?: string;
}
export interface RouteData {
  id: string; alias: string; description: string | null; is_enabled: boolean; is_default: boolean; targets: string[];
}

function SwitchRow({ title, desc, checked, onChange }: { title: string; desc?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center justify-between gap-4 rounded-xl border border-border p-4">
      <span>
        <span className="block text-[13px] font-medium">{title}</span>
        {desc && <span className="block text-xs text-text-3">{desc}</span>}
      </span>
      <Switch checked={checked} onCheckedChange={onChange} />
    </label>
  );
}

/* ============================================================
   SAĞLAYICI
   ============================================================ */

type Kind = "openai" | "anthropic" | "translator";
const PRESETS: Array<{ label: string; kind: Kind; url: string; name: string; local?: boolean }> = [
  { label: "OpenAI", kind: "openai", url: "https://api.openai.com/v1", name: "OpenAI" },
  { label: "Anthropic", kind: "anthropic", url: "https://api.anthropic.com", name: "Anthropic" },
  { label: "Gemini", kind: "openai", url: "https://generativelanguage.googleapis.com/v1beta/openai", name: "Google Gemini" },
  { label: "OpenRouter", kind: "openai", url: "https://openrouter.ai/api/v1", name: "OpenRouter" },
  { label: "DeepSeek", kind: "openai", url: "https://api.deepseek.com/v1", name: "DeepSeek" },
  { label: "Çeviri motoru (yerel)", kind: "translator", url: "http://translator:8000", name: "Çeviri motoru", local: true },
  { label: "Ollama (yerel)", kind: "openai", url: "http://ollama:11434/v1", name: "Yerel Ollama", local: true },
];

export function ProviderDialog({ provider, canEdit }: { provider?: ProviderData; canEdit: boolean }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<Kind>(provider?.kind ?? "openai");
  const [url, setUrl] = useState(provider?.base_url ?? "");
  const [name, setName] = useState(provider?.name ?? "");
  const [enabled, setEnabled] = useState(provider?.is_enabled ?? true);
  const [clearKey, setClearKey] = useState(false);

  const reset = () => {
    setKind(provider?.kind ?? "openai"); setUrl(provider?.base_url ?? ""); setName(provider?.name ?? "");
    setEnabled(provider?.is_enabled ?? true); setClearKey(false);
  };

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (o) reset(); }}>
      <DialogTrigger asChild>
        {provider ? <Button size="icon" variant="ghost" disabled={!canEdit} aria-label="Düzenle"><Pencil /></Button>
          : <Button variant="primary" disabled={!canEdit}><Plus />Sağlayıcı ekle</Button>}
      </DialogTrigger>
      <DialogContent wide title={provider ? "Sağlayıcıyı düzenle" : "Sağlayıcı ekle"}
        description="Modellerin çalıştığı yer: bir bulut hizmeti ya da kendi sunucundaki model motoru.">
        <ActionForm action={saveProvider} onSuccess={() => setOpen(false)} className="space-y-5">
          {({ errors }) => (
            <>
              <input type="hidden" name="id" value={provider?.id ?? ""} />
              <input type="hidden" name="kind" value={kind} />
              <input type="hidden" name="is_enabled" value={enabled ? "1" : "0"} />
              <input type="hidden" name="clear_key" value={clearKey ? "1" : "0"} />

              {!provider && (
                <div>
                  <p className="mb-2 text-[13px] font-medium">Hazır ayar</p>
                  <div className="flex flex-wrap gap-2">
                    {PRESETS.map((p) => (
                      <button key={p.label} type="button"
                        onClick={() => { setKind(p.kind); setUrl(p.url); if (!name) setName(p.name); }}
                        className={cn("rounded-full border px-3 py-1 text-xs transition-all duration-150",
                          url === p.url ? "border-accent bg-accent-soft text-accent-text" : "border-border text-text-2 hover:border-border-strong",
                          p.local && "border-dashed")}>
                        {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Ad" error={errors.name}>
                  <Input name="name" value={name} onChange={(e) => setName(e.target.value)} placeholder="OpenAI" aria-invalid={!!errors.name} />
                </Field>
                <Field label="Tür" hint={kind === "openai" ? "OpenAI, Gemini, DeepSeek, OpenRouter…" : kind === "anthropic" ? "Claude modelleri" : "MADLAD çeviri servisi (AI değil)"}>
                  <Select value={kind} onChange={(e) => setKind(e.target.value as Kind)}>
                    <option value="openai">OpenAI uyumlu</option>
                    <option value="anthropic">Anthropic</option>
                    <option value="translator">Çeviri motoru</option>
                  </Select>
                </Field>
              </div>

              <Field label="Adres" error={errors.base_url}
                hint={kind === "openai" ? "Sonu /v1 ile biter; geçit sonuna /chat/completions ekler" : kind === "anthropic" ? "Ör. https://api.anthropic.com" : "Aynı Compose içinde: http://translator:8000"}>
                <Input name="base_url" value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://api.openai.com/v1" className="font-mono text-[13px]" aria-invalid={!!errors.base_url} />
              </Field>

              <Field label="API anahtarı" error={errors.api_key}
                hint={provider?.has_key ? "Kayıtlı bir anahtar var. Boş bırakırsan değişmez." : kind === "translator" ? "Motorda ENGINE_TOKEN tanımladıysan buraya yaz; yoksa boş bırak." : "Yerel servisler için genellikle gerekmez."}>
                <Input name="api_key" type="password" autoComplete="off" placeholder={provider?.has_key ? "••••••••••••" : "sk-…"} disabled={clearKey} />
              </Field>
              {provider?.has_key && (
                <label className="-mt-2 flex items-center gap-2 text-xs text-text-2">
                  <input type="checkbox" checked={clearKey} onChange={(e) => setClearKey(e.target.checked)} className="accent-[var(--accent)]" />
                  Kayıtlı anahtarı sil
                </label>
              )}

              <div className="grid gap-4 sm:grid-cols-[160px_1fr]">
                <Field label="Zaman aşımı (sn)" hint="Yerel modelde uzun tut" error={errors.timeout_sec}>
                  <Input key={kind} name="timeout_sec" inputMode="numeric" defaultValue={provider ? Math.round(provider.timeout_ms / 1000) : kind === "translator" ? 900 : 120} />
                </Field>
                <Field label="Ek başlıklar (JSON)" hint='Ör. {"HTTP-Referer": "https://site.com"}' error={errors.extra_headers}>
                  <Input name="extra_headers" defaultValue={provider && Object.keys(provider.extra_headers).length ? JSON.stringify(provider.extra_headers) : ""} placeholder="{}" className="font-mono text-[13px]" />
                </Field>
              </div>

              <SwitchRow title="Sağlayıcı açık" desc="Kapalıyken bu sağlayıcının modelleri atlanır, zincirde sonrakine geçilir" checked={enabled} onChange={setEnabled} />

              <DialogFooter>
                <DialogClose asChild><Button type="button">Vazgeç</Button></DialogClose>
                <SubmitButton>{provider ? "Kaydet" : "Ekle"}</SubmitButton>
              </DialogFooter>
            </>
          )}
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

export function TestProviderButton({ id, canEdit }: { id: string; canEdit: boolean }) {
  const [pending, start] = useTransition();
  const [ids, setIds] = useState<string[] | null>(null);
  return (
    <>
      <Button size="sm" variant="secondary" loading={pending} disabled={!canEdit}
        onClick={() => start(async () => {
          const fd = new FormData(); fd.set("id", id);
          const r = await testProvider(null, fd);
          if (r?.ok) { toast.success(r.message); setIds((r.data as { ids: string[] }).ids); }
          else toast.error(r?.error ?? "Bağlantı başarısız");
        })}>
        <Plug />Bağlantıyı dene
      </Button>
      <Dialog open={ids != null} onOpenChange={(o) => !o && setIds(null)}>
        <DialogContent title="Sağlayıcıdaki modeller" description="Model eklerken “Model adı” alanına bunlardan birini yaz.">
          {ids && ids.length === 0 && <p className="text-[13px] text-text-3">Sağlayıcı model listesi döndürmedi, ama bağlantı çalışıyor.</p>}
          <div className="flex max-h-80 flex-wrap gap-1.5 overflow-y-auto">
            {ids?.map((m) => (
              <button key={m} type="button" onClick={() => { void navigator.clipboard?.writeText(m); toast.success(`Kopyalandı: ${m}`); }}
                className="rounded-md bg-surface-3 px-2 py-1 font-mono text-xs transition-colors hover:bg-accent-soft hover:text-accent-text">{m}</button>
            ))}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

/* ============================================================
   MODEL
   ============================================================ */

const OVERRIDE_PRESETS: Array<{ label: string; value: Record<string, unknown> }> = [
  { label: "Yerel (llama.cpp / Ollama)", value: { rename: { max_completion_tokens: "max_tokens" }, drop: ["reasoning_effort", "service_tier", "store"] } },
  { label: "Düşünme kapalı (OpenAI)", value: { set: { reasoning_effort: "none" } } },
  { label: "Anthropic", value: { drop: ["reasoning_effort", "service_tier", "store"] } },
  { label: "Temizle", value: {} },
];

export function ModelDialog({ model, providers, canEdit }: { model?: ModelData; providers: ProviderData[]; canEdit: boolean }) {
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState(model?.is_enabled ?? true);
  const [overrides, setOverrides] = useState(model && Object.keys(model.request_overrides).length ? JSON.stringify(model.request_overrides, null, 2) : "");

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (o) { setEnabled(model?.is_enabled ?? true); setOverrides(model && Object.keys(model.request_overrides).length ? JSON.stringify(model.request_overrides, null, 2) : ""); } }}>
      <DialogTrigger asChild>
        {model ? <Button size="icon" variant="ghost" disabled={!canEdit} aria-label="Düzenle"><Pencil /></Button>
          : <Button variant="primary" disabled={!canEdit || providers.length === 0}><Plus />Model ekle</Button>}
      </DialogTrigger>
      <DialogContent wide title={model ? "Modeli düzenle" : "Model ekle"} description="Bir sağlayıcıdaki tek bir model. Fiyatlar maliyet hesabı için kullanılır.">
        <ActionForm action={saveModel} onSuccess={() => setOpen(false)} className="space-y-5">
          {({ errors }) => (
            <>
              <input type="hidden" name="id" value={model?.id ?? ""} />
              <input type="hidden" name="is_enabled" value={enabled ? "1" : "0"} />
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Sağlayıcı" error={errors.provider_id}>
                  <Select name="provider_id" defaultValue={model?.provider_id ?? providers[0]?.id}>
                    {providers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </Select>
                </Field>
                <Field label="Model adı" hint="Sağlayıcının kullandığı tam ad" error={errors.name}>
                  <Input name="name" defaultValue={model?.name} placeholder="gpt-4.1-mini" className="font-mono text-[13px]" aria-invalid={!!errors.name} />
                </Field>
              </div>
              <Field label="Görünen ad" hint="İsteğe bağlı, panelde gösterilir" error={errors.display_name}>
                <Input name="display_name" defaultValue={model?.display_name ?? ""} placeholder="Gemma 4 (yerel)" />
              </Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Giriş fiyatı ($ / 1M token)" hint="Yerel model için 0" error={errors.input_per_m}>
                  <Input name="input_per_m" inputMode="decimal" defaultValue={model?.input_per_m ?? 0} />
                </Field>
                <Field label="Çıkış fiyatı ($ / 1M token)" error={errors.output_per_m}>
                  <Input name="output_per_m" inputMode="decimal" defaultValue={model?.output_per_m ?? 0} />
                </Field>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Aynı anda en fazla istek" hint="0 = sınırsız. Yerel modelde 1–2 önerilir." error={errors.max_concurrency}>
                  <Input name="max_concurrency" inputMode="numeric" defaultValue={model?.max_concurrency ?? 0} />
                </Field>
                <Field label="Kuyrukta bekleme (sn)" hint="Dolunca zincirdeki sonraki modele geçilir" error={errors.queue_timeout_sec}>
                  <Input name="queue_timeout_sec" inputMode="decimal" defaultValue={model ? model.queue_timeout_ms / 1000 : 30} />
                </Field>
              </div>
              <Field label="İstek düzeltmeleri (JSON)" error={errors.request_overrides}
                hint={<>Model bazı parametreleri tanımıyorsa: <Mono>drop</Mono> siler, <Mono>rename</Mono> adını değiştirir, <Mono>set</Mono> ekler.</>}>
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {OVERRIDE_PRESETS.map((p) => (
                    <button key={p.label} type="button" onClick={() => setOverrides(Object.keys(p.value).length ? JSON.stringify(p.value, null, 2) : "")}
                      className="inline-flex items-center gap-1 rounded-full border border-border px-2.5 py-0.5 text-xs text-text-2 transition-colors hover:border-border-strong hover:text-text">
                      <Sparkles className="size-3" />{p.label}
                    </button>
                  ))}
                </div>
                <Textarea name="request_overrides" value={overrides} onChange={(e) => setOverrides(e.target.value)} rows={5} placeholder="{}" className="font-mono text-[12px]" />
              </Field>
              <SwitchRow title="Model açık" desc="Kapalıyken zincirde atlanır" checked={enabled} onChange={setEnabled} />
              <DialogFooter>
                <DialogClose asChild><Button type="button">Vazgeç</Button></DialogClose>
                <SubmitButton>{model ? "Kaydet" : "Ekle"}</SubmitButton>
              </DialogFooter>
            </>
          )}
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/* ============================================================
   TAKMA AD (ROTA) + YEDEK ZİNCİRİ
   ============================================================ */

export function RouteDialog({ route, models, canEdit }: { route?: RouteData; models: ModelData[]; canEdit: boolean }) {
  const [open, setOpen] = useState(false);
  const [targets, setTargets] = useState<string[]>(route?.targets ?? []);
  const [isDefault, setDefault] = useState(route?.is_default ?? false);
  const [enabled, setEnabled] = useState(route?.is_enabled ?? true);
  const [pick, setPick] = useState("");
  const byId = new Map(models.map((m) => [m.id, m]));
  const available = models.filter((m) => !targets.includes(m.id));

  const move = (i: number, d: -1 | 1) => setTargets((t) => {
    const n = [...t]; const j = i + d;
    if (j < 0 || j >= n.length) return t;
    [n[i], n[j]] = [n[j]!, n[i]!];
    return n;
  });

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (o) { setTargets(route?.targets ?? []); setDefault(route?.is_default ?? false); setEnabled(route?.is_enabled ?? true); setPick(""); } }}>
      <DialogTrigger asChild>
        {route ? <Button size="icon" variant="ghost" disabled={!canEdit} aria-label="Düzenle"><Pencil /></Button>
          : <Button variant="primary" disabled={!canEdit || models.length === 0}><Plus />Takma ad oluştur</Button>}
      </DialogTrigger>
      <DialogContent wide title={route ? "Takma adı düzenle" : "Takma ad oluştur"}
        description="Projeler bu adı çağırır. Arkada hangi modelin çalışacağını ve sırayla hangi yedeklere geçileceğini buradan belirlersin.">
        <ActionForm action={saveRoute} onSuccess={() => setOpen(false)} className="space-y-5">
          {({ errors }) => (
            <>
              <input type="hidden" name="id" value={route?.id ?? ""} />
              <input type="hidden" name="is_default" value={isDefault ? "1" : "0"} />
              <input type="hidden" name="is_enabled" value={enabled ? "1" : "0"} />
              {targets.map((t) => <input key={t} type="hidden" name="targets[]" value={t} />)}

              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Takma ad" hint="İsteklerdeki “model” alanına yazılan ad" error={errors.alias}>
                  <Input name="alias" defaultValue={route?.alias} placeholder="haber-analiz" className="font-mono text-[13px]" aria-invalid={!!errors.alias} />
                </Field>
                <Field label="Açıklama" error={errors.description}>
                  <Input name="description" defaultValue={route?.description ?? ""} placeholder="Özet, önem puanı, güvenlik" />
                </Field>
              </div>

              <div>
                <p className="text-[13px] font-medium">Model zinciri</p>
                <p className="mb-3 text-xs text-text-3">İlk model denenir; hata verir, kapalıysa ya da kuyruğu doluysa sıradakine geçilir.</p>
                <ol className="space-y-2">
                  {targets.map((id, i) => {
                    const m = byId.get(id);
                    return (
                      <li key={id} className="anim-enter flex items-center gap-3 rounded-xl border border-border bg-surface-2 px-3 py-2.5">
                        <span className={cn("flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold", i === 0 ? "bg-accent text-white" : "bg-surface-3 text-text-2")}>{i + 1}</span>
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[13px] font-medium">{m?.display_name || m?.name || "Silinmiş model"}</p>
                          <p className="truncate text-xs text-text-3">{m?.provider_name}{m && m.display_name ? ` · ${m.name}` : ""}{i === 0 ? " · ana model" : " · yedek"}</p>
                        </div>
                        {m && (!m.is_enabled || !m.provider_enabled) && <Badge tone="warn">kapalı</Badge>}
                        <div className="flex items-center">
                          <Button type="button" size="icon" variant="ghost" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Yukarı"><ArrowUp /></Button>
                          <Button type="button" size="icon" variant="ghost" onClick={() => move(i, 1)} disabled={i === targets.length - 1} aria-label="Aşağı"><ArrowDown /></Button>
                          <Button type="button" size="icon" variant="ghost" onClick={() => setTargets((t) => t.filter((x) => x !== id))} aria-label="Çıkar"><X /></Button>
                        </div>
                      </li>
                    );
                  })}
                </ol>
                {errors.targets && <p className="mt-2 text-xs text-bad">{errors.targets}</p>}
                {available.length > 0 && (
                  <div className="mt-3 flex gap-2">
                    <Select value={pick} onChange={(e) => setPick(e.target.value)} className="flex-1">
                      <option value="">{targets.length ? "Yedek model ekle…" : "Ana modeli seç…"}</option>
                      {available.map((m) => <option key={m.id} value={m.id}>{(m.display_name || m.name) + " — " + m.provider_name}</option>)}
                    </Select>
                    <Button type="button" disabled={!pick} onClick={() => { setTargets((t) => [...t, pick]); setPick(""); }}><Plus />Ekle</Button>
                  </div>
                )}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <SwitchRow title="Genel varsayılan" desc="Model belirtilmeyen istekler" checked={isDefault} onChange={setDefault} />
                <SwitchRow title="Açık" desc="Kapalıyken istekler reddedilir" checked={enabled} onChange={setEnabled} />
              </div>

              <DialogFooter>
                <DialogClose asChild><Button type="button">Vazgeç</Button></DialogClose>
                <SubmitButton>{route ? "Kaydet" : "Oluştur"}</SubmitButton>
              </DialogFooter>
            </>
          )}
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/* ============================================================
   DENE
   ============================================================ */

interface TestResult { content: string; ms: number; tokens_in: number; tokens_out: number; model: string; provider: string; fallback: boolean }

export function TestDialog({ modelId, alias, label, canEdit }: { modelId?: string; alias?: string; label: string; canEdit: boolean }) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<TestResult | null>(null);
  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setResult(null); }}>
      <DialogTrigger asChild><Button size="icon" variant="ghost" disabled={!canEdit} aria-label="Dene" title="Dene"><FlaskConical /></Button></DialogTrigger>
      <DialogContent wide title={`Dene: ${label}`} description={alias ? "İstek geçitten, yedek zinciriyle birlikte gerçek bir istek olarak geçer." : "Bu model doğrudan çağrılır (yedek zinciri kullanılmaz)."}>
        <ActionForm action={testCompletion} silent onSuccess={(s) => setResult(s.data as TestResult)} className="space-y-4">
          <input type="hidden" name="model_id" value={modelId ?? ""} />
          <input type="hidden" name="alias" value={alias ?? ""} />
          <Field label="Sistem mesajı (isteğe bağlı)">
            <Input name="system" placeholder="Kısa ve Türkçe cevap ver." />
          </Field>
          <Field label="Mesaj">
            <Textarea name="prompt" rows={3} defaultValue="Merhaba! Kendini bir cümleyle tanıt." />
          </Field>
          <div className="flex justify-end"><SubmitButton><FlaskConical />Gönder</SubmitButton></div>
        </ActionForm>
        {result && (
          <div className="anim-enter mt-5 space-y-3 border-t border-border pt-5">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge tone="good" dot>{ms(result.ms)}</Badge>
              <Badge>{num(result.tokens_in)} → {num(result.tokens_out)} token</Badge>
              <Badge tone="accent">{result.provider} · {result.model}</Badge>
              {result.fallback && <Badge tone="warn">yedek model kullanıldı</Badge>}
            </div>
            <div className="max-h-72 overflow-y-auto whitespace-pre-wrap rounded-xl bg-surface-2 p-4 text-[13.5px] leading-relaxed">{result.content || <span className="text-text-3">(boş yanıt)</span>}</div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
