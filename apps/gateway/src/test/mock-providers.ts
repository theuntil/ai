import { createServer, type Server } from "node:http";

/** Testler için sahte OpenAI uyumlu ve Anthropic sağlayıcıları */
export interface MockState {
  calls: Record<string, number>;
  lastBody: Record<string, Record<string, unknown>>;
  lastHeaders: Record<string, Record<string, string | string[] | undefined>>;
}

function readJson(req: import("node:http").IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((res, rej) => {
    let s = "";
    req.on("data", (c) => (s += c));
    req.on("end", () => { try { res(JSON.parse(s || "{}")); } catch (e) { rej(e); } });
  });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function startMockOpenAI(port: number, state: MockState): Promise<Server> {
  const srv = createServer(async (req, res) => {
    if (req.url !== "/v1/chat/completions") { res.writeHead(404); res.end(); return; }
    const body = await readJson(req);
    const model = String(body.model);
    state.calls[model] = (state.calls[model] ?? 0) + 1;
    state.lastBody[model] = body;
    state.lastHeaders[model] = req.headers;

    if (req.headers.authorization !== "Bearer sk-mock-openai") {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Incorrect API key", code: "invalid_api_key" } }));
      return;
    }
    if (model === "fail-500") { res.writeHead(500); res.end("boom"); return; }
    if (model === "quota") {
      res.writeHead(429, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "You exceeded your current quota", code: "insufficient_quota" } }));
      return;
    }
    if (model === "bad-request") {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid 'messages[0].role'", code: "invalid_value" } }));
      return;
    }
    if (model === "slow") await sleep(1000);
    if (model === "hang") await sleep(10_000);

    const content = `merhaba:${model}`;
    if (body.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const base = { id: "c1", object: "chat.completion.chunk", created: 1, model };
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: "assistant", content: "" }, finish_reason: null }] })}\n\n`);
      for (const part of ["mer", "haba", `:${model}`]) {
        await sleep(20);
        res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { content: part }, finish_reason: null }] })}\n\n`);
      }
      if (model === "stream-break") { res.destroy(); return; }
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
      if ((body.stream_options as { include_usage?: boolean })?.include_usage) {
        res.write(`data: ${JSON.stringify({ ...base, choices: [], usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 } })}\n\n`);
      }
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: "c1", object: "chat.completion", created: 1, model,
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
    }));
  });
  return new Promise((r) => srv.listen(port, "127.0.0.1", () => r(srv)));
}

export function startMockAnthropic(port: number, state: MockState): Promise<Server> {
  const srv = createServer(async (req, res) => {
    if (req.url !== "/v1/messages") { res.writeHead(404); res.end(); return; }
    const body = await readJson(req);
    const model = String(body.model);
    state.calls[`anth:${model}`] = (state.calls[`anth:${model}`] ?? 0) + 1;
    state.lastBody[`anth:${model}`] = body;
    state.lastHeaders[`anth:${model}`] = req.headers;
    if (req.headers["x-api-key"] !== "sk-ant-mock") {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }));
      return;
    }
    if (body.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      const ev = (event: string, data: unknown) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      ev("message_start", { type: "message_start", message: { id: "msg_1", usage: { input_tokens: 20, output_tokens: 1 } } });
      ev("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
      for (const t of ["Selam", " dünya"]) {
        await sleep(15);
        ev("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: t } });
      }
      ev("content_block_stop", { type: "content_block_stop", index: 0 });
      ev("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 9 } });
      ev("message_stop", { type: "message_stop" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: "msg_1", type: "message", role: "assistant", model,
      content: [{ type: "text", text: "Selam dünya" }],
      stop_reason: "end_turn",
      usage: { input_tokens: 30, output_tokens: 10 },
    }));
  });
  return new Promise((r) => srv.listen(port, "127.0.0.1", () => r(srv)));
}
