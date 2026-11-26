import { randomUUID } from "node:crypto";
import {
  fillTemplate, missingNumbers, normalizeOutput, OutputError, schemaInstruction,
  type AiJsonConfig, type OutputField, type TranslateConfig,
} from "@aip/core/pipeline";
import type { ModelRow } from "@aip/core/types";
import type { ChatService } from "../chat.ts";
import type { ConfigStore, ProjectRuntime, ProviderRuntime } from "../config.ts";
import type { RequestSink } from "../sink.ts";
import type { SpendTracker } from "../budget.ts";
import { UpstreamError } from "../errors.ts";
import { engineTranslate } from "../providers/translator.ts";
import { costOf } from "../chat.ts";

/** Görev hatası: `retry` yanlışsa tekrar denenmez, doğrudan başarısız olur */
export class TaskError extends Error {
  /**
   * @param noCharge  true ise bu bekletme deneme hakkından düşülmez
   *                  (ör. bütçe doldu: hata modelde değil, bütçe açılınca devam edilmeli)
   */
  constructor(message: string, public code: string, public retry: boolean, public delayMs?: number, public noCharge = false) { super(message); }
}

export interface TaskOutput {
  /** job_tasks.result (ayrıntı + uyarılar) */
  result: Record<string, unknown>;
  /** jobs.result içine yazılacak temiz sonuç */
  publicResult: Record<string, unknown>;
  engine: string;
  /** Başarılı ama dikkat edilmesi gereken durum (ör. yedeğe neden geçildi); panelde ve API'de görünür */
  note?: string;
}

interface Deps { chat: ChatService; config: ConfigStore; sink: RequestSink; spend: SpendTracker }

const UNSUPPORTED_PARAM = /unsupported (parameter|value)|not supported|does not support|unrecognized request argument|unknown (parameter|field)|extra inputs are not permitted/i;

/**
 * Geçidin kendi sohbet servisini çağır: yönlendirme, yedek zinciri,
 * bütçe, kayıt ve maliyet hesabı aynen geçerli.
 *
 * Model bir parametreyi reddederse (ör. akıl yürüten modellerde
 * temperature) o parametre çıkarılıp bir kez daha denenir.
 */
async function chatJson(d: Deps, project: ProjectRuntime, body: Record<string, unknown>, signal: AbortSignal): Promise<{ content: string; model: string }> {
  let b = { ...body };
  for (let i = 0; i < 3; i++) {
    const out = await d.chat.handle({
      requestId: randomUUID(), source: "job", project, key: null, body: b, clientIp: null, signal,
    });
    if (out.kind !== "json") throw new TaskError("Beklenmeyen akış yanıtı", "unexpected_stream", true);
    if (out.status === 200) {
      const j = out.body as { choices?: Array<{ message?: { content?: unknown } }>; model?: string };
      const content = j.choices?.[0]?.message?.content;
      if (typeof content !== "string" || !content.trim()) throw new TaskError("Model boş yanıt döndürdü", "empty_output", true);
      return { content, model: out.headers["x-aip-model"] ?? String(j.model ?? "") };
    }
    const err = (out.body as { error?: { message?: string; code?: string } }).error ?? {};
    const msg = err.message ?? `HTTP ${out.status}`;
    if (out.status === 400 && UNSUPPORTED_PARAM.test(msg)) {
      if ("temperature" in b && /temperature/i.test(msg)) { const { temperature: _t, ...rest } = b; b = rest; continue; }
      if ("max_completion_tokens" in b && /max_completion_tokens/i.test(msg)) {
        const { max_completion_tokens: m, ...rest } = b; b = { ...rest, max_tokens: m }; continue;
      }
      if ("response_format" in b && /response_format|json/i.test(msg)) { const { response_format: _r, ...rest } = b; b = rest; continue; }
    }
    if (err.code === "budget_exceeded") throw new TaskError(msg, "budget_exceeded", true, 15 * 60_000, true);
    if (err.code === "gateway_disabled" || err.code === "project_disabled") throw new TaskError(msg, err.code, true, 60_000, true);
    if (out.status === 429 || out.status >= 500 || out.status === 499) throw new TaskError(msg, err.code ?? `http_${out.status}`, true);
    throw new TaskError(msg, err.code ?? `http_${out.status}`, false);
  }
  throw new TaskError("Model isteği parametre uyumsuzluğu nedeniyle tamamlanamadı", "unsupported_params", false);
}

/* ============================================================
   AI ADIMI (JSON çıktı)
   ============================================================ */

export async function runAiStep(d: Deps, project: ProjectRuntime, cfg: AiJsonConfig, input: Record<string, unknown>, signal: AbortSignal): Promise<TaskOutput> {
  const body: Record<string, unknown> = {
    model: cfg.route_alias,
    messages: [
      { role: "system", content: `${cfg.system_prompt.trim()}\n\n${schemaInstruction(cfg.fields)}` },
      { role: "user", content: fillTemplate(cfg.user_template, input, cfg.max_input_chars) },
    ],
    response_format: { type: "json_object" },
    max_completion_tokens: cfg.max_output_tokens,
  };
  if (cfg.temperature != null) body.temperature = cfg.temperature;
  const r = await chatJson(d, project, body, signal);
  let out: Record<string, unknown>;
  try { out = normalizeOutput(r.content, cfg.fields); }
  catch (e) { throw new TaskError((e as Error).message, "invalid_output", true, 5_000); }
  return { result: out, publicResult: out, engine: r.model };
}

/* ============================================================
   ÇEVİRİ ADIMI
   ============================================================ */

/** Metni paragraflara böl; ayraçları koru ki birleştirince yapı bozulmasın */
function splitParagraphs(s: string): { parts: string[]; seps: string[] } {
  const tokens = s.split(/(\n\s*\n|\n)/);
  const parts: string[] = [];
  const seps: string[] = [];
  for (let i = 0; i < tokens.length; i += 2) {
    parts.push(tokens[i] ?? "");
    seps.push(tokens[i + 1] ?? "");
  }
  return { parts, seps };
}

function engineFor(d: Deps, modelId: string | null): { model: ModelRow; provider: ProviderRuntime } | null {
  if (!modelId) return null;
  const snap = d.config.get();
  const model = snap.models.get(modelId);
  if (!model || !model.is_enabled) return null;
  const provider = snap.providers.get(model.provider_id);
  if (!provider || !provider.is_enabled || provider.kind !== "translator" || provider.keyError) return null;
  return { model, provider };
}

async function translateWithEngine(
  d: Deps, project: ProjectRuntime, eng: { model: ModelRow; provider: ProviderRuntime },
  fields: Record<string, string>, src: string, lang: string, beam: number, signal: AbortSignal,
): Promise<Record<string, string>> {
  // Tüm alanların paragrafları tek istekte: motor kendi içinde toplu çevirir
  const layout: Array<{ field: string; seps: string[]; idx: number[] }> = [];
  const texts: string[] = [];
  for (const [field, value] of Object.entries(fields)) {
    const { parts, seps } = splitParagraphs(value);
    const idx: number[] = [];
    for (const p of parts) {
      if (p.trim()) { idx.push(texts.length); texts.push(p.trim()); }
      else idx.push(-1);
    }
    layout.push({ field, seps, idx });
  }
  const t0 = Date.now();
  const rec = baseRecord(project, eng.model, eng.provider);
  try {
    const r = await engineTranslate(eng.provider, texts, src, lang, beam, signal);
    rec.status = "success"; rec.http_status = 200;
    rec.tokens_in = r.tokensIn; rec.tokens_out = r.tokensOut;
    rec.cost_usd = costOf(eng.model, r.tokensIn, r.tokensOut);
    const out: Record<string, string> = {};
    for (const l of layout) {
      let s = "";
      l.idx.forEach((ti, i) => { s += (ti >= 0 ? r.translations[ti]!.trim() : "") + (l.seps[i] ?? ""); });
      out[l.field] = s.trim();
    }
    return out;
  } catch (e) {
    const ue = e instanceof UpstreamError ? e : new UpstreamError(String((e as Error).message), "engine_error", true);
    rec.status = "error"; rec.http_status = ue.status ?? 502; rec.error_code = ue.code; rec.error_message = ue.message;
    throw ue;
  } finally {
    rec.latency_ms = Date.now() - t0;
    rec.route_alias = `çeviri:${lang}`;
    if (rec.cost_usd > 0) d.spend.record(project.id, rec.cost_usd);
    d.sink.push(rec);
  }
}

function baseRecord(project: ProjectRuntime, model: ModelRow, provider: ProviderRuntime) {
  return {
    id: randomUUID(), created_at: new Date(), source: "job" as const,
    project_id: project.id, project_name: project.name, api_key_id: null, route_alias: null as string | null,
    provider_id: provider.id, model_id: model.id, provider_name: provider.name, model_name: model.display_name || model.name,
    status: "error" as "success" | "error", http_status: 0, error_code: null as string | null, error_message: null as string | null,
    attempts: [], fallback_used: false, stream: false,
    tokens_in: 0, tokens_out: 0, cost_usd: 0, latency_ms: 0, queue_ms: 0, client_ip: null, body: null,
  };
}

const LANG_NAME: Record<string, string> = {
  en: "English", ru: "Russian", ar: "Arabic", de: "German", fr: "French", es: "Spanish", it: "Italian",
  bg: "Bulgarian", el: "Greek", fa: "Persian", uk: "Ukrainian", az: "Azerbaijani", ka: "Georgian", ro: "Romanian",
  zh: "Chinese", ja: "Japanese", ko: "Korean", pt: "Portuguese", nl: "Dutch", tr: "Turkish",
};

async function translateWithAi(
  d: Deps, project: ProjectRuntime, alias: string, fields: Record<string, string>, src: string, lang: string, signal: AbortSignal,
): Promise<{ out: Record<string, string>; model: string }> {
  const defs: OutputField[] = Object.keys(fields).map((name) => ({ name, type: "string", description: `${name} çevirisi`, required: true }));
  const body = {
    model: alias,
    messages: [
      {
        role: "system",
        content: `You are a professional news translator. Translate every value of the JSON object from ${LANG_NAME[src] ?? src} to ${LANG_NAME[lang] ?? lang}.
Rules: keep the same keys; keep all numbers, dates, names and line breaks exactly; do not add, remove or summarize information; news register.
Return ONLY the JSON object.`,
      },
      { role: "user", content: JSON.stringify(fields) },
    ],
    response_format: { type: "json_object" },
    max_completion_tokens: Math.min(16000, Math.ceil(JSON.stringify(fields).length / 2) + 500),
  };
  const r = await chatJson(d, project, body, signal);
  let out: Record<string, unknown>;
  try { out = normalizeOutput(r.content, defs); }
  catch (e) { throw new TaskError((e as Error).message, "invalid_output", true, 5_000); }
  return { out: out as Record<string, string>, model: r.model };
}

/** Çıktı mantıklı mı? Boş, kaynakla aynı ya da aşırı kısa/uzun çeviriler reddedilir */
function qualityIssues(src: Record<string, string>, out: Record<string, string>, checkNumbers: boolean): string[] {
  const issues: string[] = [];
  for (const [k, v] of Object.entries(src)) {
    const t = out[k] ?? "";
    if (!t.trim()) { issues.push(`${k}: boş çeviri`); continue; }
    if (v.length > 40 && t.trim() === v.trim()) issues.push(`${k}: çevrilmemiş (kaynakla aynı)`);
    const ratio = t.length / Math.max(1, v.length);
    if (v.length > 80 && (ratio < 0.35 || ratio > 3.5)) issues.push(`${k}: uzunluk oranı şüpheli (${ratio.toFixed(2)})`);
    if (checkNumbers) {
      const miss = missingNumbers(v, t);
      if (miss.length > 0) issues.push(`${k}: eksik sayı ${miss.slice(0, 5).join(", ")}`);
    }
  }
  return issues;
}

export async function runTranslateStep(
  d: Deps, project: ProjectRuntime, cfg: TranslateConfig, input: Record<string, unknown>, lang: string,
  attempt: number, maxAttempts: number, signal: AbortSignal,
): Promise<TaskOutput> {
  const fields: Record<string, string> = {};
  for (const f of cfg.fields) {
    const v = input[f];
    if (typeof v === "string" && v.trim()) fields[f] = v;
  }
  if (Object.keys(fields).length === 0) {
    return { result: { not: "Çevrilecek metin yok" }, publicResult: {}, engine: "-" };
  }

  const eng = engineFor(d, cfg.engine_model_id);
  const lastAttempt = attempt >= maxAttempts;
  let engineError: UpstreamError | null = null;
  let issues: string[] = [];

  if (eng) {
    try {
      const out = await translateWithEngine(d, project, eng, fields, cfg.source_lang, lang, cfg.beam_size, signal);
      issues = qualityIssues(fields, out, cfg.check_numbers);
      if (issues.length === 0 || !cfg.fallback_route_alias) {
        return {
          result: { ...out, ...(issues.length ? { _uyarilar: issues } : {}) },
          publicResult: out,
          engine: eng.model.display_name || eng.model.name,
          ...(issues.length ? { note: `Uyarı (yedek yok): ${issues.join("; ")}`.slice(0, 1000) } : {}),
        };
      }
    } catch (e) {
      engineError = e instanceof UpstreamError ? e : new UpstreamError(String((e as Error).message), "engine_error", true);
      // Motor geçici hatada (yeniden başlıyor, model yükleniyor): yedek yoksa ya da "önce motoru bekle"
      // seçiliyse son denemeye kadar motoru tekrar dene; böylece kısa kesintiler AI maliyeti doğurmaz.
      const retryFirst = cfg.engine_retry_first !== false;
      if (!cfg.fallback_route_alias || (retryFirst && engineError.fallback && !lastAttempt)) {
        throw new TaskError(`Çeviri motoru: ${engineError.message}`, engineError.code, engineError.fallback && !lastAttempt, 30_000 * attempt);
      }
    }
  } else if (!cfg.fallback_route_alias) {
    throw new TaskError("Çeviri motoru kapalı veya tanımlı değil, yedek AI modeli de seçilmemiş", "no_engine", false);
  }

  // AI yedeği
  const r = await translateWithAi(d, project, cfg.fallback_route_alias!, fields, cfg.source_lang, lang, signal);
  const why = engineError ? `motor hatası: ${engineError.code}` : eng ? `kalite kontrolü: ${issues.join("; ")}` : "motor kapalı";
  return {
    result: { ...r.out, _yedek: why },
    publicResult: r.out,
    engine: `${r.model} (yedek)`,
    note: `Yedek AI ile çevrildi — ${why}`.slice(0, 1000),
  };
}

export { OutputError };
