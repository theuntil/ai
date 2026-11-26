import "server-only";
import { db } from "./db";
import { dayInTz } from "@aip/core/time";

export type Period = "24s" | "7g" | "30g";
export const PERIODS: Array<{ v: Period; label: string }> = [
  { v: "24s", label: "24 saat" },
  { v: "7g", label: "7 gün" },
  { v: "30g", label: "30 gün" },
];

export interface Bucket { key: string; label: string; success: number; errors: number; rejected: number; cost: number }
export interface Totals { requests: number; success: number; errors: number; rejected: number; tokens_in: number; tokens_out: number; cost: number; latency_avg: number }
export interface Slice { id: string; name: string; requests: number; errors: number; cost: number; tokens: number }

export async function getTimezone(): Promise<string> {
  const [s] = await db()`select timezone from settings limit 1`;
  return (s?.timezone as string) || "Europe/Istanbul";
}

function dayLabel(d: string): string {
  const [y, m, dd] = d.split("-").map(Number);
  return new Intl.DateTimeFormat("tr-TR", { day: "numeric", month: "short", timeZone: "UTC" }).format(Date.UTC(y!, m! - 1, dd!));
}

interface JobTotals { total: number; done: number; bad: number; open: number; high: number; not_kid_safe: number; summarized: number; avg_ms: number | null }

export async function overview(period: Period) {
  const sql = db();
  const tz = await getTimezone();
  const now = new Date();

  let buckets: Bucket[] = [];
  let totals: Totals;
  let byProject: Slice[];
  let byModel: Slice[];

  if (period === "24s") {
    const rows = await sql`
      select to_char(date_trunc('hour', created_at at time zone ${tz}), 'YYYY-MM-DD"T"HH24') as k,
             count(*) filter (where status = 'success')::int as success,
             count(*) filter (where status = 'error')::int as errors,
             count(*) filter (where status = 'rejected')::int as rejected,
             coalesce(sum(cost_usd), 0)::float8 as cost
      from requests where created_at > now() - interval '24 hours'
      group by 1`;
    const map = new Map(rows.map((r) => [r.k as string, r]));
    // Saat dilimine göre son 24 saatin etiketleri
    const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
    for (let i = 23; i >= 0; i--) {
      const d = new Date(now.getTime() - i * 3600_000);
      const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
      const k = `${p.year}-${p.month}-${p.day}T${p.hour}`;
      const r = map.get(k);
      buckets.push({ key: k, label: `${p.hour}:00`, success: r?.success ?? 0, errors: r?.errors ?? 0, rejected: r?.rejected ?? 0, cost: r?.cost ?? 0 });
    }
    const [t] = await sql`
      select count(*)::int as requests,
             count(*) filter (where status='success')::int as success,
             count(*) filter (where status='error')::int as errors,
             count(*) filter (where status='rejected')::int as rejected,
             coalesce(sum(tokens_in),0)::float8 as tokens_in, coalesce(sum(tokens_out),0)::float8 as tokens_out,
             coalesce(sum(cost_usd),0)::float8 as cost,
             coalesce(avg(latency_ms) filter (where status='success'),0)::float8 as latency_avg
      from requests where created_at > now() - interval '24 hours'`;
    totals = t as unknown as Totals;
    byProject = (await sql`
      select coalesce(r.project_id::text, '') as id, coalesce(p.name, case when r.source='panel' then 'Panel denemesi' else 'Silinmiş proje' end) as name,
             count(*)::int as requests, count(*) filter (where r.status='error')::int as errors,
             coalesce(sum(r.cost_usd),0)::float8 as cost, coalesce(sum(r.tokens_in + r.tokens_out),0)::float8 as tokens
      from requests r left join projects p on p.id = r.project_id
      where r.created_at > now() - interval '24 hours'
      group by 1, 2 order by requests desc limit 8`) as unknown as Slice[];
    byModel = (await sql`
      select coalesce(model_id::text, '') as id, coalesce(model_name, 'Modele ulaşmadan reddedildi') as name,
             count(*)::int as requests, count(*) filter (where status='error')::int as errors,
             coalesce(sum(cost_usd),0)::float8 as cost, coalesce(sum(tokens_in + tokens_out),0)::float8 as tokens
      from requests where created_at > now() - interval '24 hours'
      group by 1, 2 order by requests desc limit 8`) as unknown as Slice[];
  } else {
    const days = period === "7g" ? 7 : 30;
    const today = dayInTz(now, tz);
    const rows = await sql`
      select to_char(day, 'YYYY-MM-DD') as k, sum(success)::int as success, sum(errors)::int as errors,
             sum(rejected)::int as rejected, sum(cost_usd)::float8 as cost
      from usage_daily where day > ${today}::date - ${days}::int group by 1`;
    const map = new Map(rows.map((r) => [r.k as string, r]));
    const [y, m, d] = today.split("-").map(Number);
    for (let i = days - 1; i >= 0; i--) {
      const dt = new Date(Date.UTC(y!, m! - 1, d! - i));
      const k = dt.toISOString().slice(0, 10);
      const r = map.get(k);
      buckets.push({ key: k, label: dayLabel(k), success: r?.success ?? 0, errors: r?.errors ?? 0, rejected: r?.rejected ?? 0, cost: r?.cost ?? 0 });
    }
    const [t] = await sql`
      select coalesce(sum(requests),0)::int as requests, coalesce(sum(success),0)::int as success,
             coalesce(sum(errors),0)::int as errors, coalesce(sum(rejected),0)::int as rejected,
             coalesce(sum(tokens_in),0)::float8 as tokens_in, coalesce(sum(tokens_out),0)::float8 as tokens_out,
             coalesce(sum(cost_usd),0)::float8 as cost,
             case when sum(requests) > 0 then (sum(latency_sum)::float8 / sum(requests)) else 0 end as latency_avg
      from usage_daily where day > ${today}::date - ${days}::int`;
    totals = t as unknown as Totals;
    byProject = (await sql`
      select u.project_key::text as id,
             coalesce(p.name, max(u.project_name), case when u.project_key = '00000000-0000-0000-0000-000000000000' then 'Panel denemesi' else 'Silinmiş proje' end) as name,
             sum(u.requests)::int as requests, sum(u.errors)::int as errors, sum(u.cost_usd)::float8 as cost,
             sum(u.tokens_in + u.tokens_out)::float8 as tokens
      from usage_daily u left join projects p on p.id = u.project_key
      where u.day > ${today}::date - ${days}::int
      group by u.project_key, p.name order by requests desc limit 8`) as unknown as Slice[];
    byModel = (await sql`
      select u.model_key::text as id,
             coalesce(m.display_name, m.name, max(u.model_name), case when u.model_key = '00000000-0000-0000-0000-000000000000' then 'Modele ulaşmadan reddedildi' else 'Silinmiş model' end) as name,
             sum(u.requests)::int as requests, sum(u.errors)::int as errors, sum(u.cost_usd)::float8 as cost,
             sum(u.tokens_in + u.tokens_out)::float8 as tokens
      from usage_daily u left join models m on m.id = u.model_key
      where u.day > ${today}::date - ${days}::int
      group by u.model_key, m.display_name, m.name order by requests desc limit 8`) as unknown as Slice[];
  }

  const recentErrors = await sql`
    select r.id, r.created_at, r.route_alias, r.model_name, r.error_code, r.error_message, r.http_status, p.name as project_name
    from requests r left join projects p on p.id = r.project_id
    where r.status = 'error' order by r.created_at desc limit 5`;

  const [setup] = await sql`
    select (select count(*) from providers)::int as providers,
           (select count(*) from models)::int as models,
           (select count(*) from routes)::int as routes,
           (select count(*) from projects)::int as projects,
           (select count(*) from api_keys)::int as keys,
           (select count(*) from pipelines)::int as pipelines,
           exists (select 1 from requests where source = 'api') as has_traffic`;

  const span = period === "24s" ? "24 hours" : period === "7g" ? "7 days" : "30 days";
  const [jobs] = await sql`
    select count(*)::int as total,
           count(*) filter (where j.status = 'done')::int as done,
           count(*) filter (where j.status in ('failed','partial'))::int as bad,
           count(*) filter (where j.status in ('queued','running'))::int as open,
           count(*) filter (where (j.result->'degerlendirme'->>'onem_puani') ~ '^[0-9]+$' and (j.result->'degerlendirme'->>'onem_puani')::int >= 8)::int as high,
           count(*) filter (where j.result->'degerlendirme'->>'cocuk_guvenli' = 'false')::int as not_kid_safe,
           count(*) filter (where j.result ? 'ozet')::int as summarized,
           avg(extract(epoch from (j.finished_at - j.created_at)) * 1000) filter (where j.status = 'done')::float8 as avg_ms
    from jobs j where j.created_at > now() - ${span}::interval`;
  const [tr] = await sql`
    select count(*) filter (where status = 'done')::int as done,
           count(*) filter (where status = 'done' and engine like '%(yedek)')::int as fallback,
           avg(ms) filter (where status = 'done' and engine not like '%(yedek)')::float8 as avg_ms
    from job_tasks where kind = 'translate' and created_at > now() - ${span}::interval`;

  return {
    buckets, totals, byProject, byModel, recentErrors, setup: setup as unknown as Record<string, number | boolean>, tz,
    jobs: { ...(jobs as unknown as JobTotals), tr: tr as unknown as { done: number; fallback: number; avg_ms: number | null } },
  };
}
