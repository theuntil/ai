/** İstemciye OpenAI biçiminde dönen hata */
export class GatewayError extends Error {
  public retryAfter?: number;
  constructor(
    public status: number,
    public code: string,
    message: string,
    public type = "invalid_request_error",
  ) {
    super(message);
  }
  toJSON() {
    return { error: { message: this.message, type: this.type, code: this.code, param: null } };
  }
}

/**
 * Sağlayıcı denemesinin hatası.
 * `fallback`: bir sonraki modele geçilsin mi? İstemcinin kendi isteği
 * bozuksa (ör. geçersiz mesaj) diğer modeller de aynı hatayı verir;
 * boşuna para harcamamak için zincir durur.
 */
export class UpstreamError extends Error {
  constructor(
    message: string,
    public code: string,
    public fallback: boolean,
    public status?: number,
  ) {
    super(message);
  }
}

const CONTENT_POLICY = /content[ _-]?(policy|filter|management)|safety system|flagged|refus/i;
const QUOTA = /insufficient_quota|exceeded your current quota|billing|credit balance/i;

/** Sağlayıcının HTTP hata yanıtını sınıflandır */
export function classifyHttpError(status: number, bodyText: string): UpstreamError {
  let message = bodyText.slice(0, 500);
  let upstreamCode = "";
  try {
    const j = JSON.parse(bodyText) as { error?: { message?: string; code?: string; type?: string } | string; message?: string };
    if (typeof j.error === "string") message = j.error;
    else if (j.error) {
      message = j.error.message ?? message;
      upstreamCode = String(j.error.code ?? j.error.type ?? "");
    } else if (j.message) message = j.message;
  } catch { /* düz metin */ }
  const text = `${upstreamCode} ${message}`;

  if (QUOTA.test(text)) return new UpstreamError(message, "provider_quota", true, status);
  if (CONTENT_POLICY.test(text)) return new UpstreamError(message, "content_policy", true, status);
  if (status === 401 || status === 403) return new UpstreamError(message, "provider_auth", true, status);
  if (status === 404) return new UpstreamError(message, "provider_model_not_found", true, status);
  if (status === 429) return new UpstreamError(message, "provider_rate_limit", true, status);
  if (status === 408 || status === 409 || status === 425 || status >= 500) {
    return new UpstreamError(message, `provider_http_${status}`, true, status);
  }
  // 400 / 413 / 422: istemcinin kendi isteği
  return new UpstreamError(message, upstreamCode || "invalid_request", false, status);
}

export function networkError(err: unknown, timedOut: boolean): UpstreamError {
  if (timedOut) return new UpstreamError("Sağlayıcı zaman aşımına uğradı", "provider_timeout", true);
  const e = err as { message?: string; cause?: { code?: string; message?: string } };
  const detail = e?.cause?.code ?? e?.cause?.message ?? e?.message ?? "bilinmeyen hata";
  return new UpstreamError(`Sağlayıcıya bağlanılamadı: ${detail}`, "provider_unreachable", true);
}
