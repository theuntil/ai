import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Filter, Languages, Sparkles, Trash2 } from "lucide-react";
import { LANG_LABEL, type AiJsonConfig, type OutputField, type StepCondition, type TranslateConfig } from "@aip/core/pipeline";
import { atLeast, requireUser } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { env } from "@/lib/server/env";
import { pipelineOptions } from "@/lib/server/pipeline-data";
import { engineStatuses } from "@/lib/server/engines";
import { deletePipeline, togglePipeline, toggleStep } from "@/lib/server/actions/pipelines";
import { Badge, Card, CardHeader, Mono, PageHeader } from "@/components/ui/bits";
import { ConfirmButton, CopyButton, ToggleSwitch } from "@/components/ui/controls";
import { PipelineSettingsDialog, StepMenu, ThresholdEditor, WebhookSecretButton } from "../pipeline-ui";
import { StepDialog, type OtherStep, type StepData } from "../step-dialog";
import { ENGINE_STATUS, cn, ms, num, pct } from "@/lib/format";

export const metadata = { title: "İşlem hattı" };

const TYPE_LABEL: Record<string, string> = { integer: "sayı", boolean: "evet/hayır", string: "metin", string_list: "liste" };
const OP_LABEL: Record<string, string> = { ">=": "≥", "<=": "≤", ">": ">", "<": "<", "==": "=", "!=": "≠" };

export default async function PipelinePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const canEdit = atLeast(user.role, "admin");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const sql = db();

  const [[p], steps, opts, stats, engineNames, engines] = await Promise.all([
    sql`select pl.*, pr.name as project_name, pr.id as project_id, (pl.callback_secret_enc is not null) as has_secret
        from pipelines pl join projects pr on pr.id = pl.project_id where pl.id = ${id}`,
    sql`select id, key, name, kind, is_enabled, config, condition from pipeline_steps where pipeline_id = ${id} order by position, created_at`,
    pipelineOptions(),
    sql`select t.step_key,
          count(*) filter (where t.status = 'done')::int as done,
          count(*) filter (where t.status = 'failed')::int as failed,
          count(*) filter (where t.status = 'skipped')::int as skipped,
          count(*) filter (where t.status in ('queued','running','waiting'))::int as open,
          avg(t.ms) filter (where t.status = 'done')::float8 as avg_ms,
          count(*) filter (where t.engine like '%(yedek)')::int as fallback
        from job_tasks t join jobs j on j.id = t.job_id
        where j.pipeline_id = ${id} and t.created_at > now() - interval '24 hours'
        group by t.step_key`,
    sql`select m.id, m.provider_id, coalesce(m.display_name, m.name) as label from models m`,
    engineStatuses().catch(() => []),
  ]);
  if (!p) notFound();

  const statBy = new Map(stats.map((s) => [s.step_key as string, s]));
  const engineLabel = new Map(engineNames.map((m) => [m.id as string, m.label as string]));
  const engineProvider = new Map(engineNames.map((m) => [m.id as string, m.provider_id as string]));
  const stepList = steps.map((s) => ({
    id: s.id as string, key: s.key as string, name: s.name as string, kind: s.kind as "ai_json" | "translate",
    is_enabled: s.is_enabled as boolean, config: s.config as AiJsonConfig | TranslateConfig, condition: s.condition as StepCondition | null,
  })) satisfies StepData[];
  const others: OtherStep[] = stepList.map((s) => ({
    key: s.key, name: s.name, kind: s.kind, fields: s.kind === "ai_json" ? (s.config as AiJsonConfig).fields : [],
  }));
  const nameOf = new Map(stepList.map((s) => [s.key, s.name]));

  const base = (env.gatewayPublicUrl || "https://ai.alanadin.com") + "/v1";
  const example = `curl -X POST ${base}/jobs \\
  -H "Authorization: Bearer sk-aip-…" \\
  -H "Content-Type: application/json" \\
  -d '{
    "pipeline": "${p.slug}",
    "external_id": "haber-12345",
    "input": {
      "title": "Haber başlığı",
      "summary": "Spot metni",
      "body": "Haberin tam metni…"
    }
  }'`;

  return (
    <>
      <Link href="/hatlar" className="mb-4 inline-flex items-center gap-1.5 text-[13px] text-text-3 transition-colors hover:text-text">
        <ArrowLeft className="size-3.5" />İşlem hatları
      </Link>
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-3">{p.name as string}{!p.is_enabled && <Badge tone="bad">Kapalı</Badge>}</span>}
        description={<>{p.project_name as string} · <span className="font-mono text-xs">{p.slug as string}</span>{p.description ? ` · ${p.description}` : ""}</>}
        action={<>
          <div className="flex h-10 items-center rounded-xl border border-border bg-surface px-3 shadow-[var(--shadow-sm)]">
            <ToggleSwitch action={togglePipeline} fields={{ id }} checked={p.is_enabled as boolean} disabled={!canEdit} onLabel="Açık" offLabel="Kapalı" label="Hat açık/kapalı" />
          </div>
          <PipelineSettingsDialog canEdit={canEdit} p={{
            id, name: p.name as string, slug: p.slug as string, description: p.description as string | null,
            default_priority: p.default_priority as number, callback_url: p.callback_url as string | null, is_enabled: p.is_enabled as boolean,
          }} />
          <Link href={`/isler?hat=${id}`} className="inline-flex h-10 items-center rounded-xl border border-border bg-surface px-4 text-[13px] font-medium shadow-[var(--shadow-sm)] transition-colors hover:bg-surface-2">İşleri gör</Link>
        </>}
      />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_380px]">
        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold">Adımlar <span className="font-normal text-text-3">· yukarıdan aşağı çalışır, koşullu adımlar bağlı olduğu adımı bekler</span></h2>
            <div className="flex gap-2">
              <StepDialog pipelineId={id} kind="ai_json" routes={opts.routes} engines={opts.engines} others={others} canEdit={canEdit} />
              <StepDialog pipelineId={id} kind="translate" routes={opts.routes} engines={opts.engines} others={others} canEdit={canEdit} />
            </div>
          </div>

          {stepList.length === 0 && <Card className="p-8 text-center text-[13px] text-text-3">Bu hatta adım yok. Yukarıdan bir AI ya da çeviri adımı ekle.</Card>}

          {stepList.map((s, i) => {
            const st = statBy.get(s.key);
            const total = st ? (st.done as number) + (st.failed as number) : 0;
            const ai = s.kind === "ai_json" ? (s.config as AiJsonConfig) : null;
            const tr = s.kind === "translate" ? (s.config as TranslateConfig) : null;
            return (
              <Card key={s.id} className={cn("anim-enter p-0 transition-opacity duration-200", !s.is_enabled && "opacity-70")}>
                <div className="flex flex-wrap items-start gap-3 p-4 sm:p-5">
                  <div className={cn("mt-0.5 grid size-9 shrink-0 place-items-center rounded-xl", s.is_enabled ? "bg-accent-soft text-accent-text" : "bg-surface-2 text-text-3")}>
                    {tr ? <Languages className="size-4" /> : <Sparkles className="size-4" />}
                  </div>
                  <div className="min-w-0 flex-[1_1_220px]">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-[15px] font-semibold tracking-tight">{s.name}</h3>
                      <Mono className="text-[11px]">{s.key}</Mono>
                      <Badge tone={tr ? "neutral" : "accent"}>{tr ? "Çeviri motoru" : "AI"}</Badge>
                      {!s.is_enabled && <Badge tone="warn">Kapalı · atlanır</Badge>}
                      {tr?.engine_model_id && (() => {
                        const e = engines.find((x) => x.id === engineProvider.get(tr.engine_model_id!));
                        if (!e) return null;
                        const es = ENGINE_STATUS[e.status] ?? { label: e.status, tone: "neutral" as const };
                        return <Badge tone={es.tone} dot>Motor: {es.label}</Badge>;
                      })()}
                    </div>
                    <p className="mt-1 text-xs text-text-3">
                      {ai && <>Model: <span className="font-mono text-text-2">{ai.route_alias}</span> · {ai.fields.map((f: OutputField) => `${f.name} (${TYPE_LABEL[f.type]})`).join(", ")}</>}
                      {tr && <>{tr.engine_model_id ? <>Motor: <span className="text-text-2">{engineLabel.get(tr.engine_model_id) ?? "?"}</span></> : "Motor yok"}
                        {tr.fallback_route_alias ? <> · yedek <span className="font-mono text-text-2">{tr.fallback_route_alias}</span>{tr.engine_retry_first === false ? " (motor hatasında hemen)" : " (motor kısa kesintide beklenir)"}</> : " · yedek yok"} · alanlar {tr.fields.join(", ")}</>}
                    </p>
                    {tr && (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {tr.languages.map((l) => <span key={l} className="rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] text-text-2"><span className="font-mono">{l}</span> {LANG_LABEL[l] ?? ""}</span>)}
                      </div>
                    )}
                  </div>
                  <div className="ml-auto flex shrink-0 items-center gap-0.5">
                    <ToggleSwitch action={toggleStep} fields={{ id: s.id }} checked={s.is_enabled} disabled={!canEdit} label={`${s.name} açık/kapalı`} />
                    <StepDialog pipelineId={id} step={s} routes={opts.routes} engines={opts.engines} others={others} canEdit={canEdit} />
                    <StepMenu id={s.id} name={s.name} first={i === 0} last={i === stepList.length - 1} canEdit={canEdit} />
                  </div>
                </div>

                {s.condition && (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border bg-surface-2/50 px-4 py-3 sm:px-5">
                    <Filter className="size-3.5 text-accent" />
                    {typeof s.condition.value === "number" ? (
                      <ThresholdEditor stepId={s.id} value={s.condition.value} canEdit={canEdit}
                        label={`Yalnızca “${nameOf.get(s.condition.step) ?? s.condition.step}” › ${s.condition.field} ${OP_LABEL[s.condition.op] ?? s.condition.op}`} />
                    ) : (
                      <span className="text-[13px] text-text-2">
                        Yalnızca “{nameOf.get(s.condition.step) ?? s.condition.step}” › {s.condition.field} {OP_LABEL[s.condition.op] ?? s.condition.op}{" "}
                        <b>{s.condition.value === true ? "evet" : s.condition.value === false ? "hayır" : String(s.condition.value)}</b>
                      </span>
                    )}
                  </div>
                )}

                <div className="flex flex-wrap gap-x-5 gap-y-1 border-t border-border px-4 py-2.5 text-xs text-text-3 sm:px-5">
                  <span>24 saat: <b className="tabular font-medium text-text">{num(st?.done as number ?? 0)}</b> tamam</span>
                  {(st?.failed as number) > 0 && <span className="text-bad">{num(st!.failed as number)} hata</span>}
                  {(st?.skipped as number) > 0 && <span>{num(st!.skipped as number)} atlandı</span>}
                  {(st?.open as number) > 0 && <span className="text-accent-text">{num(st!.open as number)} sırada</span>}
                  {st?.avg_ms != null && <span>ort. {ms(st.avg_ms as number)}</span>}
                  {tr && (st?.fallback as number) > 0 && <span className="text-warn">yedeğe geçiş {pct(total ? (st!.fallback as number) / total : 0)}</span>}
                </div>
              </Card>
            );
          })}
        </div>

        <div className="min-w-0 space-y-4">
          <Card>
            <CardHeader title="Bağlantı" description="Proje bir API anahtarıyla işi bırakır, sonucu webhook ya da sorgu ile alır." />
            <div className="space-y-3 px-5 pb-5">
              <pre className="max-h-72 overflow-auto rounded-xl bg-[#0f1115] p-3 text-[11.5px] leading-relaxed text-[#d7dae0]">{example}</pre>
              <CopyButton value={example} label="Örneği kopyala" className="w-full" />
              <div className="space-y-1.5 text-xs leading-relaxed text-text-3">
                <p>Aynı <Mono>external_id</Mono> tekrar gönderilirse yeni iş açılmaz; mevcut iş döner. Yeniden işlemek için <Mono>{"\"force\": true"}</Mono> ekle.</p>
                <p>Sonuç sorgulama: <Mono>GET /v1/jobs?since=…</Mono> (biten işler, sırayla) veya <Mono>GET /v1/jobs/{"{id}"}</Mono>.</p>
              </div>
            </div>
          </Card>

          <Card>
            <CardHeader title="Webhook" description="İş bittiğinde sonuç imzalı olarak POST edilir. Ulaşamazsa ~2 gün boyunca tekrar denenir; sonra İşler sayfasından yeniden gönderilebilir." />
            <div className="space-y-3 px-5 pb-5 text-[13px]">
              <div className="rounded-xl border border-border px-3 py-2.5">
                <p className="text-xs text-text-3">Adres</p>
                <p className="mt-0.5 break-all">{(p.callback_url as string) || <span className="text-text-3">Tanımlı değil — proje sorgulayarak alır</span>}</p>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs text-text-3">İmza: {p.has_secret ? <Badge tone="good">anahtar var</Badge> : <Badge>yok</Badge>}</span>
                <WebhookSecretButton id={id} has={p.has_secret as boolean} canEdit={canEdit} />
              </div>
              <p className="text-xs leading-relaxed text-text-3">Başlık: <Mono>x-aip-signature: t=…,v1=…</Mono> — <Mono>HMAC-SHA256(anahtar, t + &quot;.&quot; + gövde)</Mono></p>
            </div>
          </Card>

          {canEdit && <Card className="border-bad/25 p-5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <p className="text-[13px] font-semibold text-bad">Hattı sil</p>
                <p className="text-xs text-text-3">Adımlar ve bu hattın tüm işleri silinir.</p>
              </div>
              <ConfirmButton action={deletePipeline} fields={{ id }} variant="danger-soft" redirectTo="/hatlar"
                title={`“${p.name}” silinsin mi?`} description="Bu hattın adımları ve iş geçmişi kalıcı olarak silinir. Projeler bu hatta iş bırakamaz.">
                <Trash2 />Sil
              </ConfirmButton>
            </div>
          </Card>}
        </div>
      </div>
    </>
  );
}
