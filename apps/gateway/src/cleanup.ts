import type { Db } from "@aip/core/db";
import type { ConfigStore } from "./config.ts";
import { log } from "./log.ts";
import { sleep } from "./util.ts";

const BATCH = 5000;
const EVERY_MS = 30 * 60_000;
const LOCK_ID = 727_101_002;

/**
 * Bakım işi: veritabanının yıllar içinde şişmemesi için.
 *  - İstek gövdeleri  → ayarlardaki gün sayısından eski olanlar silinir
 *  - İstek kayıtları  → ayarlardaki gün sayısından eski olanlar silinir
 *  - İşler (haber metni + çeviriler) → iş saklama süresinden eski olanlar
 *  - Süresi dolmuş oturumlar
 *  - 2 yıldan eski denetim kayıtları
 *  Günlük istatistik özeti (usage_daily) HİÇ silinmez — çok küçüktür.
 *
 * Silme küçük partilerle ve aralarda nefes alarak yapılır; büyük tek
 * bir DELETE tabloyu kilitler ve canlı istekleri yavaşlatırdı.
 * Birden fazla geçit örneği varsa işi yalnızca biri yapar.
 */
export class Cleanup {
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;

  constructor(private sql: Db, private config: ConfigStore) {}

  start(): void {
    const first = setTimeout(() => void this.run(), 60_000);
    first.unref();
    this.timer = setInterval(() => void this.run(), EVERY_MS);
    this.timer.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
  }

  async run(): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    if (this.running) return out;
    this.running = true;
    const reserved = await this.sql.reserve().catch(() => null);
    if (!reserved) { this.running = false; return out; }
    try {
      const [lock] = await reserved`select pg_try_advisory_lock(${LOCK_ID}) as ok`;
      if (!lock?.ok) return out;
      try {
        const s = this.config.get().settings;
        out.bodies = await this.batchDelete(
          (n) => this.sql`
            delete from request_bodies where request_id in (
              select request_id from request_bodies
              where created_at < now() - make_interval(days => ${s.body_retention_days}::int)
              limit ${n})`);
        out.requests = await this.batchDelete(
          (n) => this.sql`
            delete from requests where id in (
              select id from requests
              where created_at < now() - make_interval(days => ${s.log_retention_days}::int)
              limit ${n})`);
        out.jobs = await this.batchDelete(
          (n) => this.sql`
            delete from jobs where id in (
              select id from jobs
              where created_at < now() - make_interval(days => ${s.job_retention_days}::int)
              limit ${n})`);
        out.sessions = (await this.sql`delete from sessions where expires_at < now()`).count;
        out.audit = await this.batchDelete(
          (n) => this.sql`
            delete from audit_log where id in (
              select id from audit_log where created_at < now() - interval '730 days' limit ${n})`);
        const total = Object.values(out).reduce((a, b) => a + b, 0);
        if (total > 0) log.info("Bakım: eski kayıtlar temizlendi", out);
      } finally {
        await reserved`select pg_advisory_unlock(${LOCK_ID})`.catch(() => {});
      }
    } catch (err) {
      log.error("Bakım işi başarısız (bir sonraki turda tekrar denenecek)", { err });
    } finally {
      reserved.release();
      this.running = false;
    }
    return out;
  }

  private async batchDelete(q: (n: number) => Promise<{ count: number }>): Promise<number> {
    let total = 0;
    for (let i = 0; i < 10_000 && !this.stopped; i++) {
      const r = await q(BATCH);
      total += r.count;
      if (r.count < BATCH) break;
      await sleep(200);
    }
    return total;
  }
}
