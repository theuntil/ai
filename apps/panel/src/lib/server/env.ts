import "server-only";

function req(key: string): string {
  const v = process.env[key]?.trim();
  if (!v) throw new Error(`Eksik ortam değişkeni: ${key}`);
  return v;
}

/** Ortam değişkenleri ilk kullanımda okunur (derleme sırasında değil) */
export const env = {
  get databaseUrl() { return req("DATABASE_URL"); },
  get redisUrl() { return process.env.REDIS_URL?.trim() || "redis://redis:6379"; },
  get masterKey() { return req("MASTER_KEY"); },
  get internalToken() { return req("INTERNAL_TOKEN"); },
  get gatewayInternalUrl() { return (process.env.GATEWAY_INTERNAL_URL?.trim() || "http://gateway:8080").replace(/\/+$/, ""); },
  /** Panelde gösterilecek, projelerin bağlanacağı genel adres */
  get gatewayPublicUrl() { return (process.env.GATEWAY_PUBLIC_URL?.trim() || "").replace(/\/+$/, ""); },
  get cookieSecure() { return process.env.COOKIE_SECURE?.trim() !== "false"; },
  get appName() { return process.env.APP_NAME?.trim() || "AI Panel"; },
};
