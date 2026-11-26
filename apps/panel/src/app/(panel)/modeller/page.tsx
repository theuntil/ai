import Link from "next/link";
import { Boxes, Route as RouteIcon, Server, Trash2 } from "lucide-react";
import { atLeast, requireUser } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { deleteModel, deleteProvider, deleteRoute, toggleModel, toggleProvider, toggleRoute } from "@/lib/server/actions/models";
import { Badge, Card, Empty, Mono, PageHeader } from "@/components/ui/bits";
import { ConfirmButton, ToggleSwitch } from "@/components/ui/controls";
import { ModelDialog, ProviderDialog, RouteDialog, TestDialog, TestProviderButton, type ModelData, type ProviderData, type RouteData } from "./forms";
import { ENGINE_STATUS, cn, KIND_LABEL, num } from "@/lib/format";
import { engineStatuses } from "@/lib/server/engines";

export const metadata = { title: "Modeller" };

const TABS = [
  { v: "rotalar", label: "Takma adlar", icon: <RouteIcon /> },
  { v: "modeller", label: "Modeller", icon: <Boxes /> },
  { v: "saglayicilar", label: "Sağlayıcılar", icon: <Server /> },
] as const;

export default async function ModelsPage({ searchParams }: { searchParams: Promise<{ sekme?: string }> }) {
  const user = await requireUser();
  const canEdit = atLeast(user.role, "admin");
  const tab = (await searchParams).sekme ?? "rotalar";
  const sql = db();

  const [providersRaw, modelsRaw, routesRaw, targetsRaw, usage, engines] = await Promise.all([
    sql`select id, name, kind, base_url, api_key_enc is not null as has_key, extra_headers, timeout_ms, is_enabled,
          (select count(*) from models m where m.provider_id = p.id)::int as model_count
        from providers p order by created_at`,
    sql`select m.id, m.provider_id, p.name as provider_name, m.name, m.display_name, m.input_per_m, m.output_per_m,
          m.max_concurrency, m.queue_timeout_ms, m.request_overrides, m.is_enabled, p.is_enabled as provider_enabled, p.kind as provider_kind
        from models m join providers p on p.id = m.provider_id order by p.created_at, m.created_at`,
    sql`select id, alias, description, is_enabled, is_default,
          (select count(*) from projects pr where pr.default_route_id = r.id)::int as project_defaults
        from routes r order by is_default desc, alias`,
    sql`select route_id, model_id from route_targets order by route_id, position`,
    sql`select model_key::text as id, sum(requests)::int as req from usage_daily where day > current_date - 7 group by model_key`,
    engineStatuses().catch(() => []),
  ]);

  const providers = providersRaw as unknown as Array<ProviderData & { model_count: number }>;
  const models = modelsRaw as unknown as ModelData[];
  const tmap = new Map<string, string[]>();
  for (const t of targetsRaw) { const a = tmap.get(t.route_id as string) ?? []; a.push(t.model_id as string); tmap.set(t.route_id as string, a); }
  const routes = (routesRaw as unknown as Array<Omit<RouteData, "targets"> & { project_defaults: number }>).map((r) => ({ ...r, targets: tmap.get(r.id) ?? [] }));
  const modelById = new Map(models.map((m) => [m.id, m]));
  const chatModels = models.filter((m) => m.provider_kind !== "translator");
  const usageMap = new Map(usage.map((u) => [u.id as string, u.req as number]));

  return (
    <>
      <PageHeader title="Modeller"
        description="Sağlayıcı → model → takma ad. Projeler yalnızca takma adı bilir; arkada hangi modelin çalışacağını buradan değiştirirsin."
        action={tab === "saglayicilar" ? <ProviderDialog canEdit={canEdit} />
          : tab === "modeller" ? <ModelDialog providers={providers} canEdit={canEdit} />
          : <RouteDialog models={chatModels} canEdit={canEdit} />} />

      <div className="mb-5 flex gap-1 overflow-x-auto border-b border-border">
        {TABS.map((t) => (
          <Link key={t.v} href={`/modeller?sekme=${t.v}`} scroll={false}
            className={cn("relative -mb-px flex items-center gap-2 whitespace-nowrap px-3 py-2.5 text-[13.5px] font-medium transition-colors [&_svg]:size-4",
              tab === t.v ? "text-text after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-full after:bg-accent" : "text-text-3 hover:text-text-2")}>
            {t.icon}{t.label}
            <span className="tabular rounded-full bg-surface-3 px-1.5 text-[11px] text-text-3">
              {t.v === "rotalar" ? routes.length : t.v === "modeller" ? models.length : providers.length}
            </span>
          </Link>
        ))}
      </div>

      {tab === "saglayicilar" && (
        providers.length === 0 ? (
          <Card><Empty icon={<Server />} title="Sağlayıcı yok" description="OpenAI gibi bir bulut hizmeti ya da kendi sunucundaki llama.cpp / Ollama ekle." /></Card>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {providers.map((p) => (
              <Card key={p.id} className="anim-enter p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-[15px] font-semibold tracking-tight">{p.name}</h3>
                      <Badge>{KIND_LABEL[p.kind]}</Badge>
                      {p.kind === "translator" && (() => {
                        const e = engines.find((x) => x.id === p.id);
                        if (!e) return null;
                        const es = ENGINE_STATUS[e.status] ?? { label: e.status, tone: "neutral" as const };
                        return <Badge tone={es.tone} dot>{es.label}</Badge>;
                      })()}
                    </div>
                    <p className="mt-1 truncate font-mono text-xs text-text-3">{p.base_url}</p>
                  </div>
                  <ToggleSwitch action={toggleProvider} fields={{ id: p.id }} checked={p.is_enabled} disabled={!canEdit} label="Sağlayıcı açık/kapalı" />
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-text-3">
                  <Badge tone={p.has_key ? "good" : "neutral"} dot>{p.has_key ? "Anahtar kayıtlı" : "Anahtar yok"}</Badge>
                  <span>{num(p.model_count)} model</span>
                  <span>·</span>
                  <span>{Math.round(p.timeout_ms / 1000)} sn zaman aşımı</span>
                </div>
                <div className="mt-4 flex items-center justify-between gap-2 border-t border-border pt-4">
                  <TestProviderButton id={p.id} canEdit={canEdit} />
                  <div className="flex items-center">
                    <ProviderDialog provider={p} canEdit={canEdit} />
                    <ConfirmButton action={deleteProvider} fields={{ id: p.id }} disabled={!canEdit} size="icon" variant="ghost"
                      title={`“${p.name}” silinsin mi?`} description="Bağlı model varsa silme engellenir.">
                      <Trash2 />
                    </ConfirmButton>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        )
      )}

      {tab === "modeller" && (
        models.length === 0 ? (
          <Card><Empty icon={<Boxes />} title="Model yok" description={providers.length ? "Bir sağlayıcıdaki modeli tanımla." : "Önce bir sağlayıcı ekle."} /></Card>
        ) : (
          <Card>
            <ul className="divide-y divide-border">
              {models.map((m) => {
                const off = !m.is_enabled || !m.provider_enabled;
                return (
                  <li key={m.id} className="anim-enter flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center">
                    <div className={cn("min-w-0 flex-1 transition-opacity", off && "opacity-60")}>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[13.5px] font-medium">{m.display_name || m.name}</span>
                        {m.display_name && <Mono>{m.name}</Mono>}
                        {m.provider_kind === "translator" && <Badge>çeviri</Badge>}
                        {!m.provider_enabled && <Badge tone="warn">sağlayıcı kapalı</Badge>}
                      </div>
                      <p className="mt-1 text-xs text-text-3">
                        {m.provider_kind === "translator" ? <>{m.provider_name} · çeviri motoru, işlem hatlarında kullanılır</> : <>{m.provider_name} · ${m.input_per_m} / ${m.output_per_m} (1M token)</>}
                        {m.provider_kind === "translator" ? "" : m.max_concurrency > 0 ? ` · en fazla ${m.max_concurrency} eşzamanlı, ${m.queue_timeout_ms / 1000} sn kuyruk` : " · eşzamanlılık sınırsız"}
                        {` · son 7 gün ${num(usageMap.get(m.id) ?? 0)} istek`}
                      </p>
                    </div>
                    <div className="flex items-center gap-1">
                      <ToggleSwitch action={toggleModel} fields={{ id: m.id }} checked={m.is_enabled} disabled={!canEdit} label="Model açık/kapalı" />
                      <span className="w-2" />
                      {m.provider_kind !== "translator" && <TestDialog modelId={m.id} label={m.display_name || m.name} canEdit={canEdit} />}
                      <ModelDialog model={m} providers={providers} canEdit={canEdit} />
                      <ConfirmButton action={deleteModel} fields={{ id: m.id }} disabled={!canEdit} size="icon" variant="ghost"
                        title="Model silinsin mi?" description="Bu model kullanıldığı tüm takma adların zincirinden çıkarılır.">
                        <Trash2 />
                      </ConfirmButton>
                    </div>
                  </li>
                );
              })}
            </ul>
          </Card>
        )
      )}

      {tab === "rotalar" && (
        routes.length === 0 ? (
          <Card><Empty icon={<RouteIcon />} title="Takma ad yok" description={models.length ? "Projelerin çağıracağı bir ad oluştur ve arkasına modelleri sırala." : "Önce sağlayıcı ve model ekle."} /></Card>
        ) : (
          <div className="space-y-3">
            {routes.map((r) => (
              <Card key={r.id} className="anim-enter p-5">
                <div className="flex flex-col gap-4 sm:flex-row sm:items-start">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[14px] font-semibold">{r.alias}</span>
                      {r.is_default && <Badge tone="accent">varsayılan</Badge>}
                      {r.project_defaults > 0 && <Badge>{r.project_defaults} projenin varsayılanı</Badge>}
                    </div>
                    {r.description && <p className="mt-1 text-[13px] text-text-2">{r.description}</p>}
                    <div className="mt-3 flex flex-wrap items-center gap-1.5">
                      {r.targets.map((id, i) => {
                        const m = modelById.get(id);
                        const off = !m || !m.is_enabled || !m.provider_enabled;
                        return (
                          <span key={id} className="flex items-center gap-1.5">
                            {i > 0 && <span className="text-xs text-text-3">→</span>}
                            <span className={cn("inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs",
                              off ? "border-dashed border-border text-text-3 line-through" : i === 0 ? "border-accent/30 bg-accent-soft text-accent-text" : "border-border bg-surface-2 text-text-2")}>
                              {m ? (m.display_name || m.name) : "?"}
                              <span className="text-[10px] opacity-70">{m?.provider_name}</span>
                            </span>
                          </span>
                        );
                      })}
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <ToggleSwitch action={toggleRoute} fields={{ id: r.id }} checked={r.is_enabled} disabled={!canEdit} label="Takma ad açık/kapalı" />
                    <span className="w-2" />
                    <TestDialog alias={r.alias} label={r.alias} canEdit={canEdit} />
                    <RouteDialog route={r} models={chatModels} canEdit={canEdit} />
                    <ConfirmButton action={deleteRoute} fields={{ id: r.id }} disabled={!canEdit} size="icon" variant="ghost"
                      title={`“${r.alias}” silinsin mi?`} description="Bu adı çağıran projelerin istekleri 404 hatası alır.">
                      <Trash2 />
                    </ConfirmButton>
                  </div>
                </div>
              </Card>
            ))}
          </div>
        )
      )}
    </>
  );
}
