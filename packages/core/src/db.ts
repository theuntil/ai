import postgres, { type Sql } from "postgres";

export type Db = Sql<{ numeric: number; bigint: number }>;

/**
 * Postgres bağlantı havuzu.
 *
 * - numeric ve bigint değerleri JavaScript sayısına çevrilir. Maliyet
 *   ve token sayıları 2^53'e hiçbir zaman yaklaşmaz; string olarak
 *   dönmeleri her yerde Number() çağırmayı gerektirirdi.
 * - Bağlantılar boşta kalınca kapanır, ömürleri sınırlıdır: yıllarca
 *   açık kalan bağlantılar Postgres tarafında bellek biriktirir.
 */
export function createDb(url: string, opts: { max?: number; app?: string } = {}): Db {
  return postgres(url, {
    max: opts.max ?? 10,
    idle_timeout: 30,
    max_lifetime: 60 * 30,
    connect_timeout: 10,
    prepare: true,
    onnotice: () => {},
    connection: { application_name: opts.app ?? "ai-panel" },
    types: {
      numeric: {
        to: 1700,
        from: [1700],
        serialize: (x: unknown) => String(x),
        parse: (x: string) => Number(x),
      },
      bigint: {
        to: 20,
        from: [20],
        serialize: (x: unknown) => String(x),
        parse: (x: string) => Number(x),
      },
    },
  });
}
