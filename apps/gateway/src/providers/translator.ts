import type { ProviderRuntime } from "../config.ts";
import { UpstreamError, classifyHttpError } from "../errors.ts";
import { joinUrl, readJson, upstreamFetch } from "./http.ts";

/**
 * Çeviri motoru istemcisi (apps/translator servisi).
 *
 *   POST {base}/translate
 *   { texts: string[], source: "tr", target: "en", beam_size: 2 }
 *   → { translations: string[], model, tokens_in, tokens_out, ms }
 *
 * Motor yalnızca iç ağda çalışır; isteğe bağlı olarak bir erişim
 * anahtarı (sağlayıcının API anahtarı alanı) kabul eder.
 */
export interface EngineResult {
  translations: string[];
  model: string;
  tokensIn: number;
  tokensOut: number;
}

export async function engineTranslate(
  provider: ProviderRuntime, texts: string[], source: string, target: string, beamSize: number, signal: AbortSignal,
): Promise<EngineResult> {
  const headers: Record<string, string> = { "content-type": "application/json", ...provider.extra_headers };
  if (provider.apiKey) headers.authorization = `Bearer ${provider.apiKey}`;
  const { res } = await upstreamFetch(
    joinUrl(provider.base_url, "/translate"),
    { method: "POST", headers, body: JSON.stringify({ texts, source, target, beam_size: beamSize }) },
    provider.timeout_ms, signal,
  );
  const j = await readJson(res);
  const tr = j.translations;
  if (!Array.isArray(tr) || tr.length !== texts.length || tr.some((x) => typeof x !== "string")) {
    throw new UpstreamError("Çeviri motoru beklenmeyen yanıt döndürdü", "engine_bad_response", true);
  }
  return {
    translations: tr as string[],
    model: String(j.model ?? provider.name),
    tokensIn: Number(j.tokens_in ?? 0) || 0,
    tokensOut: Number(j.tokens_out ?? 0) || 0,
  };
}

export async function engineHealth(provider: ProviderRuntime, signal: AbortSignal): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = { ...provider.extra_headers };
  if (provider.apiKey) headers.authorization = `Bearer ${provider.apiKey}`;
  try {
    const { res } = await upstreamFetch(joinUrl(provider.base_url, "/health"), { headers }, 10_000, signal);
    return await readJson(res);
  } catch (err) {
    if (err instanceof UpstreamError) throw err;
    throw classifyHttpError(500, String(err));
  }
}
