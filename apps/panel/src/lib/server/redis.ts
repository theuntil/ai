import "server-only";
import { Redis } from "ioredis";
import { REDIS } from "@aip/core/keys";
import type { LiveSnapshot } from "@aip/core/types";
import { env } from "./env";

const g = globalThis as unknown as { __aipRedis?: Redis };

function redis(): Redis {
  if (!g.__aipRedis) {
    g.__aipRedis = new Redis(env.redisUrl, {
      connectionName: "panel",
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 3000,
      retryStrategy: (t) => Math.min(30_000, 500 * t),
    });
    g.__aipRedis.on("error", () => { /* geçide doğrudan bildirim yedeği var */ });
  }
  return g.__aipRedis;
}

/**
 * Geçide "ayarlar değişti" de. Redis yoksa geçidin iç ucunu doğrudan
 * çağır. İkisi de olmazsa geçit zaten 15 sn içinde kendisi tazeler —
 * bu yüzden hata kullanıcıya yansıtılmaz.
 */
export async function notifyGateway(what: string): Promise<void> {
  try {
    const r = redis();
    if (r.status === "ready") {
      await r.publish(REDIS.configChannel, what);
      return;
    }
  } catch { /* yedeğe düş */ }
  try {
    await fetch(`${env.gatewayInternalUrl}/internal/reload`, {
      method: "POST",
      headers: { "x-internal-token": env.internalToken },
      signal: AbortSignal.timeout(3000),
    });
  } catch { /* geçit kendisi tazeleyecek */ }
}

/** İşçileri uyandır (panelden "tekrar dene" sonrası beklemesinler) */
export async function notifyJobs(): Promise<void> {
  try {
    const r = redis();
    if (r.status === "ready") await r.publish(REDIS.jobsChannel, "panel");
  } catch { /* işçi zaten saniyede bir kontrol ediyor */ }
}

export async function readLive(): Promise<{ ok: boolean; instances: LiveSnapshot[] }> {
  const r = redis();
  // İlk çağrıda bağlantı kuruluyor olabilir: kısa bir süre bekle
  for (let i = 0; i < 6 && r.status !== "ready"; i++) await new Promise((res) => setTimeout(res, 100));
  if ((r.status as string) !== "ready") return { ok: false, instances: [] };
  try {
    const keys: string[] = [];
    let cursor = "0";
    do {
      const [next, batch] = await r.scan(cursor, "MATCH", REDIS.livePattern, "COUNT", 100);
      cursor = next;
      keys.push(...batch);
    } while (cursor !== "0" && keys.length < 200);
    if (keys.length === 0) return { ok: true, instances: [] };
    const vals = await r.mget(...keys);
    const instances = vals.filter((v): v is string => !!v).map((v) => JSON.parse(v) as LiveSnapshot);
    return { ok: true, instances };
  } catch {
    return { ok: false, instances: [] };
  }
}
