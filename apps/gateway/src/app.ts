import type { Server } from "node:http";
import { createDb, type Db } from "@aip/core/db";
import { bootstrapOwner, runMigrations } from "@aip/core/migrate";
import { REDIS } from "@aip/core/keys";
import type { Env } from "./env.ts";
import { configureLog, log } from "./log.ts";
import { ConfigStore } from "./config.ts";
import { createRedis } from "./redis.ts";
import { ConcurrencyLimiter } from "./limiter.ts";
import { RequestSink } from "./sink.ts";
import { SpendTracker } from "./budget.ts";
import { ChatService } from "./chat.ts";
import { Cleanup } from "./cleanup.ts";
import { createGatewayServer } from "./server.ts";
import { JobWorker } from "./jobs/worker.ts";
import { WebhookSender } from "./jobs/webhook.ts";
import { sleep } from "./util.ts";

export interface Gateway {
  server: Server;
  sql: Db;
  config: ConfigStore;
  sink: RequestSink;
  cleanup: Cleanup;
  limiter: ConcurrencyLimiter;
  worker: JobWorker;
  webhooks: WebhookSender;
  stop: (reason?: string) => Promise<void>;
}

/** Veritabanı hazır olana kadar bekle — çıkıp yeniden başlama döngüsüne girme */
async function waitForDb(sql: Db, isStopping: () => boolean): Promise<void> {
  for (let i = 0; !isStopping(); i++) {
    try { await sql`select 1`; if (i > 0) log.info("Veritabanına bağlanıldı"); return; }
    catch (err) {
      const wait = Math.min(30_000, 2000 * (i + 1));
      log.warn("Veritabanına bağlanılamıyor, tekrar denenecek", { saniye: wait / 1000, err });
      await sleep(wait);
    }
  }
}

export async function startGateway(env: Env): Promise<Gateway> {
  configureLog(env.logLevel, env.logFormat, env.instanceId);
  const startedAt = Date.now();
  let stopping = false;
  const isStopping = () => stopping;

  const sql = createDb(env.databaseUrl, { max: env.dbPool, app: `gateway:${env.instanceId}` });
  await waitForDb(sql, isStopping);

  const applied = await runMigrations(sql, (m) => log.info(m));
  if (applied.length) log.info("Veritabanı güncellendi", { surumler: applied });
  await bootstrapOwner(sql, env.adminEmail, env.adminPassword, (m) => log.warn(m));

  const config = new ConfigStore(sql, env.masterKey);
  let worker: JobWorker | null = null;
  while (true) {
    await config.reload();
    try { config.get(); break; } catch { await sleep(3000); }
  }

  const redis = createRedis(env.redisUrl, `gw:${env.instanceId}`);
  const sub = createRedis(env.redisUrl, `gw-sub:${env.instanceId}`);
  // Her bağlanışta (ilk açılış + kopma sonrası) aboneliği yenile.
  // Çevrimdışı kuyruk kapalı olduğu için bağlantıdan önce verilen
  // subscribe komutu sessizce düşerdi.
  const subscribe = () => {
    sub.subscribe(REDIS.configChannel, REDIS.jobsChannel).catch((err) => log.warn("Redis aboneliği başarısız", { err }));
    // Kopukken kaçan değişiklikler olabilir
    config.invalidateKeys();
    void config.reload();
  };
  sub.on("ready", subscribe);
  if (sub.status === "ready") subscribe();
  let debounce: NodeJS.Timeout | null = null;
  sub.on("message", (ch) => {
    if (ch === REDIS.jobsChannel) { worker?.wake(); return; }
    if (ch !== REDIS.configChannel) return;
    config.invalidateKeys();
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => void config.reload(), 150);
  });
  // Redis yeniden bağlanınca abonelik ioredis tarafından yenilenir

  const reloadTimer = setInterval(() => void config.reload(), 15_000);
  reloadTimer.unref();

  const tz = () => { try { return config.get().settings.timezone; } catch { return "Europe/Istanbul"; } };
  const limiter = new ConcurrencyLimiter();
  const sink = new RequestSink(sql, tz);
  sink.start();
  const spend = new SpendTracker(sql, tz);
  spend.start();
  const chat = new ChatService({ config, limiter, sink, spend, redis });
  const cleanup = new Cleanup(sql, config);
  cleanup.start();
  worker = new JobWorker(sql, { chat, config, sink, spend }, env.instanceId);
  worker.start();
  const webhooks = new WebhookSender(sql, config);
  webhooks.start();
  const jobWorker = worker;
  // Başka örnek iş bıraktıysa (ya da panel "tekrar dene" dediyse) uyan
  const wakeJobs = () => {
    jobWorker.wake();
    if (redis.status === "ready") redis.publish(REDIS.jobsChannel, "1").catch(() => {});
  };

  // Canlı kuyruk görüntüsü (panel "Kuyruk" sayfası)
  const liveTimer = setInterval(() => {
    if (redis.status !== "ready") return;
    const snap = limiter.snapshot(env.instanceId, startedAt);
    redis.set(REDIS.liveKey(env.instanceId), JSON.stringify(snap), "EX", 10).catch(() => {});
  }, 2000);
  liveTimer.unref();

  const server = createGatewayServer({
    sql, redis, config, chat, sink, limiter,
    internalToken: env.internalToken, maxBodyBytes: env.maxBodyBytes, trustProxy: env.trustProxy,
    startedAt, isStopping, spend, wakeJobs,
  });
  await new Promise<void>((r) => server.listen(env.port, "0.0.0.0", r));
  log.info("Geçit dinliyor", { port: env.port });

  async function stop(reason = "stop"): Promise<void> {
    if (stopping) return;
    stopping = true;
    log.info("Kapanıyor", { sebep: reason, acik_istek: limiter.inFlight() });
    server.close();
    server.closeIdleConnections();
    // Süren istekleri (akışlar dahil) ve görevleri en fazla 30 sn bekle
    const stopWorker = jobWorker.stop(30_000);
    webhooks.stop();
    const end = Date.now() + 30_000;
    while (limiter.inFlight() > 0 && Date.now() < end) await sleep(250);
    await stopWorker;
    server.closeAllConnections();
    clearInterval(reloadTimer);
    clearInterval(liveTimer);
    cleanup.stop();
    spend.stop();
    await sink.drain(10_000);
    await redis.del(REDIS.liveKey(env.instanceId)).catch(() => {});
    redis.disconnect();
    sub.disconnect();
    await sql.end({ timeout: 5 });
    log.info("Temiz kapanış");
  }

  return { server, sql, config, sink, cleanup, limiter, worker: jobWorker, webhooks, stop };
}
