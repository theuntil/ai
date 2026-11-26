import "server-only";
import { createDb, type Db } from "@aip/core/db";
import { env } from "./env";

const g = globalThis as unknown as { __aipDb?: Db };

/** Tek bağlantı havuzu (geliştirmede sıcak yeniden yüklemede çoğalmasın) */
export function db(): Db {
  if (!g.__aipDb) g.__aipDb = createDb(env.databaseUrl, { max: 8, app: "panel" });
  return g.__aipDb;
}

/** Postgres benzersizlik ihlali mi? (ör. aynı isimde proje) */
export function isUniqueViolation(err: unknown): boolean {
  return (err as { code?: string })?.code === "23505";
}
export function isFkViolation(err: unknown): boolean {
  return (err as { code?: string })?.code === "23503";
}
