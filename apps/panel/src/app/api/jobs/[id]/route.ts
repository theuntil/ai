import { NextResponse } from "next/server";
import { currentUser } from "@/lib/server/auth";
import { db } from "@/lib/server/db";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const u = await currentUser();
  if (!u) return NextResponse.json({ error: "Yetkisiz" }, { status: 401 });
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Geçersiz kimlik" }, { status: 400 });
  const sql = db();
  const [j] = await sql`
    select j.id, j.external_id, j.status, j.priority, j.input, j.result, j.error, j.created_at, j.updated_at, j.finished_at,
           j.callback_url, j.callback_status, j.callback_attempts, j.callback_error,
           pl.name as pipeline_name, pl.slug as pipeline_slug, pl.id as pipeline_id, pl.callback_url as pipeline_callback,
           pr.name as project_name, k.name as key_name
    from jobs j
    left join pipelines pl on pl.id = j.pipeline_id
    left join projects pr on pr.id = j.project_id
    left join api_keys k on k.id = j.api_key_id
    where j.id = ${id}`;
  if (!j) return NextResponse.json({ error: "İş bulunamadı (saklama süresi dolmuş olabilir)" }, { status: 404 });
  const tasks = await sql`
    select t.id, t.step_key, t.lang, t.kind, t.status, t.attempts, t.max_attempts, t.error, t.error_code, t.engine, t.ms,
           t.run_after, t.created_at, t.finished_at, s.name as step_name, s.position
    from job_tasks t
    left join pipeline_steps s on s.pipeline_id = ${j.pipeline_id as string} and s.key = t.step_key
    where t.job_id = ${id}
    order by coalesce(s.position, 999), t.step_key, t.lang`;
  // Girdi çok büyükse panelde kırp (gövde 256 KB'ye kadar olabilir)
  const input = j.input as Record<string, unknown> | null;
  const trimmed: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input ?? {})) trimmed[k] = typeof v === "string" && v.length > 4000 ? `${v.slice(0, 4000)}… (+${v.length - 4000} karakter)` : v;
  return NextResponse.json({ ...j, input: trimmed, tasks }, { headers: { "cache-control": "no-store" } });
}
