import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Trash2 } from "lucide-react";
import { atLeast, requireUser } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { env } from "@/lib/server/env";
import { getTimezone } from "@/lib/server/stats";
import { dayInTz } from "@aip/core/time";
import { deleteProject, toggleProject } from "@/lib/server/actions/projects";
import { Badge, Card, CardHeader, Mono, PageHeader, Progress } from "@/components/ui/bits";
import { ConfirmButton, CopyButton, ToggleSwitch } from "@/components/ui/controls";
import { ProjectDialog, type ProjectData, type RouteOption } from "../project-form";
import { KeysList, NewKeyDialog, type KeyRow } from "./keys";
import { compact, ms, num, pct, usd } from "@/lib/format";

export const metadata = { title: "Proje" };

export default async function ProjectPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser();
  const canEdit = atLeast(user.role, "admin");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const sql = db();
  const tz = await getTimezone();
  const today = dayInTz(new Date(), tz);

  const [[p], routes, keys, [st], allowed] = await Promise.all([
    sql`select p.*, r.alias as default_alias from projects p left join routes r on r.id = p.default_route_id where p.id = ${id}`,
    sql`select id, alias, is_enabled from routes order by alias`,
    sql`select k.id, k.name, k.prefix, k.is_enabled, k.expires_at, k.rpm_limit, k.last_used_at, k.created_at, u.name as created_by_name
        from api_keys k left join users u on u.id = k.created_by where k.project_id = ${id} order by k.created_at desc`,
    sql`select
          coalesce(sum(requests) filter (where day = ${today}::date), 0)::int as today_req,
          coalesce(sum(cost_usd) filter (where day = ${today}::date), 0)::float8 as today_cost,
          coalesce(sum(requests), 0)::int as month_req,
          coalesce(sum(success), 0)::int as month_ok,
          coalesce(sum(errors), 0)::int as month_err,
          coalesce(sum(cost_usd), 0)::float8 as month_cost,
          coalesce(sum(tokens_in + tokens_out), 0)::float8 as month_tokens,
          case when sum(requests) > 0 then sum(latency_sum)::float8 / sum(requests) else 0 end as month_latency
        from usage_daily where project_key = ${id} and day >= date_trunc('month', ${today}::date)::date`,
    sql`select route_id from project_routes where project_id = ${id}`,
  ]);
  if (!p) notFound();

  const project: ProjectData = {
    id: p.id as string, name: p.name as string, slug: p.slug as string, description: p.description as string | null,
    daily_budget_usd: p.daily_budget_usd as number | null, monthly_budget_usd: p.monthly_budget_usd as number | null,
    rpm_limit: p.rpm_limit as number | null, default_route_id: p.default_route_id as string | null,
    allow_all_routes: p.allow_all_routes as boolean, routes: allowed.map((r) => r.route_id as string), is_enabled: p.is_enabled as boolean,
  };
  const baseUrl = (env.gatewayPublicUrl || "https://ai.alanadin.com") + "/v1";
  const allowedAliases = project.allow_all_routes ? null : (routes as unknown as RouteOption[]).filter((r) => project.routes.includes(r.id));
  const s = st!;

  return (
    <>
      <Link href="/projeler" className="mb-4 inline-flex items-center gap-1.5 text-[13px] text-text-3 transition-colors hover:text-text">
        <ArrowLeft className="size-3.5" />Projeler
      </Link>
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-3">{project.name}{!project.is_enabled && <Badge tone="bad">Kapalı</Badge>}</span>}
        description={project.description ?? <span className="font-mono text-xs">{project.slug}</span>}
        action={<>
          <div className="flex h-10 items-center rounded-xl border border-border bg-surface px-3 shadow-[var(--shadow-sm)]">
            <ToggleSwitch action={toggleProject} fields={{ id: project.id! }} checked={project.is_enabled} disabled={!canEdit} onLabel="Açık" offLabel="Kapalı" label="Proje açık/kapalı" />
          </div>
          <ProjectDialog project={project} routes={routes as unknown as RouteOption[]} canEdit={canEdit} />
        </>}
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Mini label="Bugün" value={num(s.today_req as number)} sub={usd(s.today_cost as number)} />
        <Mini label="Bu ay istek" value={compact(s.month_req as number)} sub={`${compact(s.month_tokens as number)} token`} />
        <Mini label="Bu ay maliyet" value={usd(s.month_cost as number)} sub={project.monthly_budget_usd != null ? `bütçe ${usd(project.monthly_budget_usd)}` : "bütçe yok"} />
        <Mini label="Başarı / süre" value={pct((s.month_ok as number) + (s.month_err as number) > 0 ? (s.month_ok as number) / ((s.month_ok as number) + (s.month_err as number)) : null)} sub={s.month_req ? ms(s.month_latency as number) : "—"} />
      </div>

      <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
        <Card>
          <CardHeader title="API anahtarları" description="Kapatılan anahtar birkaç saniye içinde tüm geçitlerde geçersiz olur."
            action={<NewKeyDialog projectId={project.id!} canEdit={canEdit} baseUrl={baseUrl} />} />
          <div className="mt-3 border-t border-border"><KeysList keys={keys as unknown as KeyRow[]} canEdit={canEdit} /></div>
        </Card>

        <div className="space-y-4">
          <Card className="p-5">
            <h3 className="text-sm font-semibold">Bağlantı</h3>
            <p className="mt-1 text-[13px] leading-relaxed text-text-3">OpenAI kütüphanesi kullanan her uygulama bu adresle çalışır.</p>
            <div className="mt-3 space-y-2">
              <div className="rounded-xl bg-surface-3 px-3 py-2 font-mono text-[12px] break-all">{baseUrl}</div>
              <CopyButton value={baseUrl} label="Adresi kopyala" />
            </div>
            {!env.gatewayPublicUrl && <p className="mt-3 text-xs text-warn">GATEWAY_PUBLIC_URL tanımlı değil; örnek adres gösteriliyor.</p>}
          </Card>

          <Card className="p-5">
            <h3 className="text-sm font-semibold">Sınırlar</h3>
            <dl className="mt-3 space-y-3 text-[13px]">
              <Limit label="Günlük bütçe" used={s.today_cost as number} limit={project.daily_budget_usd} />
              <Limit label="Aylık bütçe" used={s.month_cost as number} limit={project.monthly_budget_usd} />
              <div className="flex justify-between"><dt className="text-text-3">Dakikalık istek</dt><dd>{project.rpm_limit ? num(project.rpm_limit) : "Sınırsız"}</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-text-3">Varsayılan model</dt><dd className="truncate">{p.default_alias ? <Mono>{p.default_alias as string}</Mono> : "Genel varsayılan"}</dd></div>
              <div>
                <dt className="text-text-3">İzinli modeller</dt>
                <dd className="mt-1.5 flex flex-wrap gap-1.5">
                  {allowedAliases ? allowedAliases.map((r) => <Mono key={r.id}>{r.alias}</Mono>) : <span>Tümü</span>}
                </dd>
              </div>
            </dl>
          </Card>

          {canEdit && (
            <Card className="border-bad/25 p-5">
              <h3 className="text-sm font-semibold text-bad">Projeyi sil</h3>
              <p className="mt-1 text-[13px] leading-relaxed text-text-3">Anahtarları da silinir. Geçmiş istatistikler korunur.</p>
              <div className="mt-3">
                <ConfirmButton action={deleteProject} fields={{ id: project.id! }} variant="danger-soft" size="sm" redirectTo="/projeler"
                  title={`“${project.name}” silinsin mi?`} description="Bu projenin tüm API anahtarları silinir ve istekleri hemen reddedilir. Bu işlem geri alınamaz.">
                  <Trash2 />Projeyi sil
                </ConfirmButton>
              </div>
            </Card>
          )}
        </div>
      </div>
    </>
  );
}

function Mini({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <Card className="p-4">
      <p className="text-xs text-text-3">{label}</p>
      <p className="tabular mt-1 text-xl font-semibold tracking-tight">{value}</p>
      {sub && <p className="mt-0.5 text-xs text-text-3">{sub}</p>}
    </Card>
  );
}

function Limit({ label, used, limit }: { label: string; used: number; limit: number | null }) {
  if (limit == null) return <div className="flex justify-between"><dt className="text-text-3">{label}</dt><dd>Sınırsız</dd></div>;
  const r = limit > 0 ? used / limit : 1;
  return (
    <div>
      <div className="mb-1.5 flex justify-between"><dt className="text-text-3">{label}</dt><dd className="tabular">{usd(used)} / {usd(limit)}</dd></div>
      <Progress value={r} tone={r >= 1 ? "bad" : r > 0.8 ? "warn" : "accent"} />
    </div>
  );
}
