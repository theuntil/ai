import Link from "next/link";
import { FolderKanban, KeyRound } from "lucide-react";
import { atLeast, requireUser } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { getTimezone } from "@/lib/server/stats";
import { dayInTz } from "@aip/core/time";
import { Badge, Card, Empty, PageHeader, Progress } from "@/components/ui/bits";
import { ToggleSwitch } from "@/components/ui/controls";
import { toggleProject } from "@/lib/server/actions/projects";
import { ProjectDialog, type RouteOption } from "./project-form";
import { ago, num, usd } from "@/lib/format";

export const metadata = { title: "Projeler" };

export default async function ProjectsPage() {
  const user = await requireUser();
  const canEdit = atLeast(user.role, "admin");
  const sql = db();
  const tz = await getTimezone();
  const today = dayInTz(new Date(), tz);

  const [projects, routes] = await Promise.all([
    sql`
      select p.id, p.name, p.slug, p.description, p.is_enabled, p.daily_budget_usd, p.monthly_budget_usd,
             (select count(*) from api_keys k where k.project_id = p.id)::int as keys,
             (select max(k.last_used_at) from api_keys k where k.project_id = p.id) as last_used,
             coalesce((select sum(requests) from usage_daily u where u.project_key = p.id and u.day = ${today}::date), 0)::int as today_req,
             coalesce((select sum(cost_usd) from usage_daily u where u.project_key = p.id and u.day = ${today}::date), 0)::float8 as today_cost,
             coalesce((select sum(cost_usd) from usage_daily u where u.project_key = p.id
                       and u.day >= date_trunc('month', ${today}::date)::date), 0)::float8 as month_cost
      from projects p order by p.created_at`,
    sql`select id, alias, is_enabled from routes order by alias`,
  ]);

  return (
    <>
      <PageHeader title="Projeler" description="Yapay zekâyı kullanan her uygulama bir projedir. Anahtarlar, bütçeler ve sınırlar proje başına tutulur."
        action={<ProjectDialog routes={routes as unknown as RouteOption[]} canEdit={canEdit} />} />

      {projects.length === 0 ? (
        <Card><Empty icon={<FolderKanban />} title="Henüz proje yok" description="İlk projeni oluştur; örneğin “Kuzeybatı Haber”. Sonra ona bir API anahtarı üreteceğiz." /></Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {projects.map((p, i) => {
            const budget = p.daily_budget_usd as number | null;
            const ratio = budget ? (p.today_cost as number) / budget : 0;
            return (
              <Card key={p.id as string} className="anim-enter group relative flex flex-col p-5 transition-[box-shadow,border-color] duration-200 hover:border-border-strong hover:shadow-[var(--shadow)]"
                >
                <div style={{ animationDelay: `${i * 40}ms` }} className="flex items-start justify-between gap-3">
                  <Link href={`/projeler/${p.id}`} className="min-w-0 after:absolute after:inset-0 after:content-['']">
                    <h3 className="truncate text-[15px] font-semibold tracking-tight">{p.name as string}</h3>
                    <p className="font-mono text-xs text-text-3">{p.slug as string}</p>
                  </Link>
                  <div className="relative z-10">
                    <ToggleSwitch action={toggleProject} fields={{ id: p.id as string }} checked={p.is_enabled as boolean} disabled={!canEdit} label="Proje açık/kapalı" />
                  </div>
                </div>
                {p.description ? <p className="mt-2 line-clamp-2 text-[13px] leading-relaxed text-text-2">{p.description as string}</p> : null}

                <div className="mt-5 grid grid-cols-3 gap-3 border-t border-border pt-4 text-[13px]">
                  <div><p className="text-xs text-text-3">Bugün</p><p className="tabular mt-0.5 font-medium">{num(p.today_req as number)}</p></div>
                  <div><p className="text-xs text-text-3">Bugün $</p><p className="tabular mt-0.5 font-medium">{usd(p.today_cost as number)}</p></div>
                  <div><p className="text-xs text-text-3">Bu ay $</p><p className="tabular mt-0.5 font-medium">{usd(p.month_cost as number)}</p></div>
                </div>

                {budget != null && (
                  <div className="mt-4">
                    <div className="mb-1.5 flex justify-between text-xs text-text-3">
                      <span>Günlük bütçe</span>
                      <span className="tabular">{usd(p.today_cost as number)} / {usd(budget)}</span>
                    </div>
                    <Progress value={ratio} tone={ratio >= 1 ? "bad" : ratio > 0.8 ? "warn" : "accent"} />
                  </div>
                )}

                <div className="mt-auto flex items-center justify-between gap-2 pt-4 text-xs text-text-3">
                  <span className="inline-flex items-center gap-1.5"><KeyRound className="size-3.5" />{num(p.keys as number)} anahtar</span>
                  {p.is_enabled ? <span>Son kullanım: {ago(p.last_used as Date | null)}</span> : <Badge tone="bad">Kapalı</Badge>}
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </>
  );
}
