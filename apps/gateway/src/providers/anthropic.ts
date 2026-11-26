import { randomUUID } from "node:crypto";
import { UpstreamError } from "../errors.ts";
import { joinUrl, readJson, upstreamFetch, withIdleTimeout } from "./http.ts";
import { parseSse } from "./sse.ts";
import type { CallInput, ChatBody, JsonResult, ProviderAdapter, StreamResult, Usage } from "./types.ts";

const TEXT_CAP = 64 * 1024;
const STREAM_IDLE_MS = 120_000;
const DEFAULT_MAX_TOKENS = 4096;
const API_VERSION = "2023-06-01";

type Part = { type: string; text?: string; image_url?: { url?: string } | string };
type Msg = { role: string; content: unknown; tool_calls?: unknown; tool_call_id?: unknown };

function unsupported(what: string): UpstreamError {
  // Bu modeli atla, zincirde sonrakine geç
  return new UpstreamError(`Anthropic sağlayıcısı şunu desteklemiyor: ${what}`, "unsupported_feature", true);
}

function convertContent(content: unknown): unknown[] | string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return String(content ?? "");
  const out: unknown[] = [];
  for (const p of content as Part[]) {
    if (p?.type === "text") out.push({ type: "text", text: String(p.text ?? "") });
    else if (p?.type === "image_url") {
      const url = typeof p.image_url === "string" ? p.image_url : p.image_url?.url ?? "";
      const m = /^data:([^;]+);base64,(.+)$/s.exec(url);
      if (m) out.push({ type: "image", source: { type: "base64", media_type: m[1], data: m[2] } });
      else if (url) out.push({ type: "image", source: { type: "url", url } });
    } else {
      throw unsupported(`içerik türü '${p?.type}'`);
    }
  }
  return out;
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return (content as Part[]).filter((p) => p?.type === "text").map((p) => p.text ?? "").join("\n");
  }
  return "";
}

/** OpenAI sohbet isteğini Anthropic Messages isteğine çevir */
export function toAnthropic(body: ChatBody, modelName: string): Record<string, unknown> {
  if (body.tools || body.functions || body.tool_choice) throw unsupported("araç çağrısı (tools)");
  const n = Number(body.n ?? 1);
  if (n > 1) throw unsupported("n > 1");

  const systemParts: string[] = [];
  const messages: Array<{ role: "user" | "assistant"; content: unknown[] | string }> = [];
  for (const raw of (Array.isArray(body.messages) ? body.messages : []) as Msg[]) {
    if (raw.role === "system" || raw.role === "developer") { systemParts.push(textOf(raw.content)); continue; }
    if (raw.role === "tool" || raw.tool_calls) throw unsupported("araç mesajları");
    if (raw.role !== "user" && raw.role !== "assistant") throw unsupported(`rol '${raw.role}'`);
    const content = convertContent(raw.content);
    const prev = messages[messages.length - 1];
    // Ardışık aynı roller birleştirilir
    if (prev && prev.role === raw.role) {
      const a = typeof prev.content === "string" ? [{ type: "text", text: prev.content }] : prev.content;
      const b = typeof content === "string" ? [{ type: "text", text: content }] : content;
      prev.content = [...a, ...b];
    } else {
      messages.push({ role: raw.role, content });
    }
  }
  if (messages.length === 0) throw new UpstreamError("En az bir kullanıcı mesajı gerekli", "invalid_request", false, 400);

  const rf = body.response_format as { type?: string; json_schema?: { schema?: unknown } } | undefined;
  if (rf?.type === "json_object" || rf?.type === "json_schema") {
    let rule = "Yanıtını YALNIZCA geçerli bir JSON nesnesi olarak ver. Açıklama, kod bloğu veya ek metin yazma.";
    if (rf.type === "json_schema" && rf.json_schema?.schema) {
      rule += `\nJSON şu şemaya uymalı:\n${JSON.stringify(rf.json_schema.schema)}`;
    }
    systemParts.push(rule);
  }

  const out: Record<string, unknown> = {
    model: modelName,
    messages,
    max_tokens: Number(body.max_completion_tokens ?? body.max_tokens ?? DEFAULT_MAX_TOKENS) || DEFAULT_MAX_TOKENS,
  };
  const system = systemParts.filter(Boolean).join("\n\n");
  if (system) out.system = system;
  if (typeof body.temperature === "number") out.temperature = Math.min(1, Math.max(0, body.temperature));
  if (typeof body.top_p === "number") out.top_p = body.top_p;
  if (body.stop) out.stop_sequences = Array.isArray(body.stop) ? body.stop : [body.stop];
  if (typeof body.user === "string") out.metadata = { user_id: body.user.slice(0, 256) };
  return out;
}

function finish(stop: unknown): string {
  switch (stop) {
    case "max_tokens": return "length";
    case "refusal": return "content_filter";
    case "tool_use": return "tool_calls";
    default: return "stop";
  }
}

function usageOf(u: unknown): Usage {
  const x = (u ?? {}) as Record<string, number | undefined>;
  return {
    tokensIn: (x.input_tokens ?? 0) + (x.cache_creation_input_tokens ?? 0) + (x.cache_read_input_tokens ?? 0),
    tokensOut: x.output_tokens ?? 0,
  };
}

export const anthropicAdapter: ProviderAdapter = {
  async call(input: CallInput, stream: boolean, clientWantsUsage: boolean): Promise<JsonResult | StreamResult> {
    const { provider, model, body, signal } = input;
    const payload = toAnthropic(body, model.name);
    // Panelde tanımlı "set" düzeltmeleri Anthropic gövdesine de uygulanır
    for (const [k, v] of Object.entries(model.request_overrides?.set ?? {})) payload[k] = v;
    if (stream) payload.stream = true;

    const base = provider.base_url.replace(/\/+$/, "");
    const url = base.endsWith("/v1") ? joinUrl(base, "/messages") : joinUrl(base, "/v1/messages");
    const headers: Record<string, string> = {
      "content-type": "application/json",
      "anthropic-version": API_VERSION,
      accept: stream ? "text/event-stream" : "application/json",
      ...provider.extra_headers,
    };
    if (provider.apiKey) headers["x-api-key"] = provider.apiKey;

    const { res, ctrl } = await upstreamFetch(url, { method: "POST", headers, body: JSON.stringify(payload) }, provider.timeout_ms, signal);
    const created = Math.floor(Date.now() / 1000);

    if (!stream) {
      const j = await readJson(res);
      const blocks = Array.isArray(j.content) ? j.content as Array<{ type: string; text?: string }> : [];
      const content = blocks.filter((b) => b.type === "text").map((b) => b.text ?? "").join("");
      const usage = usageOf(j.usage);
      return {
        kind: "json",
        usage,
        body: {
          id: `chatcmpl-${String(j.id ?? randomUUID())}`,
          object: "chat.completion",
          created,
          model: model.name,
          choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: finish(j.stop_reason) }],
          usage: { prompt_tokens: usage.tokensIn, completion_tokens: usage.tokensOut, total_tokens: usage.tokensIn + usage.tokensOut },
        },
      };
    }

    if (!res.body) throw new UpstreamError("Sağlayıcı boş akış döndü", "provider_bad_response", true);
    const events = parseSse(res.body);
    const id = `chatcmpl-${randomUUID()}`;
    const usage: Usage = { tokensIn: 0, tokensOut: 0 };
    let text = "";

    const chunk = (delta: Record<string, unknown>, finishReason: string | null) => JSON.stringify({
      id, object: "chat.completion.chunk", created, model: model.name,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    });

    async function* gen(): AsyncGenerator<string> {
      let sentRole = false;
      try {
        while (true) {
          const n = await withIdleTimeout(events.next(), STREAM_IDLE_MS, () => ctrl.abort());
          if (n.done) break;
          let j: Record<string, unknown>;
          try { j = JSON.parse(n.value.data); } catch { continue; }
          const type = (j.type as string) ?? n.value.event;

          if (type === "message_start") {
            const u = usageOf((j.message as { usage?: unknown })?.usage);
            usage.tokensIn = u.tokensIn;
            usage.tokensOut = u.tokensOut;
            if (!sentRole) { sentRole = true; yield chunk({ role: "assistant", content: "" }, null); }
          } else if (type === "content_block_delta") {
            const d = j.delta as { type?: string; text?: string };
            if (d?.type === "text_delta" && d.text) {
              if (text.length < TEXT_CAP) text += d.text;
              yield chunk({ content: d.text }, null);
            }
          } else if (type === "message_delta") {
            const u = j.usage as { output_tokens?: number } | undefined;
            if (u?.output_tokens != null) usage.tokensOut = u.output_tokens;
            const stop = (j.delta as { stop_reason?: string })?.stop_reason;
            if (stop) yield chunk({}, finish(stop));
          } else if (type === "error") {
            const e = j.error as { message?: string; type?: string };
            throw new UpstreamError(e?.message ?? "Akışta sağlayıcı hatası", e?.type === "overloaded_error" ? "provider_overloaded" : "provider_stream_error", true);
          } else if (type === "message_stop") {
            break;
          }
        }
        if (clientWantsUsage) {
          yield JSON.stringify({
            id, object: "chat.completion.chunk", created, model: model.name, choices: [],
            usage: { prompt_tokens: usage.tokensIn, completion_tokens: usage.tokensOut, total_tokens: usage.tokensIn + usage.tokensOut },
          });
        }
      } finally {
        await events.return(undefined).catch(() => {});
      }
    }

    return { kind: "stream", chunks: gen(), usage: () => usage, text: () => text };
  },
};
