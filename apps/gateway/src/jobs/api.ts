import { randomUUID } from "node:crypto";
import type { Db } from "@aip/core/db";
import { LANG_RE } from "@aip/core/pipeline";
import type { ApiKeyRow } from "@aip/core/types";
import type { ConfigStore, ProjectRuntime } from "../config.ts";
import type { RequestSink } from "../sink.ts";
import type { SpendTracker } from "../budget.ts";
import { GatewayError, UpstreamError } from "../errors.ts";
import { engineTranslate } from "../providers/translator.ts";
import { costOf } from "../chat.ts";
import { createJob, jobView } from "./store.ts";

const MAX_INPUT_BYTES = 256 * 1024;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function checkProject(config: ConfigStore, project: ProjectRuntime): void {
  const s = config.get().settings;
  if (!s.gateway_enabled) throw new GatewayError(503, "gateway_disabled", "AI geçidi panelden geçici olarak kapatılmış", "server_error");
  if (!project.is_enabled) throw new GatewayError(403, "project_disabled", "Bu proje panelden kapatılmış", "permission_error");
}

/** POST /v1/jobs — habere (ya da herhangi bir içeriğe) iş bırak */
export async function createJobHandler(
  sql: Db, config: ConfigStore, project: ProjectRuntime, key: ApiKeyRow, body: Record<string, unknown>, wake: () => void,
): Promise<{ status: number; body: unknown }> {
  checkProject(config, project);
  const slug = typeof body.pipeline === "string" ? body.pipeline.trim().toLowerCase() : "";
  if (!slug) throw new GatewayError(400, "invalid_request", "'pipeline' (hat kısa adı) gerekli");
  const pl = config.get().pipelinesBySlug.get(`${project.id}:${slug}`);
  if (!pl) throw new GatewayError(404, "pipeline_not_found", `Bu projede '${slug.slice(0, 60)}' adında bir hat yok`);
  if (!pl.is_enabled) throw new GatewayError(503, "pipeline_disabled", `'${pl.slug}' hattı panelden kapatılmış`, "server_error");

  const input = body.input;
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new GatewayError(400, "invalid_request", "'input' bir nesne olmalı");
  if (Object.keys(input).length > 50) throw new GatewayError(400, "invalid_request", "'input' en fazla 50 alan içerebilir");
  if (Buffer.byteLength(JSON.stringify(input)) > MAX_INPUT_BYTES) throw new GatewayError(413, "payload_too_large", "'input' en fazla 256 KB olabilir");

  let externalId: string | null = null;
  if (body.external_id != null) {
    externalId = String(body.external_id).trim();
    if (!externalId || externalId.length > 200) throw new GatewayError(400, "invalid_request", "'external_id' 1–200 karakter olmalı");
  }
  let priority = pl.default_priority;
  if (body.priority != null) {
    const n = Number(body.priority);
    if (!Number.isInteger(n) || n < -100 || n > 100) throw new GatewayError(400, "invalid_request", "'priority' -100 ile 100 arasında tam sayı olmalı");
    priority = n;
  }
  let callbackUrl: string | null = null;
  if (body.callback_url != null && body.callback_url !== "") {
    let u: URL;
    try {
      u = new URL(String(body.callback_url));
      if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error();
    } catch { throw new GatewayError(400, "invalid_request", "'callback_url' geçerli bir adres olmalı"); }
    // Güvenlik: bir API anahtarı, geçidin iç ağdaki servislere (veritabanı, çeviri motoru…) istek
    // atmasını sağlayamasın. İş bazında adres yalnızca hattın panelde tanımlı webhook adresiyle
    // aynı kökende (şema + alan adı + port) olabilir.
    let allowed = false;
    try { allowed = !!pl.callback_url && new URL(pl.callback_url).origin === u.origin; } catch { allowed = false; }
    if (!allowed) {
      throw new GatewayError(400, "invalid_request",
        "'callback_url' yalnızca hattın panelde tanımlı webhook adresiyle aynı alan adında olabilir (Panel › İşlem hatları › Ayarlar)");
    }
    callbackUrl = u.toString();
  }

  const r = await createJob(sql, {
    pipeline: pl, projectId: project.id, apiKeyId: key.id, externalId, priority,
    input: input as Record<string, unknown>, callbackUrl, force: body.force === true,
    maxAttempts: config.get().settings.job_max_attempts ?? 5,
  });
  if (!r.existing) wake();
  return { status: r.existing ? 200 : 202, body: { id: r.id, status: r.status, existing: r.existing, external_id: externalId } };
}

async function ownJob(sql: Db, project: ProjectRuntime, id: string): Promise<void> {
  if (!UUID_RE.test(id)) throw new GatewayError(404, "job_not_found", "İş bulunamadı");
  const [j] = await sql`select project_id from jobs where id = ${id}`;
  if (!j || j.project_id !== project.id) throw new GatewayError(404, "job_not_found", "İş bulunamadı");
}

/** GET /v1/jobs/:id */
export async function getJobHandler(sql: Db, project: ProjectRuntime, id: string): Promise<unknown> {
  await ownJob(sql, project, id);
  return await jobView(sql, id);
}

/**
 * GET /v1/jobs?since=<imleç>&limit=100   — biten işler (eskiden yeniye)
 * GET /v1/jobs?external_id=123&pipeline=haber
 *
 * Webhook kullanmayan uygulamalar bu uçla düzenli aralıklarla sorar:
 * dönen `next` imleci bir sonraki sorguda `since` olarak verilir.
 */
function feedLagMs(): number {
  const v = Number(process.env.AIP_FEED_LAG_MS ?? 3000);
  return Number.isFinite(v) && v >= 0 ? v : 3000;
}

export async function listJobsHandler(sql: Db, config: ConfigStore, project: ProjectRuntime, q: URLSearchParams): Promise<unknown> {
  const ext = q.get("external_id");
  if (ext) {
    const slug = (q.get("pipeline") ?? "").toLowerCase();
    const pl = slug ? config.get().pipelinesBySlug.get(`${project.id}:${slug}`) : undefined;
    if (slug && !pl) throw new GatewayError(404, "pipeline_not_found", "Hat bulunamadı");
    const rows = await sql`select id from jobs where project_id = ${project.id} and external_id = ${ext}
                           ${pl ? sql`and pipeline_id = ${pl.id}` : sql``} order by created_at desc limit 5`;
    const data = [];
    for (const r of rows) data.push(await jobView(sql, r.id as string));
    return { object: "list", data };
  }

  const limit = Math.max(1, Math.min(200, Number(q.get("limit") ?? 100) || 100));
  let sinceAt = new Date(0).toISOString();
  let sinceId = "00000000-0000-0000-0000-000000000000";
  const since = q.get("since");
  if (since) {
    const [a, b] = since.split("|");
    if (!a || Number.isNaN(Date.parse(a))) throw new GatewayError(400, "invalid_request", "'since' imleci geçersiz");
    sinceAt = a;
    if (b && UUID_RE.test(b)) sinceId = b;
  }
  // İmleç milisaniye hassasiyetindedir; karşılaştırma da milisaniyeye yuvarlanmış zamanla yapılır
  // (aksi halde son iş her sorguda tekrar dönerdi). Son birkaç saniyede biten işler bir sonraki
  // sorguya bırakılır: eşzamanlı biten iki işin kaydı sırasız tamamlansa bile hiçbiri atlanmaz.
  const lagMs = feedLagMs();
  const rows = await sql`
    select id, date_trunc('milliseconds', finished_at) as fin from jobs
    where project_id = ${project.id} and finished_at is not null
      and finished_at < clock_timestamp() - make_interval(secs => ${lagMs / 1000})
      and (date_trunc('milliseconds', finished_at), id) > (${sinceAt}::timestamptz, ${sinceId}::uuid)
    order by date_trunc('milliseconds', finished_at), id limit ${limit}`;
  const data = [];
  for (const r of rows) data.push(await jobView(sql, r.id as string));
  const last = rows[rows.length - 1];
  const next = last ? `${new Date(last.fin as Date).toISOString()}|${last.id}` : since ?? null;
  return { object: "list", data, next, has_more: rows.length === limit };
}

/** POST /v1/jobs/:id/cancel */
export async function cancelJobHandler(sql: Db, project: ProjectRuntime, id: string): Promise<unknown> {
  await ownJob(sql, project, id);
  await sql.begin(async (tx) => {
    await tx`select id from jobs where id = ${id} for update`;
    await tx`update job_tasks set status = 'canceled', error = 'İş iptal edildi', finished_at = now()
             where job_id = ${id} and status in ('waiting','queued')`;
    await tx`update jobs set status = 'canceled', finished_at = coalesce(finished_at, now()), updated_at = now()
             where id = ${id} and status in ('queued','running')`;
  });
  return await jobView(sql, id);
}

/* ============================================================
   POST /v1/translate — anlık çeviri (iş kuyruğu olmadan)
   { "texts": ["..."], "source": "tr", "target": "en" }
   ============================================================ */
export async function translateHandler(
  config: ConfigStore, sink: RequestSink, spend: SpendTracker, project: ProjectRuntime, key: ApiKeyRow,
  body: Record<string, unknown>, signal: AbortSignal, clientIp: string | null,
): Promise<unknown> {
  checkProject(config, project);
  const texts = Array.isArray(body.texts) ? body.texts : typeof body.text === "string" ? [body.text] : null;
  if (!texts || texts.length === 0 || texts.length > 200 || texts.some((t) => typeof t !== "string")) {
    throw new GatewayError(400, "invalid_request", "'texts' 1–200 metinden oluşan bir dizi olmalı (ya da 'text')");
  }
  const total = (texts as string[]).reduce((a, t) => a + t.length, 0);
  if (total > 100_000) throw new GatewayError(413, "payload_too_large", "Tek istekte en fazla 100.000 karakter çevrilebilir");
  const source = String(body.source ?? "tr");
  const target = String(body.target ?? "");
  if (!LANG_RE.test(source) || !LANG_RE.test(target)) throw new GatewayError(400, "invalid_request", "'source' ve 'target' dil kodu olmalı (ör. tr, en)");

  const snap = config.get();
  const wanted = typeof body.engine === "string" ? body.engine : null;
  let engine = null;
  for (const m of snap.models.values()) {
    const p = snap.providers.get(m.provider_id);
    if (!p || p.kind !== "translator" || !p.is_enabled || !m.is_enabled) continue;
    if (wanted && m.name !== wanted && m.display_name !== wanted) continue;
    engine = { model: m, provider: p };
    break;
  }
  if (!engine) throw new GatewayError(503, "no_engine", "Açık bir çeviri motoru yok", "server_error");
  const beam = Math.max(1, Math.min(8, Number(body.beam_size ?? 2) || 2));

  const t0 = Date.now();
  const rec = {
    id: randomUUID(), created_at: new Date(), source: "api" as const, project_id: project.id, project_name: project.name,
    api_key_id: key.id, route_alias: `çeviri:${target}`, provider_id: engine.provider.id, model_id: engine.model.id,
    provider_name: engine.provider.name, model_name: engine.model.display_name || engine.model.name,
    status: "error" as "success" | "error", http_status: 0, error_code: null as string | null, error_message: null as string | null,
    attempts: [], fallback_used: false, stream: false, tokens_in: 0, tokens_out: 0, cost_usd: 0, latency_ms: 0, queue_ms: 0,
    client_ip: clientIp, body: null,
  };
  try {
    const r = await engineTranslate(engine.provider, texts as string[], source, target, beam, signal);
    rec.status = "success"; rec.http_status = 200; rec.tokens_in = r.tokensIn; rec.tokens_out = r.tokensOut;
    rec.cost_usd = costOf(engine.model, r.tokensIn, r.tokensOut);
    return { object: "translation", model: r.model, source, target, translations: r.translations };
  } catch (e) {
    const ue = e instanceof UpstreamError ? e : new UpstreamError(String((e as Error).message), "engine_error", true);
    rec.http_status = ue.status ?? 502; rec.error_code = ue.code; rec.error_message = ue.message;
    if (ue.status === 400) throw new GatewayError(400, ue.code, ue.message);
    throw new GatewayError(502, "engine_unavailable", `Çeviri motoru yanıt veremedi: ${ue.message}`, "server_error");
  } finally {
    rec.latency_ms = Date.now() - t0;
    if (rec.cost_usd > 0) spend.record(project.id, rec.cost_usd);
    sink.push(rec);
  }
}
