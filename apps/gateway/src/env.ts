import { assertMasterKey } from "@aip/core/crypto";

function req(key: string): string {
  const v = process.env[key]?.trim();
  if (!v) throw new Error(`Eksik ortam değişkeni: ${key}`);
  return v;
}
function opt(key: string, fallback = ""): string {
  return process.env[key]?.trim() || fallback;
}
function num(key: string, fallback: number): number {
  const raw = process.env[key]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`${key} sayı olmalı: ${raw}`);
  return n;
}

export interface Env {
  databaseUrl: string;
  redisUrl: string;
  masterKey: string;
  internalToken: string;
  port: number;
  instanceId: string;
  logLevel: "debug" | "info" | "warn" | "error";
  logFormat: "json" | "pretty";
  adminEmail: string;
  adminPassword: string;
  maxBodyBytes: number;
  trustProxy: boolean;
  dbPool: number;
}

export function loadEnv(): Env {
  const env: Env = {
    databaseUrl: req("DATABASE_URL"),
    redisUrl: opt("REDIS_URL", "redis://redis:6379"),
    masterKey: req("MASTER_KEY"),
    internalToken: req("INTERNAL_TOKEN"),
    port: num("PORT", 8080),
    instanceId: opt("INSTANCE_ID", `gw-${process.pid}`),
    logLevel: (opt("LOG_LEVEL", "info") as Env["logLevel"]),
    logFormat: opt("LOG_FORMAT", "json") === "pretty" ? "pretty" : "json",
    adminEmail: opt("ADMIN_EMAIL"),
    adminPassword: opt("ADMIN_PASSWORD"),
    maxBodyBytes: num("MAX_BODY_MB", 20) * 1024 * 1024,
    trustProxy: opt("TRUST_PROXY", "true") !== "false",
    dbPool: num("DB_POOL", 10),
  };
  assertMasterKey(env.masterKey);
  if (env.internalToken.length < 24) throw new Error("INTERNAL_TOKEN en az 24 karakter olmalı");
  return env;
}
