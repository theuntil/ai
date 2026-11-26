import type { Db } from "@aip/core/db";
import { dayInTz } from "@aip/core/time";
import { NIL_UUID, type AttemptLog, type RequestStatus } from "@aip/core/types";
import { log } from "./log.ts";

export interface RequestRecord {
  id: string;
  created_at: Date;
  source: "api" | "panel" | "job";
  project_id: string | null;
  project_name: string | null;
  api_key_id: string | null;
  route_alias: string | null;
  provider_id: string | null;
  model_id: string | null;
  provider_name: string | null;
  model_name: string | null;
  status: RequestStatus;
  http_status: number;
  error_code: string | null;
  error_message: string | null;
  attempts: AttemptLog[];
  fallback_used: boolean;
  stream: boolean;
  tokens_in: number;
  tokens_out: number;
  cost_usd: number;
  latency_ms: number;
  queue_ms: number;
  client_ip: string | null;
  body?: { request: unknown; response: unknown } | null;
}

const FLUSH_MS = 1000;
const BATCH = 250;
/** Veritabanı uzun süre erişilemezse bellekte tutulacak en fazla kayıt */
const MAX_BUFFER = 20_000;

/**
 * İstek kayıtlarını toplu yazar.
 *
 * Her isteği tek tek yazmak veritabanını boğar; kayıtlar bellekte
 * biriktirilip saniyede bir tek işlemde yazılır. Veritabanı kesilirse
 * kayıtlar bekletilir ve tekrar denenir; tampon dolarsa en eski
 * kayıtlar atılır (bellek asla sınırsız büyümez).
 */
export class RequestSink {
  private buf: RequestRecord[] = [];
  private timer: NodeJS.Timeout | null = null;
  private flushing: Promise<void> | null = null;
  private dropped = 0;
  private failures = 0;

  constructor(private sql: Db, private tz: () => string) {}

  start(): void {
    this.timer = setInterval(() => void this.flush(), FLUSH_MS);
    this.timer.unref();
  }

  push(r: RequestRecord): void {
    this.buf.push(r);
    if (this.buf.length > MAX_BUFFER) {
      const over = this.buf.length - MAX_BUFFER;
      this.buf.splice(0, over);
      this.dropped += over;
    }
    if (this.buf.length >= BATCH) void this.flush();
  }

  pending(): number { return this.buf.length; }

  async flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    if (this.buf.length === 0) return;
    this.flushing = this.doFlush().finally(() => { this.flushing = null; });
    return this.flushing;
  }

  /** Kapanışta: kalan her şeyi yazmayı dene */
  async drain(deadlineMs: number): Promise<void> {
    const end = Date.now() + deadlineMs;
    while (this.buf.length > 0 && Date.now() < end) {
      await this.flush();
      if (this.buf.length > 0) await new Promise((r) => setTimeout(r, 200));
    }
  }

  private async doFlush(): Promise<void> {
    while (this.buf.length > 0) {
      const batch = this.buf.slice(0, BATCH);
      try {
        await this.write(batch);
        this.buf.splice(0, batch.length);
        if (this.failures > 0) log.info("İstek kayıtları yeniden yazılabiliyor", { bekleyen: this.buf.length });
        this.failures = 0;
        if (this.dropped > 0) {
          log.error("Veritabanı erişilemezken bazı istek kayıtları atıldı", { adet: this.dropped });
          this.dropped = 0;
        }
      } catch (err) {
        this.failures++;
        if (this.failures === 1 || this.failures % 30 === 0) {
          log.error("İstek kayıtları yazılamadı, tekrar denenecek", { err, bekleyen: this.buf.length });
        }
        return;
      }
    }
  }

  private async write(batch: RequestRecord[]): Promise<void> {
    const tz = this.tz();
    const sql = this.sql;

    const rows = batch.map((r) => ({
      id: r.id,
      created_at: r.created_at,
      source: r.source,
      project_id: r.project_id,
      api_key_id: r.api_key_id,
      route_alias: r.route_alias,
      provider_id: r.provider_id,
      model_id: r.model_id,
      provider_name: r.provider_name,
      model_name: r.model_name,
      status: r.status,
      http_status: r.http_status,
      error_code: r.error_code,
      error_message: r.error_message ? r.error_message.slice(0, 2000) : null,
      // postgres v4: jsonb sütununa NESNE verilir (metin verilirse JSON string olarak saklanır)
      attempts: r.attempts as unknown as string,
      fallback_used: r.fallback_used,
      stream: r.stream,
      tokens_in: r.tokens_in,
      tokens_out: r.tokens_out,
      cost_usd: r.cost_usd,
      latency_ms: r.latency_ms,
      queue_ms: r.queue_ms,
      client_ip: r.client_ip,
    }));

    const bodies = batch
      .filter((r) => r.body)
      .map((r) => ({
        request_id: r.id,
        created_at: r.created_at,
        request: (r.body!.request ?? null) as unknown as string,
        response: (r.body!.response ?? null) as unknown as string,
      }));

    // Günlük özet: aynı gün/proje/model için tek satıra topla
    const agg = new Map<string, {
      day: string; project_key: string; model_key: string; project_name: string | null; model_name: string | null;
      requests: number; success: number; errors: number; rejected: number;
      tokens_in: number; tokens_out: number; cost_usd: number; latency_sum: number;
    }>();
    for (const r of batch) {
      const day = dayInTz(r.created_at, tz);
      const pk = r.project_id ?? NIL_UUID;
      const mk = r.model_id ?? NIL_UUID;
      const k = `${day}|${pk}|${mk}`;
      const a = agg.get(k) ?? {
        day, project_key: pk, model_key: mk, project_name: r.project_name, model_name: r.model_name,
        requests: 0, success: 0, errors: 0, rejected: 0, tokens_in: 0, tokens_out: 0, cost_usd: 0, latency_sum: 0,
      };
      a.requests++;
      if (r.status === "success") a.success++;
      else if (r.status === "rejected") a.rejected++;
      else a.errors++;
      a.tokens_in += r.tokens_in;
      a.tokens_out += r.tokens_out;
      a.cost_usd += r.cost_usd;
      a.latency_sum += r.latency_ms;
      if (r.project_name) a.project_name = r.project_name;
      if (r.model_name) a.model_name = r.model_name;
      agg.set(k, a);
    }
    const usage = [...agg.values()];

    const keyIds = [...new Set(batch.map((r) => r.api_key_id).filter((x): x is string => !!x))];

    await sql.begin(async (tx) => {
      await tx`
        insert into requests ${tx(rows,
          "id", "created_at", "source", "project_id", "api_key_id", "route_alias", "provider_id", "model_id",
          "provider_name", "model_name", "status", "http_status", "error_code", "error_message", "attempts",
          "fallback_used", "stream", "tokens_in", "tokens_out", "cost_usd", "latency_ms", "queue_ms", "client_ip")}
        on conflict (id) do nothing`;
      if (bodies.length > 0) {
        await tx`
          insert into request_bodies ${tx(bodies, "request_id", "created_at", "request", "response")}
          on conflict (request_id) do nothing`;
      }
      for (const u of usage) {
        await tx`
          insert into usage_daily (day, project_key, model_key, project_name, model_name,
            requests, success, errors, rejected, tokens_in, tokens_out, cost_usd, latency_sum)
          values (${u.day}::date, ${u.project_key}::uuid, ${u.model_key}::uuid, ${u.project_name}, ${u.model_name},
            ${u.requests}, ${u.success}, ${u.errors}, ${u.rejected}, ${u.tokens_in}, ${u.tokens_out}, ${u.cost_usd}, ${u.latency_sum})
          on conflict (day, project_key, model_key) do update set
            requests    = usage_daily.requests + excluded.requests,
            success     = usage_daily.success + excluded.success,
            errors      = usage_daily.errors + excluded.errors,
            rejected    = usage_daily.rejected + excluded.rejected,
            tokens_in   = usage_daily.tokens_in + excluded.tokens_in,
            tokens_out  = usage_daily.tokens_out + excluded.tokens_out,
            cost_usd    = usage_daily.cost_usd + excluded.cost_usd,
            latency_sum = usage_daily.latency_sum + excluded.latency_sum,
            project_name = coalesce(excluded.project_name, usage_daily.project_name),
            model_name   = coalesce(excluded.model_name, usage_daily.model_name)`;
      }
      if (keyIds.length > 0) {
        await tx`
          update api_keys set last_used_at = now()
          where id = any(${keyIds}::uuid[])
            and (last_used_at is null or last_used_at < now() - interval '1 minute')`;
      }
    });
  }
}
