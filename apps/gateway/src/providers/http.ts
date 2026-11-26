import { classifyHttpError, networkError, UpstreamError } from "../errors.ts";

/**
 * Zaman aşımlı fetch. İstemci bağlantıyı kapatırsa (signal) sağlayıcı
 * isteği de iptal edilir: kimse beklemeyen yanıta para ödenmesin.
 *
 * Zaman aşımı yalnızca YANIT BAŞLIKLARI gelene kadar geçerlidir;
 * akışta zaman aşımı `idleMs` ile parça arası bekleme olarak ölçülür.
 */
export async function upstreamFetch(
  url: string, init: RequestInit, timeoutMs: number, signal: AbortSignal,
): Promise<{ res: Response; ctrl: AbortController }> {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; ctrl.abort(); }, timeoutMs);
  const onAbort = () => ctrl.abort();
  if (signal.aborted) ctrl.abort();
  else signal.addEventListener("abort", onAbort, { once: true });

  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: ctrl.signal, redirect: "error" });
  } catch (err) {
    clearTimeout(timer);
    signal.removeEventListener("abort", onAbort);
    if (signal.aborted) throw new UpstreamError("İstemci bağlantıyı kapattı", "client_closed", false, 499);
    throw networkError(err, timedOut);
  }
  clearTimeout(timer);
  // Akış sürerken istemci kapanırsa iptal etmeye devam et; akış bitince kaldırılır
  const cleanup = () => signal.removeEventListener("abort", onAbort);
  ctrl.signal.addEventListener("abort", cleanup, { once: true });

  if (!res.ok) {
    const text = await readLimited(res, 64 * 1024).catch(() => "");
    cleanup();
    throw classifyHttpError(res.status, text || res.statusText);
  }
  return { res, ctrl };
}

export async function readLimited(res: Response, max: number): Promise<string> {
  if (!res.body) return "";
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let out = "";
  try {
    while (out.length < max) {
      const { value, done } = await reader.read();
      if (done) break;
      out += dec.decode(value, { stream: true });
    }
  } finally {
    try { await reader.cancel(); } catch { /* yok say */ }
  }
  return out.slice(0, max);
}

/** Yanıt JSON'unu oku; sağlayıcı bozuk JSON dönerse yedeğe geçilebilir */
export async function readJson(res: Response, maxBytes = 32 * 1024 * 1024): Promise<Record<string, unknown>> {
  const text = await readLimited(res, maxBytes);
  try {
    const j = JSON.parse(text);
    if (!j || typeof j !== "object") throw new Error("nesne değil");
    return j as Record<string, unknown>;
  } catch {
    throw new UpstreamError(`Sağlayıcı geçersiz JSON döndü: ${text.slice(0, 200)}`, "provider_bad_response", true);
  }
}

/** Akışta parçalar arası en fazla bekleme */
export async function withIdleTimeout<T>(p: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  try {
    return await Promise.race([
      p,
      new Promise<never>((_, rej) => {
        timer = setTimeout(() => {
          onTimeout();
          rej(new UpstreamError("Sağlayıcı akışı yanıt vermeyi bıraktı", "provider_stream_stalled", true));
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, "") + path;
}
