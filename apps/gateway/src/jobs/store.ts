import type { Db } from "@aip/core/db";
import { evaluateCondition, type JobStatus, type PipelineStep, type StepCondition, type TaskStatus } from "@aip/core/pipeline";
import type { PipelineRuntime } from "../config.ts";

export interface TaskRow {
  id: string;
  job_id: string;
  step_key: string;
  kind: "ai_json" | "translate";
  lane: "ai" | "translate";
  lang: string;
  status: TaskStatus;
  priority: number;
  attempts: number;
  max_attempts: number;
}

export interface JobRow {
  id: string;
  project_id: string;
  pipeline_id: string | null;
  external_id: string | null;
  priority: number;
  status: JobStatus;
  input: Record<string, unknown>;
  result: Record<string, unknown>;
  callback_url: string | null;
}

/** Bir adım için oluşturulacak görevler (çeviri: dil başına bir görev) */
function tasksForStep(step: PipelineStep, dependsDisabled: boolean): Array<{ lang: string; status: TaskStatus; error: string | null }> {
  const langs = step.kind === "translate" ? ((step.config as { languages?: string[] }).languages ?? []) : [""];
  if (!step.is_enabled) return [{ lang: "", status: "skipped", error: "Adım panelden kapalı" }];
  if (step.condition && dependsDisabled) {
    return langs.map((lang) => ({ lang, status: "skipped" as TaskStatus, error: "Koşul adımı kapalı" }));
  }
  const status: TaskStatus = step.condition ? "waiting" : "queued";
  return langs.map((lang) => ({ lang, status, error: null }));
}

/**
 * Yeni iş + görevleri tek işlemde oluştur.
 * external_id daha önce kullanıldıysa mevcut iş döner (force ile yeniden kurulur).
 */
export async function createJob(sql: Db, p: {
  pipeline: PipelineRuntime;
  projectId: string;
  apiKeyId: string | null;
  externalId: string | null;
  priority: number;
  input: Record<string, unknown>;
  callbackUrl: string | null;
  force: boolean;
  /** Görev başına en fazla deneme (panel › Ayarlar) */
  maxAttempts: number;
}): Promise<{ id: string; existing: boolean; status: JobStatus }> {
  return await sql.begin(async (tx) => {
    let jobId: string | null = null;
    if (p.externalId) {
      const [ex] = await tx`select id, status from jobs where pipeline_id = ${p.pipeline.id} and external_id = ${p.externalId} for update`;
      if (ex && !p.force) return { id: ex.id as string, existing: true, status: ex.status as JobStatus };
      if (ex) {
        jobId = ex.id as string;
        await tx`delete from job_tasks where job_id = ${jobId}`;
        await tx`update jobs set status = 'queued', input = ${p.input as never}, result = '{}'::jsonb, error = null,
                   priority = ${p.priority}, callback_url = ${p.callbackUrl}, callback_status = null, callback_attempts = 0,
                   callback_next_at = null, callback_error = null, finished_at = null, updated_at = now()
                 where id = ${jobId}`;
      }
    }
    if (!jobId) {
      const [j] = await tx`
        insert into jobs (project_id, pipeline_id, api_key_id, external_id, priority, status, input, callback_url)
        values (${p.projectId}, ${p.pipeline.id}, ${p.apiKeyId}, ${p.externalId}, ${p.priority}, 'queued', ${p.input as never}, ${p.callbackUrl})
        returning id`;
      jobId = j!.id as string;
    }

    // Adımlar bellek kopyasından değil veritabanından okunur: panelde az önce açılan/kapanan adım
    // (yapılandırma yayını geçide ulaşmadan) gelen ilk işte de doğru uygulanır.
    const fresh = await tx`select id, key, name, kind, position, is_enabled, config, condition from pipeline_steps
                           where pipeline_id = ${p.pipeline.id} order by position, created_at`;
    const steps = (fresh.length > 0 ? fresh : p.pipeline.steps) as unknown as typeof p.pipeline.steps;
    const [cfg] = await tx`select job_max_attempts from settings limit 1`;
    const maxAttempts = Math.max(1, Math.min(10, Number(cfg?.job_max_attempts ?? p.maxAttempts) || p.maxAttempts));
    const byKey = new Map(steps.map((s) => [s.key, s]));
    const rows: Array<Record<string, unknown>> = [];
    for (const step of steps) {
      const dep = step.condition ? byKey.get(step.condition.step) : undefined;
      const dependsDisabled = !!step.condition && (!dep || !dep.is_enabled);
      for (const t of tasksForStep(step, dependsDisabled)) {
        rows.push({
          job_id: jobId, step_key: step.key, kind: step.kind, lane: step.kind === "translate" ? "translate" : "ai",
          lang: t.lang, status: t.status, priority: p.priority, error: t.error,
          max_attempts: maxAttempts,
          finished_at: t.status === "skipped" ? new Date() : null,
        });
      }
    }
    if (rows.length > 0) {
      await tx`insert into job_tasks ${tx(rows, "job_id", "step_key", "kind", "lane", "lang", "status", "priority", "error", "max_attempts", "finished_at")}`;
    }
    const status = await settleJob(tx as unknown as Db, jobId);
    return { id: jobId, existing: false, status };
  });
}

/**
 * Bir görev bitince: sonucu işe yaz, bu adıma bağlı bekleyen görevleri
 * koşula göre aç ya da atla, iş tamamlandıysa durumunu belirle.
 * İş satırı kilitlenir: aynı işin iki görevi aynı anda bitse de tutarlı kalır.
 */
export async function finishTask(sql: Db, p: {
  taskId: string;
  status: "done" | "failed" | "canceled" | "skipped";
  result?: Record<string, unknown> | null;
  publicResult?: unknown;
  error?: string | null;
  errorCode?: string | null;
  engine?: string | null;
  ms?: number | null;
  pipeline: PipelineRuntime | null;
  /**
   * Görevi çalıştıran işçi. Verilirse yalnızca görev hâlâ bu işçideyse yazılır:
   * kilidi dolup başka işçiye geçmiş bir görevin eski sonucu yenisinin üzerine yazılmaz.
   */
  owner?: string;
}): Promise<JobStatus | null> {
  return await sql.begin(async (tx) => {
    const [t] = await tx`select job_id, step_key, lang, status from job_tasks where id = ${p.taskId}`;
    if (!t) return null;
    const jobId = t.job_id as string;
    const [job] = await tx`select status, result from jobs where id = ${jobId} for update`;
    if (!job) return null;

    const upd = await tx`
      update job_tasks set status = ${p.status}, result = ${(p.result ?? null) as never}, error = ${p.error ?? null},
        error_code = ${p.errorCode ?? null}, engine = ${p.engine ?? null}, ms = ${p.ms ?? null},
        locked_by = null, locked_until = null, finished_at = now()
      where id = ${p.taskId} and status not in ('done','failed','skipped','canceled')
        ${p.owner ? tx`and status = 'running' and locked_by = ${p.owner}` : tx``}`;
    if (upd.count === 0) return null; // görev başka işçiye geçmiş ya da zaten bitmiş

    const stepKey = t.step_key as string;
    const lang = t.lang as string;
    if (p.status === "done" && p.publicResult !== undefined) {
      // result[step] (AI) ya da result[step][lang] (çeviri)
      if (lang) {
        await tx`update jobs set result = jsonb_set(
                   case when result ? ${stepKey} then result else result || jsonb_build_object(${stepKey}::text, '{}'::jsonb) end,
                   array[${stepKey}::text, ${lang}::text], ${p.publicResult as never}), updated_at = now()
                 where id = ${jobId}`;
      } else {
        await tx`update jobs set result = result || jsonb_build_object(${stepKey}::text, ${p.publicResult as never}::jsonb), updated_at = now()
                 where id = ${jobId}`;
      }
    }

    // Bu adımın tüm görevleri bittiyse ona bağlı adımları çöz
    const [open] = await tx`select count(*)::int n from job_tasks where job_id = ${jobId} and step_key = ${stepKey}
                            and status not in ('done','failed','skipped','canceled')`;
    if ((open?.n ?? 0) === 0) {
      // Koşullar veritabanından: panelde az önce değişen eşik hemen geçerli olsun
      const condRows = await tx`select s.key, s.condition from pipeline_steps s join jobs j on j.pipeline_id = s.pipeline_id
                                where j.id = ${jobId} and s.condition is not null`;
      const conds: CondStep[] = condRows.map((r) => ({ key: r.key as string, condition: r.condition as StepCondition }));
      const [fresh] = await tx`select result from jobs where id = ${jobId}`;
      const stepResult = (fresh?.result as Record<string, unknown>)?.[stepKey];
      const [anyDone] = await tx`select count(*)::int n from job_tasks where job_id = ${jobId} and step_key = ${stepKey} and status = 'done'`;
      for (const st of conds) {
        if (st.condition.step !== stepKey) continue;
        let next: TaskStatus;
        let reason: string | null = null;
        if ((anyDone?.n ?? 0) === 0) { next = "skipped"; reason = `Koşul adımı (${stepKey}) sonuç üretmedi`; }
        else if (evaluateCondition(st.condition, stepResult)) next = "queued";
        else { next = "skipped"; reason = "Koşul sağlanmadı"; }
        await tx`update job_tasks set status = ${next}, error = ${reason},
                   finished_at = ${next === "skipped" ? new Date() : null}, run_after = now()
                 where job_id = ${jobId} and step_key = ${st.key} and status = 'waiting'`;
        // Zincirleme: atlanan adıma bağlı olanlar da atlanır
        if (next === "skipped") await skipDependents(tx as unknown as Db, jobId, st.key, conds);
      }
    }
    return await settleJob(tx as unknown as Db, jobId);
  });
}

interface CondStep { key: string; condition: StepCondition }

async function skipDependents(tx: Db, jobId: string, stepKey: string, conds: CondStep[], depth = 0): Promise<void> {
  if (depth > 10) return;
  for (const st of conds) {
    if (st.condition.step !== stepKey) continue;
    await tx`update job_tasks set status = 'skipped', error = ${`Bağlı olduğu adım (${stepKey}) atlandı`}, finished_at = now()
             where job_id = ${jobId} and step_key = ${st.key} and status = 'waiting'`;
    await skipDependents(tx, jobId, st.key, conds, depth + 1);
  }
}

/** Görevlerin durumuna göre işin durumunu güncelle; webhook gerekiyorsa sıraya koy */
export async function settleJob(tx: Db, jobId: string): Promise<JobStatus> {
  const rows = await tx`select status, count(*)::int n from job_tasks where job_id = ${jobId} group by status`;
  const c: Record<string, number> = {};
  for (const r of rows) c[r.status as string] = r.n as number;
  const total = Object.values(c).reduce((a, b) => a + b, 0);
  const open = (c.waiting ?? 0) + (c.queued ?? 0) + (c.running ?? 0);
  const [job] = await tx`select status, callback_url, pipeline_id from jobs where id = ${jobId}`;
  const cur = job?.status as JobStatus;
  if (cur === "canceled") return cur;

  let next: JobStatus;
  if (open > 0) {
    // Bir görev başladıysa ya da bittiyse iş "çalışıyor"; aksi halde sırada
    const started = (c.running ?? 0) + (c.done ?? 0) + (c.failed ?? 0) > 0;
    next = started || cur === "running" ? "running" : "queued";
  }
  else if (total === 0 || (c.failed ?? 0) === 0) next = "done";
  else if ((c.done ?? 0) > 0) next = "partial";
  else next = "failed";

  if (open > 0) {
    if (next !== cur) await tx`update jobs set status = ${next}, updated_at = now() where id = ${jobId}`;
    return next;
  }
  // Bitti
  const [pl] = job?.pipeline_id ? await tx`select callback_url from pipelines where id = ${job.pipeline_id}` : [undefined];
  const hasCallback = !!(job?.callback_url || pl?.callback_url);
  const [failMsg] = await tx`select string_agg(step_key || coalesce(nullif(':' || lang, ':'), '') || ' → ' || coalesce(error, 'hata'), '; ') as m
                             from job_tasks where job_id = ${jobId} and status = 'failed'`;
  await tx`update jobs set status = ${next}, finished_at = coalesce(finished_at, now()), updated_at = now(),
             error = ${(failMsg?.m as string | null) ?? null},
             callback_status = ${hasCallback ? "pending" : null}, callback_next_at = ${hasCallback ? new Date() : null},
             callback_attempts = 0, callback_error = null
           where id = ${jobId}`;
  return next;
}

/** API ve webhook için işin dışa açık görünümü */
export async function jobView(sql: Db, jobId: string): Promise<Record<string, unknown> | null> {
  const [j] = await sql`
    select j.id, j.external_id, j.status, j.priority, j.result, j.error, j.created_at, j.updated_at, j.finished_at,
           p.slug as pipeline
    from jobs j left join pipelines p on p.id = j.pipeline_id where j.id = ${jobId}`;
  if (!j) return null;
  const tasks = await sql`
    select step_key, lang, status, attempts, error, error_code, engine, ms, finished_at
    from job_tasks where job_id = ${jobId} order by created_at, step_key, lang`;
  const steps: Record<string, unknown> = {};
  for (const t of tasks) {
    const key = t.step_key as string;
    const entry = { status: t.status, attempts: t.attempts, error: t.error, error_code: t.error_code, engine: t.engine, ms: t.ms };
    if (t.lang) {
      const cur = (steps[key] as Record<string, unknown> | undefined) ?? {};
      cur[t.lang as string] = entry;
      steps[key] = cur;
    } else steps[key] = entry;
  }
  return {
    id: j.id, external_id: j.external_id, pipeline: j.pipeline, status: j.status, priority: j.priority,
    result: j.result, error: j.error, steps,
    created_at: j.created_at, updated_at: j.updated_at, finished_at: j.finished_at,
  };
}
