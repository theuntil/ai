import { createServer, type IncomingMessage, type Server } from "node:http";

/** İş kuyruğu testleri için sahte AI, sahte çeviri motoru ve webhook alıcısı */

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((res, rej) => {
    let s = "";
    req.on("data", (c) => (s += c));
    req.on("end", () => { try { res(JSON.parse(s || "{}")); } catch (e) { rej(e); } });
  });
}

export interface PipeMockState {
  calls: Record<string, number>;
  lastBody: Record<string, Record<string, unknown>>;
  engineDown: boolean;
  engineCalls: number;
  webhooks: Array<{ headers: Record<string, string | string[] | undefined>; body: string }>;
  webhookFail: number;
}

const LANG_FROM_PROMPT: Record<string, string> = { English: "en", Russian: "ru", Arabic: "ar", German: "de" };

export function startMockAi(port: number, st: PipeMockState): Promise<Server> {
  const srv = createServer(async (req, res) => {
    const body = await readJson(req);
    const model = String(body.model);
    st.calls[model] = (st.calls[model] ?? 0) + 1;
    st.lastBody[model] = body;
    const msgs = body.messages as Array<{ role: string; content: string }>;
    const user = msgs.find((m) => m.role === "user")?.content ?? "";
    const system = msgs.find((m) => m.role === "system")?.content ?? "";
    const send = (content: string) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        id: "x", object: "chat.completion", created: 1, model,
        choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
        usage: { prompt_tokens: 500, completion_tokens: 60, total_tokens: 560 },
      }));
    };

    if (model === "no-temp" && "temperature" in body) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Unsupported value: 'temperature' does not support 0.2 with this model.", code: "unsupported_value" } }));
      return;
    }
    if (model === "json-eval" || model === "no-temp") {
      const onem = Number(/ONEM=(\d+)/.exec(user)?.[1] ?? 5);
      const title = /Başlık: (.*)/.exec(user)?.[1] ?? "";
      // Model bazen puanı metin, güvenliği "evet" diye döndürür: normalleştirme test edilsin
      send("```json\n" + JSON.stringify({ onem_puani: String(onem), cocuk_guvenli: user.includes("CINAYET") ? "hayır" : true, instagram: `IG: ${title}` }) + "\n```");
      return;
    }
    if (model === "json-summary") {
      send(JSON.stringify({ ozet: "Bu haberin orta uzunlukta özeti. 2026 yılında 1.250 kişi etkilendi." }));
      return;
    }
    if (model === "ai-ceviri") {
      const lang = Object.entries(LANG_FROM_PROMPT).find(([k]) => system.includes(`to ${k}`))?.[1] ?? "xx";
      const src = JSON.parse(user) as Record<string, string>;
      const out: Record<string, string> = {};
      for (const [k, v] of Object.entries(src)) out[k] = `[AI-${lang}] ${v}`;
      send(JSON.stringify(out));
      return;
    }
    res.writeHead(404); res.end();
  });
  return new Promise((r) => srv.listen(port, "127.0.0.1", () => r(srv)));
}

/** Sahte çeviri motoru: apps/translator ile aynı sözleşme */
export function startMockEngine(port: number, st: PipeMockState): Promise<Server> {
  const srv = createServer(async (req, res) => {
    if (req.url === "/health") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ ok: true, status: "ready", model: "mock-mt" })); return; }
    const body = await readJson(req);
    st.engineCalls++;
    if (st.engineDown) { res.writeHead(503, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { message: "model yükleniyor", code: "model_loading" } })); return; }
    const target = String(body.target);
    if (target === "xx") { res.writeHead(400, { "content-type": "application/json" }); res.end(JSON.stringify({ error: { message: "desteklenmeyen dil: xx", code: "unsupported_language" } })); return; }
    const texts = body.texts as string[];
    const translations = texts.map((t) => {
      const out = `[${target}] ${t}`;
      return t.includes("SAYISIZ") ? out.replace(/\d/g, "") : out;
    });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ translations, model: "mock-mt", tokens_in: 10 * texts.length, tokens_out: 12 * texts.length, ms: 5 }));
  });
  return new Promise((r) => srv.listen(port, "127.0.0.1", () => r(srv)));
}

export function startWebhookReceiver(port: number, st: PipeMockState): Promise<Server> {
  const srv = createServer((req, res) => {
    let s = "";
    req.on("data", (c) => (s += c));
    req.on("end", () => {
      if (st.webhookFail > 0 && s.includes('"external_id":"hook-1"')) { st.webhookFail--; res.writeHead(500); res.end(); return; }
      st.webhooks.push({ headers: req.headers, body: s });
      res.writeHead(204); res.end();
    });
  });
  return new Promise((r) => srv.listen(port, "127.0.0.1", () => r(srv)));
}
