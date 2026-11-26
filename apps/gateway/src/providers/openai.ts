import { UpstreamError } from "../errors.ts";
import { joinUrl, readJson, upstreamFetch, withIdleTimeout } from "./http.ts";
import { parseSse } from "./sse.ts";
import type { CallInput, JsonResult, ProviderAdapter, StreamResult, Usage } from "./types.ts";

const TEXT_CAP = 64 * 1024;
const STREAM_IDLE_MS = 120_000;

function usageOf(u: unknown): Usage {
  const x = (u ?? {}) as { prompt_tokens?: number; completion_tokens?: number; input_tokens?: number; output_tokens?: number };
  return {
    tokensIn: Number(x.prompt_tokens ?? x.input_tokens ?? 0) || 0,
    tokensOut: Number(x.completion_tokens ?? x.output_tokens ?? 0) || 0,
  };
}

/**
 * OpenAI uyumlu sağlayıcı.
 * OpenAI, OpenRouter, DeepSeek, Groq, Mistral, Gemini (OpenAI uyumlu
 * uç nokta), Ollama, llama.cpp, vLLM, LM Studio… hepsi bu biçimi
 * konuşur. Gövde olduğu gibi iletilir, yanıt olduğu gibi döner.
 */
export const openaiAdapter: ProviderAdapter = {
  async call(input: CallInput, stream: boolean, clientWantsUsage: boolean): Promise<JsonResult | StreamResult> {
    const { provider, body, signal } = input;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      accept: stream ? "text/event-stream" : "application/json",
      ...provider.extra_headers,
    };
    if (provider.apiKey) headers.authorization = `Bearer ${provider.apiKey}`;

    const send: Record<string, unknown> = { ...body };
    if (stream) {
      // Maliyet hesabı için kullanım bilgisini her zaman iste
      const so = (send.stream_options ?? {}) as Record<string, unknown>;
      send.stream_options = { ...so, include_usage: true };
    }

    const { res, ctrl } = await upstreamFetch(
      joinUrl(provider.base_url, "/chat/completions"),
      { method: "POST", headers, body: JSON.stringify(send) },
      provider.timeout_ms, signal,
    );

    if (!stream) {
      const j = await readJson(res);
      if (!Array.isArray(j.choices)) {
        throw new UpstreamError("Sağlayıcı yanıtında 'choices' yok", "provider_bad_response", true);
      }
      return { kind: "json", body: j, usage: usageOf(j.usage) };
    }

    if (!res.body) throw new UpstreamError("Sağlayıcı boş akış döndü", "provider_bad_response", true);
    const ctype = res.headers.get("content-type") ?? "";
    if (!ctype.includes("text/event-stream")) {
      // Bazı sunucular stream isteğine düz JSON döner
      const j = await readJson(res);
      throw new UpstreamError(`Sağlayıcı akış yerine JSON döndü: ${JSON.stringify(j).slice(0, 200)}`, "provider_bad_response", true);
    }

    let usage: Usage = { tokensIn: 0, tokensOut: 0 };
    let text = "";
    const events = parseSse(res.body);

    async function* gen(): AsyncGenerator<string> {
      try {
        while (true) {
          const n = await withIdleTimeout(events.next(), STREAM_IDLE_MS, () => ctrl.abort());
          if (n.done) return;
          const data = n.value.data.trim();
          if (!data) continue;
          if (data === "[DONE]") return;
          let j: Record<string, unknown>;
          try { j = JSON.parse(data); } catch { continue; }
          if (j.error) {
            const e = j.error as { message?: string; code?: string };
            throw new UpstreamError(e.message ?? "Akışta sağlayıcı hatası", String(e.code ?? "provider_stream_error"), true);
          }
          if (j.usage) usage = usageOf(j.usage);
          const choices = Array.isArray(j.choices) ? j.choices as Array<{ delta?: { content?: unknown } }> : [];
          for (const c of choices) {
            const t = c?.delta?.content;
            if (typeof t === "string" && text.length < TEXT_CAP) text += t;
          }
          // İstemci kullanım bilgisi istemediyse yalnızca kullanım içeren son parçayı gönderme
          if (!clientWantsUsage && choices.length === 0 && j.usage) continue;
          if (!clientWantsUsage && j.usage) { delete j.usage; yield JSON.stringify(j); continue; }
          yield data;
        }
      } finally {
        await events.return(undefined).catch(() => {});
      }
    }

    return { kind: "stream", chunks: gen(), usage: () => usage, text: () => text };
  },
};
