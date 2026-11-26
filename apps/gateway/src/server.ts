import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import type { Redis } from "ioredis";
import type { Db } from "@aip/core/db";
import type { ConfigStore } from "./config.ts";
import type { ChatService } from "./chat.ts";
import type { RequestSink } from "./sink.ts";
import type { ConcurrencyLimiter } from "./limiter.ts";
import { GatewayError } from "./errors.ts";
import { redisReady } from "./redis.ts";
import { authBlocked, noteAuthFailure } from "./ratelimit.ts";
import type { SpendTracker } from "./budget.ts";
import { cancelJobHandler, createJobHandler, getJobHandler, listJobsHandler, translateHandler } from "./jobs/api.ts";
import { log } from "./log.ts";

interface ServerDeps {
  sql: Db;
  redis: Redis;
  config: ConfigStore;
  chat: ChatService;
  sink: RequestSink;
  limiter: ConcurrencyLimiter;
  internalToken: string;
  maxBodyBytes: number;
  trustProxy: boolean;
  startedAt: number;
  isStopping: () => boolean;
  spend: SpendTracker;
  wakeJobs: () => void;
}

function sendJson(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent) { res.end(); return; }
  const data = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(data),
    "cache-control": "no-store",
    ...headers,
  });
  res.end(data);
}

function sendError(res: ServerResponse, e: GatewayError, headers: Record<string, string> = {}): void {
  sendJson(res, e.status, e.toJSON(), headers);
}

async function readBody(req: IncomingMessage, max: number): Promise<unknown> {
  const declared = Number(req.headers["content-length"] ?? 0);
  if (declared > max) throw new GatewayError(413, "payload_too_large", `İstek gövdesi en fazla ${Math.round(max / 1048576)} MB olabilir`);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > max) throw new GatewayError(413, "payload_too_large", `İstek gövdesi en fazla ${Math.round(max / 1048576)} MB olabilir`);
    chunks.push(c as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) throw new GatewayError(400, "invalid_request", "İstek gövdesi boş");
  try {
    const j = JSON.parse(text);
    if (!j || typeof j !== "object" || Array.isArray(j)) throw new Error();
    return j;
  } catch {
    throw new GatewayError(400, "invalid_json", "İstek gövdesi geçerli JSON değil");
  }
}

function bearer(req: IncomingMessage): string | null {
  const h = req.headers.authorization;
  if (h && /^Bearer\s+/i.test(h)) return h.replace(/^Bearer\s+/i, "").trim() || null;
  const x = req.headers["x-api-key"];
  if (typeof x === "string" && x.trim()) return x.trim();
  return null;
}

function clientIp(req: IncomingMessage, trust: boolean): string | null {
  if (trust) {
    const xf = req.headers["x-forwarded-for"];
    const v = Array.isArray(xf) ? xf[0] : xf;
    if (v) return v.split(",")[0]!.trim().slice(0, 64);
    const xr = req.headers["x-real-ip"];
    if (typeof xr === "string") return xr.slice(0, 64);
  }
  return req.socket.remoteAddress ?? null;
}

function safeEq(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function createGatewayServer(d: ServerDeps): Server {
  const KEY_FORMAT = /^sk-aip-[0-9A-Za-z]{40}$/;

  async function authenticate(req: IncomingMessage) {
    try {
      return await authenticateInner(req);
    } catch (err) {
      if (err instanceof GatewayError && err.status === 401) await noteAuthFailure(d.redis, clientIp(req, d.trustProxy));
      throw err;
    }
  }

  async function authenticateInner(req: IncomingMessage) {
    const raw = bearer(req);
    if (!raw) throw new GatewayError(401, "missing_api_key", "API anahtarı gerekli (Authorization: Bearer ...)", "authentication_error");
    if (await authBlocked(d.redis, clientIp(req, d.trustProxy))) {
      throw new GatewayError(429, "too_many_auth_failures", "Çok fazla geçersiz anahtar denemesi. Bir dakika sonra tekrar deneyin.", "rate_limit_error");
    }
    if (!KEY_FORMAT.test(raw)) {
      throw new GatewayError(401, "invalid_api_key", "API anahtarı geçersiz", "authentication_error");
    }
    let key;
    try { key = await d.config.findKey(raw); }
    catch (err) {
      if ((err as { dbDown?: boolean }).dbDown) throw new GatewayError(503, "auth_unavailable", "Anahtar şu an doğrulanamıyor, birkaç saniye sonra tekrar deneyin", "server_error");
      throw err;
    }
    if (!key) throw new GatewayError(401, "invalid_api_key", "API anahtarı geçersiz", "authentication_error");
    if (!key.is_enabled) throw new GatewayError(401, "api_key_disabled", "Bu API anahtarı kapatılmış", "authentication_error");
    if (key.expires_at && new Date(key.expires_at).getTime() < Date.now()) {
      throw new GatewayError(401, "api_key_expired", "Bu API anahtarının süresi dolmuş", "authentication_error");
    }
    const project = d.config.get().projects.get(key.project_id);
    if (!project) throw new GatewayError(401, "invalid_api_key", "Anahtarın projesi bulunamadı", "authentication_error");
    return { key, project };
  }

  async function streamOut(req: IncomingMessage, res: ServerResponse, headers: Record<string, string>, chunks: AsyncGenerator<string>) {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
      ...headers,
    });
    res.flushHeaders();
    let closed = false;
    const onClose = () => { closed = true; void chunks.return(undefined); };
    res.on("close", onClose);
    try {
      for await (const c of chunks) {
        if (closed) break;
        const ok = res.write(`data: ${c}\n\n`);
        if (!ok) await new Promise<void>((r) => { res.once("drain", r); res.once("close", r); });
      }
      if (!closed) res.write("data: [DONE]\n\n");
    } finally {
      res.off("close", onClose);
      if (!res.writableEnded) res.end();
    }
  }

  async function chat(req: IncomingMessage, res: ServerResponse, source: "api" | "panel") {
    const id = randomUUID();
    const ctrl = new AbortController();
    // Yalnızca yanıt bitmeden kapanırsa iptal et
    res.on("close", () => { if (!res.writableFinished) ctrl.abort(); });

    let project = null, key = null, forceModelId: string | undefined;
    let body: Record<string, unknown>;
    if (source === "api") {
      ({ key, project } = await authenticate(req));
      body = (await readBody(req, d.maxBodyBytes)) as Record<string, unknown>;
    } else {
      const tok = String(req.headers["x-internal-token"] ?? "");
      if (!tok || !safeEq(tok, d.internalToken)) throw new GatewayError(401, "unauthorized", "Yetkisiz", "authentication_error");
      body = (await readBody(req, d.maxBodyBytes)) as Record<string, unknown>;
      if (typeof body.model_id === "string") forceModelId = body.model_id;
      if (typeof body.project_id === "string") project = d.config.get().projects.get(body.project_id) ?? null;
      delete body.model_id;
      delete body.project_id;
    }

    const out = await d.chat.handle({
      requestId: id, source, project, key, body, forceModelId,
      clientIp: clientIp(req, d.trustProxy), signal: ctrl.signal,
    });
    if (out.kind === "json") sendJson(res, out.status, out.body, out.headers);
    else await streamOut(req, res, out.headers, out.chunks);
  }

  function models(res: ServerResponse, project: import("./config.ts").ProjectRuntime) {
    const snap = d.config.get();
    const data = [...snap.routesById.values()]
      .filter((r) => r.is_enabled && (project.allow_all_routes || project.allowedRouteIds.has(r.id)))
      .map((r) => ({ id: r.alias, object: "model", created: Math.floor(d.startedAt / 1000), owned_by: "ai-panel" }));
    sendJson(res, 200, { object: "list", data });
  }

  async function ready(res: ServerResponse) {
    let db = false;
    try {
      await Promise.race([d.sql`select 1`, new Promise((_, r) => setTimeout(() => r(new Error("timeout")), 2000))]);
      db = true;
    } catch { /* aşağıda raporlanır */ }
    const body = {
      ok: db && !d.isStopping(),
      db,
      redis: redisReady(d.redis),
      stopping: d.isStopping(),
      uptime_sec: Math.round((Date.now() - d.startedAt) / 1000),
      in_flight: d.limiter.inFlight(),
      pending_logs: d.sink.pending(),
    };
    sendJson(res, body.ok ? 200 : 503, body);
  }

  const server = createServer(async (req, res) => {
    const parsed = new URL(req.url ?? "/", "http://gateway.local");
    const url = parsed.pathname.replace(/\/+$/, "") || "/";
    const method = req.method ?? "GET";
    try {
      if (method === "GET" && (url === "/health" || url === "/")) {
        // Canlılık: süreç ayakta mı? (Veritabanı kesilse bile 200 — konteyner gereksiz yere yeniden başlamasın)
        return sendJson(res, 200, { ok: true, stopping: d.isStopping() });
      }
      if (method === "GET" && url === "/ready") return await ready(res);

      if (d.isStopping()) {
        return sendError(res, new GatewayError(503, "shutting_down", "Geçit yeniden başlıyor, birkaç saniye sonra tekrar deneyin", "server_error"), { connection: "close" });
      }

      if (method === "POST" && (url === "/v1/chat/completions" || url === "/chat/completions")) return await chat(req, res, "api");
      if (method === "GET" && (url === "/v1/models" || url === "/models")) {
        const { project } = await authenticate(req);
        return models(res, project);
      }
      if (url.startsWith("/internal/") && (req.headers["x-forwarded-for"] || req.headers["x-real-ip"] || req.headers["x-forwarded-host"])) {
        throw new GatewayError(404, "not_found", "Bulunamadı");
      }
      // ---- İş kuyruğu ----
      if (url === "/v1/jobs" || url.startsWith("/v1/jobs/")) {
        const { key, project } = await authenticate(req);
        if (method === "POST" && url === "/v1/jobs") {
          const body = (await readBody(req, d.maxBodyBytes)) as Record<string, unknown>;
          const r = await createJobHandler(d.sql, d.config, project, key, body, d.wakeJobs);
          return sendJson(res, r.status, r.body);
        }
        if (method === "GET" && url === "/v1/jobs") return sendJson(res, 200, await listJobsHandler(d.sql, d.config, project, parsed.searchParams));
        const m = /^\/v1\/jobs\/([^/]+)(\/cancel)?$/.exec(url);
        if (m && method === "GET" && !m[2]) return sendJson(res, 200, await getJobHandler(d.sql, project, m[1]!));
        if (m && method === "POST" && m[2]) return sendJson(res, 200, await cancelJobHandler(d.sql, project, m[1]!));
        throw new GatewayError(404, "not_found", "Bulunamadı");
      }
      if (method === "POST" && url === "/v1/translate") {
        const { key, project } = await authenticate(req);
        const body = (await readBody(req, d.maxBodyBytes)) as Record<string, unknown>;
        const ctrl = new AbortController();
        res.on("close", () => { if (!res.writableFinished) ctrl.abort(); });
        return sendJson(res, 200, await translateHandler(d.config, d.sink, d.spend, project, key, body, ctrl.signal, clientIp(req, d.trustProxy)));
      }

      if (method === "POST" && url === "/internal/test") return await chat(req, res, "panel");
      if (method === "POST" && url === "/internal/reload") {
        const tok = String(req.headers["x-internal-token"] ?? "");
        if (!tok || !safeEq(tok, d.internalToken)) throw new GatewayError(401, "unauthorized", "Yetkisiz", "authentication_error");
        d.config.invalidateKeys();
        await d.config.reload();
        return sendJson(res, 200, { ok: true });
      }

      if (url.startsWith("/v1/")) {
        throw new GatewayError(404, "not_supported", `Bu uç nokta henüz desteklenmiyor: ${method} ${url}`);
      }
      throw new GatewayError(404, "not_found", "Bulunamadı");
    } catch (err) {
      if (err instanceof GatewayError) return sendError(res, err);
      log.error("İstek işlenemedi", { err, url });
      return sendError(res, new GatewayError(500, "internal_error", "Geçitte beklenmeyen hata", "server_error"));
    }
  });

  // Uzun akışlar ve yavaş yerel modeller için zaman aşımları cömert
  server.requestTimeout = 0;
  server.headersTimeout = 30_000;
  server.keepAliveTimeout = 65_000;
  server.maxRequestsPerSocket = 0;
  return server;
}
