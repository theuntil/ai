import Link from "next/link";
import { Suspense } from "react";
import { ListChecks, RotateCcw, Send } from "lucide-react";
import { atLeast, requireUser } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { resendFailedWebhooks, retryAllFailed } from "@/lib/server/actions/pipelines";
import { Badge, Card, Empty, PageHeader } from "@/components/ui/bits";
import { RowLink } from "@/components/ui/row-link";
import { Select } from "@/components/ui/field";
import { buttonClass } from "@/components/ui/button-styles";
import { ConfirmButton } from "@/components/ui/controls";
import { AutoRefresh } from "./auto-refresh";
import { JobDetail } from "./detail";
import { JOB_STATUS, cn, dateTime, ms, num } from "@/lib/format";

export const metadata = { title: "İşler" };
const PAGE = 50;
const UUID = /^[0-9a-f-]{36}$/i;

type SP = { hat?: string; durum?: string; ara?: string; once?: string; id?: string };

export default async function JobsPage({ searchParams }: { searchParams: Promise<SP> }) {
  const user = await requireUser();
  const canEdit = atLeast(user.role, "admin");
  const sp = await searchParams;
  const sql = db();

  const pipeline = sp.hat && UUID.test(sp.hat) ? sp.hat : null;
  const status = Object.keys(JOB_STATUS).includes(sp.durum ?? "") || sp.durum === "webhook" ? sp.durum! : null;
  const search = sp.ara?.trim().slice(0, 200) || null;
  let beforeAt: string | null = null, beforeId: string | null = null;
  if (sp.once) {
    const [a, b] = sp.once.split("|");
    if (a && b && !Number.isNaN(Date.parse(a)) && UUID.test(b)) { beforeAt = a; beforeId = b; }
  }

  const where = sql`and`.join([
    sql`true`,
    pipeline && sql`j.pipeline_id = ${pipeline}`,
    status === "webhook" ? sql`j.callback_status = 'failed'` : status && sql`j.status = ${status}`,
    search && (UUID.test(search) ? sql`(j.id = ${search}::uuid or j.external_id = ${search})` : sql`j.external_id = ${search}`),
    beforeAt && sql`(j.created_at, j.id) < (${beforeAt}::timestamptz, ${beforeId}::uuid)`,
  ]);
  const scope = pipeline ? sql`and j.pipeline_id = ${pipeline}` : sql``;

  const [rows, pipelines, [st], lanes, [wh]] = await Promise.all([
    sql`
      select j.id, j.external_id, j.status, j.priority, j.created_at, j.finished_at, j.error, j.callback_status,
             pl.name as pipeline_name, pr.name as project_name,
             (select jsonb_agg(x.s order by x.pos, x.step_key) from (
                select t.step_key, coalesce(min(ps.position), 999) as pos, jsonb_build_object(
                  'k', t.step_key, 'n', count(*), 'done', count(*) filter (where t.status = 'done'),
                  'failed', count(*) filter (where t.status = 'failed'),
                  'skipped', count(*) filter (where t.status in ('skipped','canceled')),
                  'running', count(*) filter (where t.status = 'running')) as s
                from job_tasks t left join pipeline_steps ps on ps.pipeline_id = j.pipeline_id and ps.key = t.step_key
                where t.job_id = j.id group by t.step_key) x) as steps,
             (j.result->'degerlendirme'->>'onem_puani') as onem
      from jobs j left join pipelines pl on pl.id = j.pipeline_id left join projects pr on pr.id = j.project_id
      where ${where}
      order by j.created_at desc, j.id desc limit ${PAGE + 1}`,
    sql`select pl.id, pl.name, pr.name as project from pipelines pl join projects pr on pr.id = pl.project_id order by pr.name, pl.name`,
    sql`select
          count(*) filter (where j.status = 'queued')::int as queued,
          count(*) filter (where j.status = 'running')::int as running,
          count(*) filter (where j.status = 'done' and j.finished_at > now() - interval '24 hours')::int as done_24,
          count(*) filter (where j.status in ('failed','partial') and j.finished_at > now() - interval '24 hours')::int as bad_24,
          percentile_cont(0.5) within group (order by extract(epoch from (j.finished_at - j.created_at)) * 1000)
            filter (where j.finished_at > now() - interval '24 hours' and j.status in ('done','partial'))::float8 as p50_ms
        from jobs j where (j.status in ('queued','running') or j.finished_at > now() - interval '24 hours') ${scope}`,
    sql`select t.lane, count(*) filter (where t.status = 'queued' and t.run_after <= now())::int as ready,
               count(*) filter (where t.status = 'queued' and t.run_after > now())::int as delayed,
               count(*) filter (where t.status = 'running')::int as running
        from job_tasks t join jobs j on j.id = t.job_id where t.status in ('queued','running') ${scope} group by t.lane`,
    sql`select count(*)::int as failed from jobs j where j.callback_status = 'failed' ${scope}`,
  ]);
  const hasMore = rows.length > PAGE;
  const list = rows.slice(0, PAGE);
  const last = list[list.length - 1];
  const s = st!;
  const lane = (l: string) => lanes.find((x) => x.lane === l) ?? { ready: 0, delayed: 0, running: 0 };
  const qs = (extra: Record<string, string | null>) => {
    const q = new URLSearchParams();
    if (pipeline) q.set("hat", pipeline);
    if (status) q.set("durum", status);
    if (search) q.set("ara", search);
    for (const [k, v] of Object.entries(extra)) { if (v) q.set(k, v); else q.delete(k); }
    return q.size ? `?${q}` : "";
  };
  const live = (s.queued as number) + (s.running as number) > 0;

  return (
    <>
      <PageHeader title="İşler" description="Hatlara bırakılan her haber. Bir satıra tıklayınca adımları, çevirileri ve sonucu görürsün."
        action={canEdit && ((s.bad_24 as number) > 0 || (wh?.failed as number) > 0) ? (
          <>
            {(s.bad_24 as number) > 0 && (
              <ConfirmButton action={retryAllFailed} fields={{ pipeline_id: pipeline ?? "" }} variant="secondary" size="md" tone="primary" confirmLabel="Tekrar dene"
                title="Başarısız işler tekrar denensin mi?" description="Son 7 gündeki başarısız ve kısmi işlerin hatalı görevleri yeniden sıraya alınır. Örneğin çeviri motoru bir süre kapalı kaldıysa kullan.">
                <RotateCcw />Başarısızları tekrar dene
              </ConfirmButton>
            )}
            {(wh?.failed as number) > 0 && (
              <ConfirmButton action={resendFailedWebhooks} fields={{ pipeline_id: pipeline ?? "" }} variant="secondary" size="md" tone="primary" confirmLabel="Yeniden gönder"
                title={`${num(wh!.failed as number)} sonuç yeniden gönderilsin mi?`} description="Projenin adresi uzun süre kapalı kaldığı için gönderilemeyen sonuçlar yeniden sıraya alınır. Aynı sonuç ikinci kez gelebilir; proje external_id ile üzerine yazmalıdır.">
                <Send />Webhook'ları yeniden gönder
              </ConfirmButton>
            )}
          </>
        ) : undefined} />

      <AutoRefresh active={live} />

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Sırada / işleniyor" value={`${num(s.queued as number)} / ${num(s.running as number)}`} pulse={live} />
        <Stat label="AI hattı" value={`${num(lane("ai").running as number)} çalışıyor`} sub={`${num(lane("ai").ready as number)} hazır${(lane("ai").delayed as number) ? ` · ${num(lane("ai").delayed as number)} beklemede` : ""}`} />
        <Stat label="Çeviri hattı" value={`${num(lane("translate").running as number)} çalışıyor`} sub={`${num(lane("translate").ready as number)} hazır${(lane("translate").delayed as number) ? ` · ${num(lane("translate").delayed as number)} beklemede` : ""}`} />
        <Stat label="Son 24 saat" value={`${num(s.done_24 as number)} tamam`} sub={`${(s.bad_24 as number) ? `${num(s.bad_24 as number)} sorunlu · ` : ""}ort. ${s.p50_ms != null ? ms(s.p50_ms as number) : "—"}`} tone={(s.bad_24 as number) > 0 ? "bad" : undefined} />
      </div>

      <Card className="mb-4 p-3">
        <form className="grid gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]" action="/isler">
          <Select name="hat" defaultValue={pipeline ?? ""}>
            <option value="">Tüm hatlar</option>
            {pipelines.map((p) => <option key={p.id as string} value={p.id as string}>{p.project as string} · {p.name as string}</option>)}
          </Select>
          <Select name="durum" defaultValue={status ?? ""}>
            <option value="">Tüm durumlar</option>
            {Object.entries(JOB_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            <option value="webhook">Webhook gönderilemedi{(wh?.failed as number) > 0 ? ` (${num(wh!.failed as number)})` : ""}</option>
          </Select>
          <input name="ara" defaultValue={search ?? ""} placeholder="Dış kimlik (haber no) ya da iş kimliği"
            className="h-10 rounded-xl border border-border bg-surface px-3 text-sm shadow-[var(--shadow-sm)] transition-[border-color,box-shadow] focus:border-accent focus:shadow-[0_0_0_3px_var(--ring)] focus:outline-none" />
          <div className="flex gap-2">
            <button className={buttonClass("primary", "md", "flex-1")}>Filtrele</button>
            {(pipeline || status || search) && <Link href="/isler" className={buttonClass("ghost")}>Temizle</Link>}
          </div>
        </form>
      </Card>

      <Card>
        {list.length === 0 ? (
          <Empty icon={<ListChecks />} title="İş yok" description={pipeline || status || search ? "Bu filtrelerle eşleşen iş yok." : "Projeler POST /v1/jobs ile iş bıraktığında burada görünür."} />
        ) : (
          <ul className="divide-y divide-border">
            {list.map((r) => {
              const js = JOB_STATUS[r.status as string]!;
              const steps = (r.steps ?? []) as Array<{ k: string; n: number; done: number; failed: number; skipped: number; running: number }>;
              return (
                <li key={r.id as string}>
                  <RowLink href={`/isler${qs({ id: r.id as string, once: sp.once ?? null })}`}
                    className="grid grid-cols-[1fr_auto] items-center gap-x-3 gap-y-1.5 px-5 py-3 text-[13px] transition-colors hover:bg-surface-2 sm:grid-cols-[150px_1fr_auto_auto]">
                    <span className="tabular hidden text-xs text-text-3 sm:block">{dateTime(r.created_at as Date)}</span>
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{(r.external_id as string) ?? <span className="font-mono text-xs text-text-3">{(r.id as string).slice(0, 8)}</span>}</span>
                      <span className="block truncate text-xs text-text-3">{r.project_name as string} · {r.pipeline_name as string}{r.error ? ` · ${r.error}` : ""}</span>
                    </span>
                    <span className="col-span-2 row-start-2 flex flex-wrap gap-1 sm:col-span-1 sm:row-start-auto">
                      {r.onem != null && <span className="rounded-md bg-surface-2 px-1.5 py-0.5 text-[11px] text-text-2">önem <b className="tabular">{r.onem as string}</b></span>}
                      {steps.map(({ k, ...v }) => (
                        <span key={k} title={`${k}: ${v.done}/${v.n}`}
                          className={cn("rounded-md px-1.5 py-0.5 font-mono text-[11px]",
                            v.failed ? "bg-bad-soft text-bad" : v.running ? "bg-accent-soft text-accent-text" : v.done === v.n ? "bg-good-soft text-good" : v.skipped === v.n ? "text-text-3 line-through" : "bg-surface-2 text-text-3")}>
                          {k}{v.n > 1 ? ` ${v.done}/${v.n}` : ""}
                        </span>
                      ))}
                    </span>
                    <span className="row-start-1 flex items-center justify-end gap-2 sm:row-start-auto">
                      {r.callback_status === "failed" && <Badge tone="bad">webhook</Badge>}
                      <Badge tone={js.tone} dot>{js.label}</Badge>
                    </span>
                  </RowLink>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {(hasMore || beforeAt) && (
        <div className="mt-4 flex justify-between">
          {beforeAt ? <Link href={`/isler${qs({ once: null })}`} className={buttonClass("secondary", "sm")}>En yeniler</Link> : <span />}
          {hasMore && last && (
            <Link href={`/isler${qs({ once: `${new Date(last.created_at as Date).toISOString()}|${last.id}` })}`} className={buttonClass("secondary", "sm")}>Daha eski →</Link>
          )}
        </div>
      )}

      <Suspense><JobDetail canEdit={canEdit} /></Suspense>
    </>
  );
}

function Stat({ label, value, sub, tone, pulse }: { label: string; value: string; sub?: string; tone?: "bad"; pulse?: boolean }) {
  return (
    <Card className="p-4">
      <p className="flex items-center gap-1.5 text-xs text-text-3">
        {pulse && <span className="relative flex size-2"><span className="absolute inline-flex size-full animate-ping rounded-full bg-accent opacity-60" /><span className="relative inline-flex size-2 rounded-full bg-accent" /></span>}
        {label}
      </p>
      <p className={cn("tabular mt-1 text-lg font-semibold tracking-tight", tone === "bad" && "text-bad")}>{value}</p>
      {sub && <p className="mt-0.5 text-xs text-text-3">{sub}</p>}
    </Card>
  );
}
