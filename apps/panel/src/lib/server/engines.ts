import "server-only";
import { decryptSecret } from "@aip/core/crypto";
import { db } from "./db";
import { env } from "./env";

export interface EngineStatus {
  id: string;
  name: string;
  enabled: boolean;
  /** ready | downloading | loading | starting | error | down (ulaşılamıyor) | off (panelden kapalı) */
  status: string;
  detail: string | null;
  model: string | null;
  waiting: number;
  tokensPerSec: number | null;
  busyRatio: number | null;
  errors: number;
  lastError: string | null;
}

const TTL_MS = 5_000;
let cache: { at: number; data: EngineStatus[] } | null = null;
let inflight: Promise<EngineStatus[]> | null = null;

/**
 * Çeviri motorlarının anlık durumu (panelde rozet ve kuyruk sayfası için).
 * Motor yanıt vermezse "down" döner; sayfa hiçbir zaman beklemez (2 sn zaman aşımı, 5 sn önbellek).
 */
export async function engineStatuses(): Promise<EngineStatus[]> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.data;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const rows = await db()`select id, name, base_url, api_key_enc, extra_headers, is_enabled from providers where kind = 'translator' order by name`;
      const data = await Promise.all(rows.map(async (p): Promise<EngineStatus> => {
        const base: EngineStatus = {
          id: p.id as string, name: p.name as string, enabled: p.is_enabled as boolean, status: "off", detail: null, model: null,
          waiting: 0, tokensPerSec: null, busyRatio: null, errors: 0, lastError: null,
        };
        if (!p.is_enabled) return base;
        const headers: Record<string, string> = { ...((p.extra_headers ?? {}) as Record<string, string>) };
        if (p.api_key_enc) {
          try { headers.authorization = `Bearer ${decryptSecret(p.api_key_enc as string, env.masterKey)}`; } catch { /* anahtar çözülemedi */ }
        }
        try {
          const res = await fetch(`${String(p.base_url).replace(/\/+$/, "")}/health`, { headers, signal: AbortSignal.timeout(2_000), cache: "no-store" });
          const h = (await res.json()) as Record<string, unknown>;
          return {
            ...base,
            status: String(h.status ?? (res.ok ? "ready" : "error")),
            detail: (h.detail as string) ?? null,
            model: (h.model as string) ?? null,
            waiting: Number(h.waiting ?? 0) || 0,
            tokensPerSec: h.tokens_out_per_s == null ? null : Number(h.tokens_out_per_s),
            busyRatio: h.busy_ratio == null ? null : Number(h.busy_ratio),
            errors: Number(h.errors ?? 0) || 0,
            lastError: (h.last_error as string) ?? null,
          };
        } catch (e) {
          return { ...base, status: "down", detail: (e as Error).name === "TimeoutError" ? "2 sn içinde yanıt vermedi" : "Bağlanılamadı" };
        }
      }));
      cache = { at: Date.now(), data };
      return data;
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}
