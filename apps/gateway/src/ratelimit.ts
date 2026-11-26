import type { Redis } from "ioredis";
import { REDIS } from "@aip/core/keys";
import { redisReady } from "./redis.ts";
import { warnThrottled } from "./log.ts";

/**
 * Dakikalık istek sınırı (sabit pencere).
 * Redis'te tutulur: birden fazla geçit örneği çalışsa da sınır ortak.
 * Redis erişilemezse istek GEÇİRİLİR (fail-open): hız sınırı için
 * tüm trafiği durdurmak, aşılmasından daha kötüdür.
 */
export async function checkRate(
  redis: Redis, scope: "key" | "project" | "authfail", id: string, limit: number | null,
): Promise<{ allowed: boolean; retryAfterSec: number }> {
  if (!limit || limit <= 0) return { allowed: true, retryAfterSec: 0 };
  if (!redisReady(redis)) return { allowed: true, retryAfterSec: 0 };
  const now = Date.now();
  const minute = Math.floor(now / 60_000);
  const k = REDIS.rate(scope, id, minute);
  try {
    const res = await redis.multi().incr(k).expire(k, 120).exec();
    const count = Number(res?.[0]?.[1] ?? 0);
    if (count > limit) {
      return { allowed: false, retryAfterSec: Math.max(1, Math.ceil(((minute + 1) * 60_000 - now) / 1000)) };
    }
    return { allowed: true, retryAfterSec: 0 };
  } catch (err) {
    warnThrottled("ratelimit", "Hız sınırı kontrol edilemedi, istek geçirildi", { err });
    return { allowed: true, retryAfterSec: 0 };
  }
}

/**
 * Hatalı anahtar deneme koruması: bir IP dakikada çok fazla geçersiz
 * anahtar denerse, veritabanına hiç gitmeden reddedilir.
 */
const AUTH_FAIL_LIMIT = 60;

export async function authBlocked(redis: Redis, ip: string | null): Promise<boolean> {
  if (!ip || !redisReady(redis)) return false;
  try {
    const v = await redis.get(REDIS.rate("authfail", ip, Math.floor(Date.now() / 60_000)));
    return Number(v ?? 0) >= AUTH_FAIL_LIMIT;
  } catch { return false; }
}

export async function noteAuthFailure(redis: Redis, ip: string | null): Promise<void> {
  if (!ip || !redisReady(redis)) return;
  await checkRate(redis, "authfail", ip, AUTH_FAIL_LIMIT).catch(() => {});
}
