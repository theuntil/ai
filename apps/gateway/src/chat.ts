import type { Redis } from "ioredis";
import type { ApiKeyRow, AttemptLog, ModelRow, RequestOverrides } from "@aip/core/types";
import type { ConfigStore, ProjectRuntime, ProviderRuntime, RouteRuntime, Snapshot } from "./config.ts";
import type { ConcurrencyLimiter } from "./limiter.ts";
import { QueueTimeout } from "./limiter.ts";
import type { RequestRecord, RequestSink } from "./sink.ts";
import type { SpendTracker } from "./budget.ts";
import { checkRate } from "./ratelimit.ts";
import { GatewayError, UpstreamError } from "./errors.ts";
import { openaiAdapter } from "./providers/openai.ts";
import { anthropicAdapter } from "./providers/anthropic.ts";
import type { ChatBody, JsonResult, ProviderAdapter, StreamResult } from "./providers/types.ts";
import { log } from "./log.ts";
import { clip } from "./util.ts";

const ADAPTERS: Record<string, ProviderAdapter> = { openai: openaiAdapter, anthropic: anthropicAdapter };

export interface ChatContext {
  requestId: string;
  source: "api" | "panel" | "job";
  project: ProjectRuntime | null;
  key: ApiKeyRow | null;
  body: ChatBody;
  clientIp: string | null;
  signal: AbortSignal;
  /** Panel denemesi: belirli bir modeli doğrudan çağır */
  forceModelId?: string;
}

export type ChatOutcome =
  | { kind: "json"; status: number; body: unknown; headers: Record<string, string> }
  | { kind: "stream"; headers: Record<string, string>; chunks: AsyncGenerator<string> };

interface Deps {
  config: ConfigStore;
  limiter: ConcurrencyLimiter;
  sink: RequestSink;
  spend: SpendTracker;
  redis: Redis;
}

/** Sağlayıcıya gidecek gövde: model adı + paneldeki düzeltmeler */
export function buildUpstreamBody(client: ChatBody, model: ModelRow): ChatBody {
  const b: ChatBody = { ...client, model: model.name };
  const o: RequestOverrides = model.request_overrides ?? {};
  for (const k of o.drop ?? []) delete b[k];
  for (const [from, to] of Object.entries(o.rename ?? {})) {
    if (from in b && to) {
      if (!(to in b)) b[to] = b[from];
      delete b[from];
    }
  }
  for (const [k, v] of Object.entries(o.set ?? {})) b[k] = v;
  return b;
}

export function costOf(m: ModelRow, tin: number, tout: number): number {
  return (tin / 1e6) * Number(m.input_per_m || 0) + (tout / 1e6) * Number(m.output_per_m || 0);
}

export class ChatService {
  constructor(private d: Deps) {}

  async handle(ctx: ChatContext): Promise<ChatOutcome> {
    const start = Date.now();
    const snap = this.d.config.get();
    const rec = this.baseRecord(ctx, start);

    try {
      return await this.run(ctx, snap, rec, start);
    } catch (err) {
      const ge = err instanceof GatewayError ? err
        : new GatewayError(500, "internal_error", "Geçitte beklenmeyen hata", "server_error");
      if (!(err instanceof GatewayError)) log.error("İstek işlenirken beklenmeyen hata", { err, id: ctx.requestId });
      // Hiçbir modele gidilmediyse (kapalı, sınır, bütçe, geçersiz istek) "reddedildi";
      // modellere gidilip hepsi başarısız olduysa "hata".
      rec.status = rec.attempts.length === 0 ? "rejected" : "error";
      rec.http_status = ge.status;
      rec.error_code = ge.code;
      rec.error_message = ge.message;
      rec.latency_ms = Date.now() - start;
      this.finalize(rec, snap, ctx, null);
      const headers: Record<string, string> = { "x-request-id": ctx.requestId };
      if (ge.retryAfter) headers["retry-after"] = String(ge.retryAfter);
      return { kind: "json", status: ge.status, body: ge.toJSON(), headers };
    }
  }

  private baseRecord(ctx: ChatContext, start: number): RequestRecord {
    return {
      id: ctx.requestId,
      created_at: new Date(start),
      source: ctx.source,
      project_id: ctx.project?.id ?? null,
      project_name: ctx.project?.name ?? null,
      api_key_id: ctx.key?.id ?? null,
      route_alias: typeof ctx.body.model === "string" ? ctx.body.model.slice(0, 120) : null,
      provider_id: null, model_id: null, provider_name: null, model_name: null,
      status: "error", http_status: 0, error_code: null, error_message: null,
      attempts: [], fallback_used: false, stream: ctx.body.stream === true,
      tokens_in: 0, tokens_out: 0, cost_usd: 0, latency_ms: 0, queue_ms: 0,
      client_ip: ctx.clientIp, body: null,
    };
  }

  private finalize(rec: RequestRecord, snap: Snapshot, ctx: ChatContext, response: unknown): void {
    if (snap.settings.log_bodies) {
      rec.body = { request: clip(ctx.body), response: response === null ? null : clip(response) };
    }
    if (rec.cost_usd > 0) this.d.spend.record(rec.project_id, rec.cost_usd);
    this.d.sink.push(rec);
  }

  private async checkLimits(ctx: ChatContext, snap: Snapshot): Promise<void> {
    if (ctx.source === "panel") return;
    const p = ctx.project!;
    // İş kuyruğu: hız sınırı yok (eşzamanlılığı işçi belirler), bütçe geçerli
    if (ctx.source === "job") { this.checkBudget(p, snap); return; }
    const k = ctx.key!;

    const kr = await checkRate(this.d.redis, "key", k.id, k.rpm_limit);
    if (!kr.allowed) throw Object.assign(new GatewayError(429, "rate_limit_exceeded",
      `Anahtar için dakikalık istek sınırı (${k.rpm_limit}) aşıldı`, "rate_limit_error"), { retryAfter: kr.retryAfterSec });
    const pr = await checkRate(this.d.redis, "project", p.id, p.rpm_limit);
    if (!pr.allowed) throw Object.assign(new GatewayError(429, "rate_limit_exceeded",
      `Proje için dakikalık istek sınırı (${p.rpm_limit}) aşıldı`, "rate_limit_error"), { retryAfter: pr.retryAfterSec });

    this.checkBudget(p, snap);
  }

  private checkBudget(p: ProjectRuntime, snap: Snapshot): void {
    const s = this.d.spend.project(p.id);
    if (p.daily_budget_usd != null && s.day >= Number(p.daily_budget_usd)) {
      throw new GatewayError(429, "budget_exceeded", `Projenin günlük bütçesi doldu ($${Number(p.daily_budget_usd).toFixed(2)})`, "rate_limit_error");
    }
    if (p.monthly_budget_usd != null && s.month >= Number(p.monthly_budget_usd)) {
      throw new GatewayError(429, "budget_exceeded", `Projenin aylık bütçesi doldu ($${Number(p.monthly_budget_usd).toFixed(2)})`, "rate_limit_error");
    }
    const g = snap.settings.global_daily_budget_usd;
    if (g != null && this.d.spend.globalToday() >= Number(g)) {
      throw new GatewayError(429, "budget_exceeded", `Genel günlük bütçe doldu ($${Number(g).toFixed(2)})`, "rate_limit_error");
    }
  }

  /** İstenen takma adı rotaya çevir */
  resolveRoute(snap: Snapshot, project: ProjectRuntime | null, requested: unknown): RouteRuntime {
    let route: RouteRuntime | null | undefined;
    const name = typeof requested === "string" ? requested.trim() : "";
    if (!name || name.toLowerCase() === "default") {
      route = (project?.default_route_id ? snap.routesById.get(project.default_route_id) : null) ?? snap.defaultRoute;
      if (!route) throw new GatewayError(404, "model_not_found", "Model belirtilmedi ve varsayılan rota tanımlı değil");
    } else {
      route = snap.routesByAlias.get(name.toLowerCase());
      if (!route) throw new GatewayError(404, "model_not_found", `'${name.slice(0, 100)}' adında bir model yok`);
    }
    if (!route.is_enabled) throw new GatewayError(503, "model_disabled", `'${route.alias}' modeli panelden kapatılmış`, "server_error");
    if (project && !project.allow_all_routes && !project.allowedRouteIds.has(route.id)) {
      throw new GatewayError(403, "model_not_allowed", `Bu proje '${route.alias}' modelini kullanamaz`, "permission_error");
    }
    return route;
  }

  private async run(ctx: ChatContext, snap: Snapshot, rec: RequestRecord, start: number): Promise<ChatOutcome> {
    if (!snap.settings.gateway_enabled && ctx.source !== "panel") {
      throw new GatewayError(503, "gateway_disabled", "AI geçidi panelden geçici olarak kapatılmış", "server_error");
    }
    if (ctx.project && !ctx.project.is_enabled) {
      throw new GatewayError(403, "project_disabled", "Bu proje panelden kapatılmış", "permission_error");
    }
    const messages = ctx.body.messages;
    if (!Array.isArray(messages) || messages.length === 0) {
      throw new GatewayError(400, "invalid_request", "'messages' boş olamaz");
    }
    if (ctx.body.n != null && Number(ctx.body.n) > 1) {
      throw new GatewayError(400, "invalid_request", "Geçit yalnızca n=1 destekler");
    }

    await this.checkLimits(ctx, snap);

    // Hedef modeller
    let targets: Array<{ model: ModelRow; provider: ProviderRuntime }> = [];
    if (ctx.forceModelId) {
      const m = snap.models.get(ctx.forceModelId);
      const p = m ? snap.providers.get(m.provider_id) : undefined;
      if (!m || !p) throw new GatewayError(404, "model_not_found", "Model bulunamadı");
      targets = [{ model: m, provider: p }];
      rec.route_alias = `@${m.name}`;
    } else {
      const route = this.resolveRoute(snap, ctx.project, ctx.body.model);
      rec.route_alias = route.alias;
      for (const id of route.targets) {
        const m = snap.models.get(id);
        if (!m || !m.is_enabled) continue;
        const p = snap.providers.get(m.provider_id);
        if (!p || !p.is_enabled || p.keyError) continue;
        targets.push({ model: m, provider: p });
      }
      if (targets.length === 0) {
        throw new GatewayError(503, "no_available_model", `'${route.alias}' için açık model yok (modeller veya sağlayıcılar kapalı)`, "server_error");
      }
    }

    const stream = ctx.body.stream === true;
    const wantsUsage = !!(ctx.body.stream_options as { include_usage?: boolean } | undefined)?.include_usage;
    let lastErr: UpstreamError | null = null;
    let lastTried: { model: ModelRow; provider: ProviderRuntime } | null = null;
    let queueTotal = 0;

    for (let i = 0; i < targets.length; i++) {
      const { model, provider } = targets[i]!;
      if (ctx.signal.aborted) break;
      const t0 = Date.now();
      const attempt: AttemptLog = { model: model.name, provider: provider.name, ok: false, ms: 0 };
      lastTried = targets[i]!;

      // 1) Kuyruk
      let release: (() => void) | null = null;
      try {
        const g = await this.d.limiter.acquire(model.id, model.max_concurrency, model.queue_timeout_ms,
          { name: model.display_name || model.name, provider: provider.name }, ctx.signal);
        release = g.release;
        attempt.queue_ms = g.waitedMs;
        queueTotal += g.waitedMs;
      } catch (err) {
        if (err instanceof QueueTimeout) {
          attempt.code = err.full ? "queue_full" : "queue_timeout";
          attempt.message = err.message;
          attempt.queue_ms = err.waitedMs;
          attempt.ms = Date.now() - t0;
          queueTotal += err.waitedMs;
          rec.attempts.push(attempt);
          lastErr = new UpstreamError(err.message, attempt.code, true, 503);
          continue;
        }
        break; // istemci kapandı
      }

      // 2) Çağrı
      const adapter = ADAPTERS[provider.kind];
      try {
        if (!adapter) throw new UpstreamError(`Bilinmeyen sağlayıcı türü: ${provider.kind}`, "unsupported_provider", true);
        const body = buildUpstreamBody(ctx.body, model);
        const result = await adapter.call({ provider, model, body, signal: ctx.signal }, stream, wantsUsage);

        if (result.kind === "json") {
          release();
          release = null;
          return this.okJson(ctx, snap, rec, result, model, provider, attempt, t0, start, queueTotal, i > 0);
        }
        // Akış: ilk parçayı burada al. Hata ilk parçadan önce gelirse
        // hâlâ yedeğe geçebiliriz; sonra gelirse istemciye yansır.
        const first = await result.chunks.next();
        if (first.done) throw new UpstreamError("Sağlayıcı boş akış döndü", "provider_bad_response", true);
        const rel = release;
        release = null;
        return this.okStream(ctx, snap, rec, result, first.value, model, provider, attempt, t0, start, queueTotal, i > 0, rel);
      } catch (err) {
        if (release) release();
        const ue = err instanceof UpstreamError ? err
          : new UpstreamError(err instanceof Error ? err.message : String(err), "provider_error", true);
        attempt.status = ue.status;
        attempt.code = ue.code;
        attempt.message = ue.message.slice(0, 300);
        attempt.ms = Date.now() - t0;
        rec.attempts.push(attempt);
        lastErr = ue;
        if (ue.code === "client_closed") break;
        log.warn("Model denemesi başarısız", { id: ctx.requestId, model: model.name, provider: provider.name, code: ue.code, sonraki: ue.fallback && i + 1 < targets.length });
        if (!ue.fallback) break;
      }
    }

    rec.queue_ms = queueTotal;
    // Hepsi başarısızsa istatistikte en son denenen modele yazılsın
    if (lastTried) this.fill(rec, lastTried.model, lastTried.provider, rec.attempts.length > 1);
    if (ctx.signal.aborted || lastErr?.code === "client_closed") {
      throw new GatewayError(499, "client_closed", "İstemci bağlantıyı kapattı");
    }
    if (lastErr && !lastErr.fallback) {
      throw new GatewayError(lastErr.status && lastErr.status < 500 ? lastErr.status : 400, lastErr.code, lastErr.message);
    }
    const allBusy = rec.attempts.length > 0 && rec.attempts.every((a) => a.code === "queue_timeout" || a.code === "queue_full");
    if (allBusy) {
      throw new GatewayError(503, "all_models_busy", "Tüm modeller meşgul, kuyrukta yer açılmadı. Biraz sonra tekrar deneyin.", "server_error");
    }
    const summary = rec.attempts.map((a) => `${a.model}: ${a.code}`).join("; ");
    throw new GatewayError(502, "upstream_unavailable", `Hiçbir model yanıt veremedi (${summary})`, "server_error");
  }

  private fill(rec: RequestRecord, model: ModelRow, provider: ProviderRuntime, fallback: boolean) {
    rec.model_id = model.id;
    rec.model_name = model.name;
    rec.provider_id = provider.id;
    rec.provider_name = provider.name;
    rec.fallback_used = fallback;
  }

  private headers(ctx: ChatContext, rec: RequestRecord): Record<string, string> {
    return {
      "x-request-id": ctx.requestId,
      "x-aip-route": rec.route_alias ?? "",
      "x-aip-model": rec.model_name ?? "",
      "x-aip-provider": encodeURIComponent(rec.provider_name ?? ""),
      "x-aip-fallback": rec.fallback_used ? "1" : "0",
    };
  }

  private okJson(
    ctx: ChatContext, snap: Snapshot, rec: RequestRecord, result: JsonResult, model: ModelRow, provider: ProviderRuntime,
    attempt: AttemptLog, t0: number, start: number, queueTotal: number, fallback: boolean,
  ): ChatOutcome {
    attempt.ok = true;
    attempt.ms = Date.now() - t0;
    rec.attempts.push(attempt);
    this.fill(rec, model, provider, fallback);
    rec.status = "success";
    rec.http_status = 200;
    rec.tokens_in = result.usage.tokensIn;
    rec.tokens_out = result.usage.tokensOut;
    rec.cost_usd = costOf(model, rec.tokens_in, rec.tokens_out);
    rec.latency_ms = Date.now() - start;
    rec.queue_ms = queueTotal;
    const choice = (result.body.choices as Array<{ message?: unknown; finish_reason?: unknown }> | undefined)?.[0];
    this.finalize(rec, snap, ctx, { message: choice?.message ?? null, finish_reason: choice?.finish_reason ?? null });
    return { kind: "json", status: 200, body: result.body, headers: this.headers(ctx, rec) };
  }

  private okStream(
    ctx: ChatContext, snap: Snapshot, rec: RequestRecord, result: StreamResult, first: string, model: ModelRow,
    provider: ProviderRuntime, attempt: AttemptLog, t0: number, start: number, queueTotal: number, fallback: boolean,
    release: () => void,
  ): ChatOutcome {
    this.fill(rec, model, provider, fallback);
    rec.queue_ms = queueTotal;
    const self = this;

    async function* wrapped(): AsyncGenerator<string> {
      let failed: UpstreamError | null = null;
      let completed = false;
      try {
        yield first;
        while (true) {
          const n = await result.chunks.next();
          if (n.done) break;
          yield n.value;
        }
        completed = true;
      } catch (err) {
        failed = err instanceof UpstreamError ? err : new UpstreamError(String((err as Error)?.message ?? err), "provider_stream_error", false);
        // Akış başladıktan sonra yedeğe geçilemez: hatayı istemciye bildir
        yield JSON.stringify({ error: { message: failed.message, type: "server_error", code: failed.code } });
      } finally {
        release();
        await result.chunks.return?.(undefined).catch?.(() => {});
        const u = result.usage();
        attempt.ms = Date.now() - t0;
        attempt.ok = !failed;
        if (failed) { attempt.code = failed.code; attempt.message = failed.message.slice(0, 300); }
        rec.attempts.push(attempt);
        rec.tokens_in = u.tokensIn;
        rec.tokens_out = u.tokensOut;
        rec.cost_usd = costOf(model, u.tokensIn, u.tokensOut);
        rec.latency_ms = Date.now() - start;
        if (failed) {
          rec.status = "error"; rec.http_status = 502; rec.error_code = failed.code; rec.error_message = failed.message;
        } else {
          rec.status = "success"; rec.http_status = 200;
          if (!completed) { rec.error_code = "client_closed"; rec.error_message = "İstemci akış bitmeden bağlantıyı kapattı"; }
        }
        self.finalize(rec, snap, ctx, { text: result.text() });
      }
    }

    return { kind: "stream", headers: this.headers(ctx, rec), chunks: wrapped() };
  }
}
