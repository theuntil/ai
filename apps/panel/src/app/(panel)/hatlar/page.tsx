import Link from "next/link";
import { Languages, Sparkles, Workflow } from "lucide-react";
import type { StepCondition } from "@aip/core/pipeline";
import { atLeast, requireUser } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { pipelineOptions } from "@/lib/server/pipeline-data";
import { togglePipeline } from "@/lib/server/actions/pipelines";
import { Badge, Card, Empty, PageHeader } from "@/components/ui/bits";
import { ToggleSwitch } from "@/components/ui/controls";
import { NewPipelineDialog } from "./pipeline-ui";
import { cn, num } from "@/lib/format";

export const metadata = { title: "İşlem hatları" };

export default async function PipelinesPage() {
  const user = await requireUser();
  const canEdit = atLeast(user.role, "admin");
  const sql = db();
  const [pipelines, steps, opts] = await Promise.all([
    sql`select pl.id, pl.name, pl.slug, pl.is_enabled, pr.name as project_name,
          (select count(*) from jobs j where j.pipeline_id = pl.id and j.created_at > now() - interval '24 hours')::int as day_jobs,
          (select count(*) from jobs j where j.pipeline_id = pl.id and j.status in ('queued','running'))::int as open_jobs,
          (select count(*) from jobs j where j.pipeline_id = pl.id and j.status in ('failed','partial') and j.created_at > now() - interval '24 hours')::int as day_failed
        from pipelines pl join projects pr on pr.id = pl.project_id order by pr.name, pl.name`,
    sql`select pipeline_id, key, name, kind, is_enabled, condition from pipeline_steps order by pipeline_id, position, created_at`,
    pipelineOptions(),
  ]);
  const byPl = new Map<string, Array<{ key: string; name: string; kind: string; is_enabled: boolean; condition: StepCondition | null }>>();
  for (const s of steps) {
    const arr = byPl.get(s.pipeline_id as string) ?? [];
    arr.push(s as never);
    byPl.set(s.pipeline_id as string, arr);
  }

  return (
    <>
      <PageHeader title="İşlem hatları"
        description="Bir haber hatta bırakılır; hat adımları sırayla çalıştırır. Adımları açıp kapatabilir, koşula bağlayabilirsin (ör. önem 8 ve üzeriyse özet)."
        action={<NewPipelineDialog projects={opts.projects} routes={opts.routes} engines={opts.engines} canEdit={canEdit} />} />

      {pipelines.length === 0 ? (
        <Card><Empty icon={<Workflow />} title="Henüz hat yok" description="“Haber işleme” şablonuyla başla: değerlendirme, koşullu özet ve çeviri hazır gelir." /></Card>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {pipelines.map((p) => (
            <Card key={p.id as string} className="anim-enter relative p-5 transition-[box-shadow,border-color] duration-200 hover:border-border-strong hover:shadow-[var(--shadow)]">
              <div className="flex items-start justify-between gap-3">
                <Link href={`/hatlar/${p.id}`} className="min-w-0 after:absolute after:inset-0 after:content-['']">
                  <h3 className="truncate text-[15px] font-semibold tracking-tight">{p.name as string}</h3>
                  <p className="text-xs text-text-3">{p.project_name as string} · <span className="font-mono">{p.slug as string}</span></p>
                </Link>
                <div className="relative z-10"><ToggleSwitch action={togglePipeline} fields={{ id: p.id as string }} checked={p.is_enabled as boolean} disabled={!canEdit} label="Hat açık/kapalı" /></div>
              </div>
              <ol className="mt-4 flex flex-wrap items-center gap-1.5">
                {(byPl.get(p.id as string) ?? []).map((s, i) => (
                  <li key={s.key} className="flex items-center gap-1.5">
                    {i > 0 && <span className="text-xs text-text-3">→</span>}
                    <span className={cn("inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs",
                      s.is_enabled ? "border-border bg-surface-2 text-text-2" : "border-dashed border-border text-text-3 line-through")}>
                      {s.kind === "translate" ? <Languages className="size-3.5" /> : <Sparkles className="size-3.5" />}
                      {s.name}
                      {s.condition && s.is_enabled && <span className="text-[10px] text-accent-text">{s.condition.field} {s.condition.op} {String(s.condition.value)}</span>}
                    </span>
                  </li>
                ))}
              </ol>
              <div className="mt-4 flex flex-wrap gap-2 border-t border-border pt-4 text-xs text-text-3">
                <span>Son 24 saat: <span className="tabular font-medium text-text">{num(p.day_jobs as number)}</span> iş</span>
                {(p.open_jobs as number) > 0 && <Badge tone="accent">{num(p.open_jobs as number)} işleniyor</Badge>}
                {(p.day_failed as number) > 0 && <Badge tone="bad">{num(p.day_failed as number)} sorunlu</Badge>}
              </div>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
