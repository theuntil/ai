import { createHmac } from "node:crypto";
import type { Db } from "@aip/core/db";
import type { ConfigStore } from "../config.ts";
import { log } from "../log.ts";
import { jobView } from "./store.ts";

/** Başarısız gönderimden sonra bekleme: 1 dk, 5 dk, 30 dk, 2 sa, 6 sa … */
const BACKOFF_S = [60, 300, 1800, 7200, 21600, 43200, 86400];
const MAX_ATTEMPTS = 8; // toplam ~2 gün

/**
 * İş bitince projenin adresine sonucu POST eder.
 *
 * İmza: x-aip-signature: t=<unix>,v1=<hex(hmac_sha256(gizli, "<t>.<gövde>"))>
 * Alıcı imzayı doğrulayarak isteğin gerçekten bu geçitten geldiğinden emin olur.
 * 2xx dönmezse artan aralıklarla 8 kez (yaklaşık 2 gün boyunca) denenir;
 * sonra panelden (İşler › Webhook gönderilemedi) yeniden gönderilebilir.
 */
export class WebhookSender {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(private sql: Db, private config: ConfigStore) {}

  start(): void {
    this.timer = setInterval(() => void this.tick(), 5_000);
    this.timer.unref();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); }

  async tick(): Promise<number> {
    if (this.busy) return 0;
    this.busy = true;
    let sent = 0;
    try {
      // Gönderim sırasında başka örnek almasın diye zamanı ileri al (kira)
      const due = await this.sql`
        update jobs set callback_next_at = now() + interval '2 minutes'
        where id in (
          select id from jobs where callback_status = 'pending' and callback_next_at <= now()
          order by callback_next_at limit 20 for update skip locked)
        returning id, pipeline_id, callback_url, callback_attempts`;
      // Aynı anda gönder: yanıt vermeyen bir adres (15 sn zaman aşımı) diğerlerini bekletmesin
      const results = await Promise.allSettled(due.map((j) =>
        this.deliver(j.id as string, j.pipeline_id as string | null, j.callback_url as string | null, j.callback_attempts as number)));
      for (const r of results) {
        if (r.status === "fulfilled") sent++;
        else log.warn("Webhook kaydı güncellenemedi (2 dk sonra tekrar denenecek)", { err: r.reason });
      }
    } catch (err) {
      log.warn("Webhook turu başarısız", { err });
    } finally {
      this.busy = false;
    }
    return sent;
  }

  private async deliver(id: string, pipelineId: string | null, jobUrl: string | null, attempts: number): Promise<void> {
    const pl = pipelineId ? this.config.get().pipelines.get(pipelineId) : undefined;
    const url = jobUrl || pl?.callback_url;
    if (!url) {
      await this.sql`update jobs set callback_status = null, callback_next_at = null where id = ${id}`;
      return;
    }
    const view = await jobView(this.sql, id);
    const body = JSON.stringify({ event: "job.finished", job: view });
    const t = Math.floor(Date.now() / 1000);
    const headers: Record<string, string> = { "content-type": "application/json", "user-agent": "ai-panel-webhook/1" };
    if (pl?.callback_secret) {
      headers["x-aip-signature"] = `t=${t},v1=${createHmac("sha256", pl.callback_secret).update(`${t}.${body}`).digest("hex")}`;
    }
    let error: string | null = null;
    try {
      const res = await fetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(15_000), redirect: "error" });
      await res.body?.cancel().catch(() => {}); // yanıt gövdesi okunmaz; bağlantı hemen bırakılsın
      if (res.ok) {
        await this.sql`update jobs set callback_status = 'sent', callback_attempts = ${attempts + 1}, callback_next_at = null,
                         callback_error = null where id = ${id}`;
        return;
      }
      error = `HTTP ${res.status}`;
    } catch (e) {
      const c = (e as { cause?: { code?: string } }).cause?.code;
      error = c ?? (e as Error).message ?? "bağlantı hatası";
    }
    const n = attempts + 1;
    if (n >= MAX_ATTEMPTS) {
      await this.sql`update jobs set callback_status = 'failed', callback_attempts = ${n}, callback_next_at = null,
                       callback_error = ${error} where id = ${id}`;
      log.warn("Webhook gönderilemedi, vazgeçildi", { is: id, hata: error });
    } else {
      const wait = BACKOFF_S[Math.min(n - 1, BACKOFF_S.length - 1)]!;
      await this.sql`update jobs set callback_attempts = ${n}, callback_error = ${error},
                       callback_next_at = now() + make_interval(secs => ${wait}::int) where id = ${id}`;
    }
  }
}
