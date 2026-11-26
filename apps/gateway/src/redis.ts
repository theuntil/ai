import { Redis } from "ioredis";
import { log, warnThrottled } from "./log.ts";

/**
 * Redis yardımcı bir bileşendir: hız sınırı, canlı kuyruk görüntüsü
 * ve ayar değişikliği bildirimi. Redis çökerse geçit ÇALIŞMAYA DEVAM
 * eder (hız sınırı geçici olarak uygulanmaz, ayarlar 15 sn'de bir
 * veritabanından tazelenir).
 */
export function createRedis(url: string, name: string): Redis {
  const r = new Redis(url, {
    connectionName: name,
    lazyConnect: false,
    enableOfflineQueue: false,       // Redis yokken komutlar birikmesin, hemen hata dönsün
    maxRetriesPerRequest: 1,
    connectTimeout: 5000,
    retryStrategy: (times) => Math.min(30_000, 500 * times),
    reconnectOnError: () => true,
  });
  r.on("error", (err) => warnThrottled(`redis:${name}`, "Redis bağlantı sorunu (geçit çalışmaya devam ediyor)", { name, err }));
  r.on("ready", () => log.info("Redis bağlantısı hazır", { name }));
  return r;
}

export function redisReady(r: Redis): boolean {
  return r.status === "ready";
}
