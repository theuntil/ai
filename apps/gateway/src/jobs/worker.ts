import { randomBytes } from "node:crypto";
import type { Db } from "@aip/core/db";
import type { AiJsonConfig, TranslateConfig } from "@aip/core/pipeline";
import type { ChatService } from "../chat.ts";
import type { ConfigStore } from "../config.ts";
import type { RequestSink } from "../sink.ts";
import type { SpendTracker } from "../budget.ts";
import { log } from "../log.ts";
import { sleep } from "../util.ts";
import { finishTask, type TaskRow } from "./store.ts";
import { runAiStep, runTranslateStep, TaskError, type TaskOutput } from "./execute.ts";

type Lane = "ai" | "translate";

/** Görevin kilit süresi; çalışırken düzenli olarak uzatılır */
const LEASE_MS: Record<Lane, number> = { ai: 4 * 60_000, translate: 20 * 60_000 };
const HEARTBEAT_MS = 30_000;
const POLL_MS = 1_000;
/** Tekrar denemeler arası bekleme (deneme sayısına göre) */
const BACKOFF_MS = [10_000, 60_000, 5 * 60_000, 15 * 60_000];
/** Testlerde beklemeleri kısaltmak için (üretimde 1) */
const scale = () => Number(process.env.AIP_BACKOFF_SCALE ?? 1) || 1;

/**
 * İş kuyruğu işçisi.
 *
 * İki şerit: "ai" (değerlendirme, özet) ve "translate" (çeviri motoru).
 * Her şeridin eşzamanlılığı panelden ayarlanır; çeviri motoru ağır
 * olduğu için varsayılan 1'dir.
 *
 * Görev alma `FOR UPDATE SKIP LOCKED` ile yapılır: birden fazla geçit
 * çalışsa da bir görev asla iki kez alınmaz. Her görevin bir kilit
 * süresi vardır; işçi çökerse süre dolunca görev başka işçiye geçer.
 */
export class JobWorker {
  private active: Record<Lane, number> = { ai: 0, translate: 0 };
  private running = new Map<string, AbortController>();
  private timer: NodeJS.Timeout | null = null;
  private reaper: NodeJS.Timeout | null = null;
  private stopping = false;
  private ticking = false;
  private retick = false;
  private lastTickError = 0;
  /** Bu sürecin kimliği: aynı INSTANCE_ID ile birden fazla kopya çalışsa da görevler karışmaz */
  private instance: string;

  constructor(
    private sql: Db,
    private d: { chat: ChatService; config: ConfigStore; sink: RequestSink; spend: SpendTracker },
    instance: string,
  ) {
    this.instance = `${instance}:${randomBytes(4).toString("hex")}`;
  }

  start(): void {
    this.timer = setInterval(() => this.wake(), POLL_MS);
    this.timer.unref();
    this.reaper = setInterval(() => void this.reap(), 30_000);
    this.reaper.unref();
    void this.reap();
  }

  /** Yeni iş geldiğinde ya da bir görev bitince hemen kontrol et */
  wake(): void {
    if (this.stopping) return;
    if (this.ticking) { this.retick = true; return; }
    this.ticking = true;
    this.tick().catch((err) => {
      // Veritabanı kısa süre erişilemezse saniyede bir hata yazmasın: dakikada bir
      if (Date.now() - this.lastTickError > 60_000) { this.lastTickError = Date.now(); log.error("İşçi turu başarısız (veritabanı?)", { err }); }
    }).finally(() => {
      this.ticking = false;
      if (this.retick) { this.retick = false; setImmediate(() => this.wake()); }
    });
  }

  inFlight(): number { return this.active.ai + this.active.translate; }

  async stop(waitMs: number): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    if (this.reaper) clearInterval(this.reaper);
    const end = Date.now() + waitMs;
    while (this.inFlight() > 0 && Date.now() < end) await sleep(200);
    // Bitmeyenleri bırak: kilitleri hemen açılsın, deneme hakkı yanmasın
    for (const c of this.running.values()) c.abort();
    await this.sql`
      update job_tasks set status = 'queued', locked_by = null, locked_until = null,
        attempts = greatest(attempts - 1, 0), run_after = now()
      where status = 'running' and locked_by = ${this.instance}`.catch(() => {});
  }

  private async tick(): Promise<void> {
    let snap;
    try { snap = this.d.config.get(); } catch { return; }
    if (!snap.settings.gateway_enabled) return;
    const limits: Record<Lane, number> = {
      ai: snap.settings.job_ai_concurrency,
      translate: snap.settings.job_translate_concurrency,
    };
    for (const lane of ["ai", "translate"] as Lane[]) {
      const free = limits[lane] - this.active[lane];
      if (free <= 0) continue;
      const tasks = await this.claim(lane, free);
      for (const t of tasks) {
        this.active[lane]++;
        this.run(t)
          .catch((err) => log.error("Görev sonucu kaydedilemedi; kilit süresi dolunca yeniden sıraya alınacak", { err, gorev: t.id }))
          .finally(() => { this.active[lane]--; this.wake(); });
      }
    }
  }

  private async claim(lane: Lane, n: number): Promise<TaskRow[]> {
    const lease = LEASE_MS[lane];
    const rows = await this.sql`
      update job_tasks t set status = 'running', locked_by = ${this.instance},
        locked_until = now() + make_interval(secs => ${lease / 1000}::int),
        attempts = t.attempts + 1, started_at = coalesce(t.started_at, now())
      where t.id in (
        select x.id from job_tasks x
        join jobs j on j.id = x.job_id
        join projects p on p.id = j.project_id
        left join pipelines pl on pl.id = j.pipeline_id
        where x.lane = ${lane} and x.status = 'queued' and x.run_after <= now()
          and p.is_enabled and coalesce(pl.is_enabled, true) and j.status <> 'canceled'
        order by x.priority desc, x.created_at
        limit ${n}
        for update of x skip locked
      )
      returning t.id, t.job_id, t.step_key, t.kind, t.lane, t.lang, t.status, t.priority, t.attempts, t.max_attempts`;
    if (rows.length > 0) {
      const jobIds = [...new Set(rows.map((r) => r.job_id as string))];
      await this.sql`update jobs set status = 'running', updated_at = now() where id = any(${jobIds}::uuid[]) and status = 'queued'`;
    }
    return rows as unknown as TaskRow[];
  }

  private async run(t: TaskRow): Promise<void> {
    const ctrl = new AbortController();
    this.running.set(t.id, ctrl);
    const lane = t.lane;
    const hb = setInterval(() => {
      this.sql`update job_tasks set locked_until = now() + make_interval(secs => ${LEASE_MS[lane] / 1000}::int)
               where id = ${t.id} and locked_by = ${this.instance} and status = 'running'`.catch(() => {});
    }, HEARTBEAT_MS);
    const t0 = Date.now();
    let pipeline = null;
    try {
      const [job] = await this.sql`select project_id, pipeline_id, input, status from jobs where id = ${t.job_id}`;
      if (!job) return;
      const snap = this.d.config.get();
      pipeline = job.pipeline_id ? snap.pipelines.get(job.pipeline_id as string) ?? null : null;
      if (job.status === "canceled") {
        await finishTask(this.sql, { taskId: t.id, status: "canceled", error: "İş iptal edildi", pipeline, owner: this.instance });
        return;
      }
      // Adımın güncel hali veritabanından (panelde az önce yapılan değişiklik bellek kopyasına henüz ulaşmamış olabilir)
      const [dbStep] = job.pipeline_id
        ? await this.sql`select key, kind, is_enabled, config from pipeline_steps where pipeline_id = ${job.pipeline_id as string} and key = ${t.step_key}`
        : [];
      const step = dbStep
        ? { key: dbStep.key as string, kind: dbStep.kind as string, is_enabled: dbStep.is_enabled as boolean, config: dbStep.config as AiJsonConfig | TranslateConfig }
        : null;
      const project = snap.projects.get(job.project_id as string);
      if (!step || !project) {
        await finishTask(this.sql, { taskId: t.id, status: "failed", error: "Adım veya proje artık yok", errorCode: "step_missing", pipeline, owner: this.instance });
        return;
      }
      if (!step.is_enabled) {
        // İş kurulduktan sonra panelden kapatıldı
        await finishTask(this.sql, { taskId: t.id, status: "skipped", error: "Adım panelden kapatıldı", pipeline, owner: this.instance });
        return;
      }

      const input = job.input as Record<string, unknown>;
      let out: TaskOutput;
      if (t.kind === "ai_json") out = await runAiStep(this.d, project, step.config as AiJsonConfig, input, ctrl.signal);
      else out = await runTranslateStep(this.d, project, step.config as TranslateConfig, input, t.lang, t.attempts, t.max_attempts, ctrl.signal);

      await finishTask(this.sql, {
        taskId: t.id, status: "done", result: out.result, publicResult: out.publicResult,
        engine: out.engine, ms: Date.now() - t0, pipeline, owner: this.instance, error: out.note ?? null,
      });
    } catch (err) {
      if (this.stopping && ctrl.signal.aborted) return; // stop() sıraya geri koyar
      const te = err instanceof TaskError ? err : new TaskError((err as Error)?.message ?? String(err), "internal_error", true);
      if (!(err instanceof TaskError)) log.error("Görev beklenmeyen hata verdi", { err, gorev: t.id });
      const canRetry = te.retry && (te.noCharge || t.attempts < t.max_attempts);
      if (canRetry) {
        const delay = (te.delayMs ?? BACKOFF_MS[Math.min(t.attempts - 1, BACKOFF_MS.length - 1)]!) * scale();
        await this.sql`update job_tasks set status = 'queued', locked_by = null, locked_until = null,
                         attempts = ${te.noCharge ? this.sql`greatest(attempts - 1, 0)` : this.sql`attempts`},
                         run_after = now() + make_interval(secs => ${delay / 1000}::double precision),
                         error = ${te.message.slice(0, 1000)}, error_code = ${te.code}
                       where id = ${t.id} and status = 'running' and locked_by = ${this.instance}`;
        log.warn("Görev tekrar denenecek", { gorev: t.step_key, dil: t.lang || undefined, deneme: t.attempts, kod: te.code, saniye: Math.ceil(delay / 1000) });
      } else {
        await finishTask(this.sql, {
          taskId: t.id, status: "failed", error: te.message.slice(0, 1000), errorCode: te.code, ms: Date.now() - t0, pipeline,
          owner: this.instance,
        });
        log.warn("Görev başarısız", { gorev: t.step_key, dil: t.lang || undefined, kod: te.code, hata: te.message.slice(0, 200) });
      }
    } finally {
      clearInterval(hb);
      this.running.delete(t.id);
    }
  }

  /** Kilidi dolmuş (işçisi çökmüş) görevleri kurtar */
  async reap(): Promise<void> {
    try {
      const requeued = await this.sql`
        update job_tasks set status = 'queued', locked_by = null, locked_until = null, run_after = now(),
          error = 'İşçi yanıt vermedi, görev yeniden sıraya alındı', error_code = 'lease_expired'
        where status = 'running' and locked_until < now() and attempts < max_attempts
        returning id`;
      const dead = await this.sql`
        select t.id, j.pipeline_id from job_tasks t join jobs j on j.id = t.job_id
        where t.status = 'running' and t.locked_until < now() and t.attempts >= t.max_attempts`;
      for (const r of dead) {
        const pl = r.pipeline_id ? this.d.config.get().pipelines.get(r.pipeline_id as string) ?? null : null;
        await finishTask(this.sql, { taskId: r.id as string, status: "failed", error: "Görev zaman aşımına uğradı", errorCode: "lease_expired", pipeline: pl });
      }
      if (requeued.length + dead.length > 0) log.warn("Takılan görevler kurtarıldı", { yeniden: requeued.length, basarisiz: dead.length });
    } catch (err) {
      log.warn("Takılan görev kontrolü başarısız", { err });
    }
  }
}
