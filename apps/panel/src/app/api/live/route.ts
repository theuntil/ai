import { NextResponse } from "next/server";
import { currentUser } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { readLive } from "@/lib/server/redis";
import { engineStatuses } from "@/lib/server/engines";

export const dynamic = "force-dynamic";

export async function GET() {
  const u = await currentUser();
  if (!u) return NextResponse.json({ error: "Yetkisiz" }, { status: 401 });
  const [live, recent, [minute], configured, jobLanes, [settings], engines] = await Promise.all([
    readLive(),
    db()`
      select r.id, r.created_at, r.status, r.route_alias, r.model_name, r.provider_name, r.latency_ms, r.queue_ms,
             r.fallback_used, r.error_code, r.stream, p.name as project_name
      from requests r left join projects p on p.id = r.project_id
      order by r.created_at desc limit 15`,
    db()`
      select count(*)::int as n, count(*) filter (where status = 'error')::int as err,
             coalesce(avg(queue_ms) filter (where queue_ms > 0), 0)::float8 as avg_queue
      from requests where created_at > now() - interval '5 minutes'`,
    // Boştayken de sınırı tanımlı modeller görünsün
    db()`
      select m.id, coalesce(m.display_name, m.name) as name, p.name as provider, m.max_concurrency as limit
      from models m join providers p on p.id = m.provider_id
      where m.is_enabled and p.is_enabled and m.max_concurrency > 0 order by p.name, m.name`,
    db()`
      select lane,
             count(*) filter (where status = 'running')::int as running,
             count(*) filter (where status = 'queued' and run_after <= now())::int as ready,
             count(*) filter (where status = 'queued' and run_after > now())::int as delayed,
             coalesce(extract(epoch from now() - min(created_at) filter (where status = 'queued' and run_after <= now())) * 1000, 0)::float8 as oldest_ms
      from job_tasks where status in ('queued','running') group by lane`,
    db()`select job_ai_concurrency, job_translate_concurrency from settings limit 1`,
    engineStatuses().catch(() => []),
  ]);
  const lane = (l: string, limit: number) => {
    const r = jobLanes.find((x) => x.lane === l);
    return { running: (r?.running as number) ?? 0, ready: (r?.ready as number) ?? 0, delayed: (r?.delayed as number) ?? 0, oldest_ms: (r?.oldest_ms as number) ?? 0, limit };
  };
  const jobs = { ai: lane("ai", (settings?.job_ai_concurrency as number) ?? 0), translate: lane("translate", (settings?.job_translate_concurrency as number) ?? 0) };
  return NextResponse.json({ ...live, recent, last5: minute, configured, jobs, engines }, { headers: { "cache-control": "no-store" } });
}
