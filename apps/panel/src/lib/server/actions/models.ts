"use server";
import { z } from "zod";
import { decryptSecret, encryptSecret } from "@aip/core/crypto";
import { db } from "../db";
import { env } from "../env";
import { audit } from "../audit";
import { ActionError, defineAction } from "../action";
import { bool, jsonObject, optNumber, optText, reqNumber, reqText, uuid, uuidList } from "../schema-helpers";

const PATHS = ["/modeller", "/"];

/* ============================================================
   SAĞLAYICILAR
   ============================================================ */

const providerSchema = z.object({
  id: z.preprocess((v) => (v === "" ? undefined : v), uuid.optional()),
  name: reqText("Ad", 80),
  kind: z.enum(["openai", "anthropic", "translator"], { error: "Tür seç" }),
  base_url: reqText("Adres", 500).refine((u) => {
    try { const x = new URL(u); return x.protocol === "http:" || x.protocol === "https:"; } catch { return false; }
  }, "Geçerli bir adres yaz (http:// veya https:// ile)"),
  api_key: optText(2000),
  clear_key: bool,
  extra_headers: jsonObject("Ek başlıklar").refine(
    (o) => Object.values(o).every((v) => typeof v === "string"), "Ek başlık değerleri metin olmalı"),
  timeout_sec: reqNumber("Zaman aşımı", { min: 1, max: 1800, int: true }),
  is_enabled: bool,
});

export const saveProvider = defineAction({
  role: "admin", schema: providerSchema, notify: true, revalidate: PATHS,
  unique: "Bu isimde bir sağlayıcı zaten var.",
  success: (r: { created: boolean }) => (r.created ? "Sağlayıcı eklendi" : "Sağlayıcı güncellendi"),
  run: async (v, user) => {
    const sql = db();
    const base_url = v.base_url.replace(/\/+$/, "");
    const headers = v.extra_headers as Record<string, string>;
    if (v.id) {
      const enc = v.api_key ? encryptSecret(v.api_key, env.masterKey) : null;
      const r = await sql`
        update providers set name = ${v.name}, kind = ${v.kind}, base_url = ${base_url},
          api_key_enc = case when ${v.clear_key}::boolean then null when ${enc}::text is not null then ${enc}::text else api_key_enc end,
          extra_headers = ${headers as never}, timeout_ms = ${v.timeout_sec * 1000}, is_enabled = ${v.is_enabled}, updated_at = now()
        where id = ${v.id}`;
      if (r.count === 0) throw new ActionError("Sağlayıcı bulunamadı.");
      await audit(user, "provider_updated", { type: "provider", id: v.id }, { name: v.name, key_changed: !!v.api_key || v.clear_key });
      return { created: false };
    }
    const enc = v.api_key ? encryptSecret(v.api_key, env.masterKey) : null;
    const [row] = await sql`
      insert into providers (name, kind, base_url, api_key_enc, extra_headers, timeout_ms, is_enabled)
      values (${v.name}, ${v.kind}, ${base_url}, ${enc}, ${headers as never}, ${v.timeout_sec * 1000}, ${v.is_enabled})
      returning id`;
    if (v.kind === "translator") {
      // Çeviri motoru tek model sunar; hatlarda seçilebilsin diye model kaydını kendimiz açarız.
      await sql`insert into models (provider_id, name, display_name, input_per_m, output_per_m, max_concurrency)
                values (${row!.id as string}, 'madlad400-3b-int8', ${`MADLAD-400 3B · ${v.name}`}, 0, 0, 0)
                on conflict do nothing`;
    }
    await audit(user, "provider_created", { type: "provider", id: row!.id as string }, { name: v.name, kind: v.kind });
    return { created: true };
  },
});

const toggleSchema = z.object({ id: uuid, enabled: bool });

export const toggleProvider = defineAction({
  role: "admin", schema: toggleSchema, notify: true, revalidate: PATHS,
  success: (on: boolean) => (on ? "Sağlayıcı açıldı" : "Sağlayıcı kapatıldı"),
  run: async (v, user) => {
    await db()`update providers set is_enabled = ${v.enabled}, updated_at = now() where id = ${v.id}`;
    await audit(user, v.enabled ? "provider_enabled" : "provider_disabled", { type: "provider", id: v.id });
    return v.enabled;
  },
});

export const deleteProvider = defineAction({
  role: "admin", schema: z.object({ id: uuid }), notify: true, revalidate: PATHS,
  inUse: "Bu sağlayıcıya bağlı modeller var. Önce o modelleri sil.",
  success: "Sağlayıcı silindi",
  run: async (v, user) => {
    const [p] = await db()`delete from providers where id = ${v.id} returning name`;
    if (!p) throw new ActionError("Sağlayıcı bulunamadı.");
    await audit(user, "provider_deleted", { type: "provider", id: v.id }, { name: p.name });
  },
});

/** Sağlayıcıya bağlanıp model listesini çek (anahtar doğru mu?) */
export const testProvider = defineAction({
  role: "admin", schema: z.object({ id: uuid }),
  success: (r: { count: number }) => `Bağlantı başarılı — ${r.count} model bulundu`,
  run: async (v) => {
    const [p] = await db()`select kind, base_url, api_key_enc, extra_headers, timeout_ms from providers where id = ${v.id}`;
    if (!p) throw new ActionError("Sağlayıcı bulunamadı.");
    let key: string | null = null;
    if (p.api_key_enc) {
      try { key = decryptSecret(p.api_key_enc as string, env.masterKey); }
      catch { throw new ActionError("Kayıtlı anahtar çözülemedi (MASTER_KEY değişmiş olabilir). Anahtarı yeniden gir."); }
    }
    const base = String(p.base_url).replace(/\/+$/, "");
    const headers: Record<string, string> = { ...(p.extra_headers as Record<string, string>) };
    let url: string;
    if (p.kind === "translator") {
      url = `${base}/health`;
      if (key) headers.authorization = `Bearer ${key}`;
      let res: Response;
      try { res = await fetch(url, { headers, signal: AbortSignal.timeout(10_000) }); }
      catch (e) {
        const c = (e as { cause?: { code?: string } }).cause?.code;
        throw new ActionError(`Çeviri motoruna ulaşılamadı${c ? ` (${c})` : ""}. Servis çalışıyor mu?`);
      }
      const h = await res.json().catch(() => ({})) as { status?: string; model?: string; detail?: string };
      if (!res.ok) throw new ActionError(`Çeviri motoru ${res.status} döndü`);
      if (h.status !== "ready") {
        const st: Record<string, string> = { downloading: "model indiriliyor", loading: "model yükleniyor", starting: "başlıyor", error: `hata: ${h.detail ?? "?"}` };
        throw new ActionError(`Motora ulaşıldı ama hazır değil (${st[h.status ?? ""] ?? h.status}). Birkaç dakika sonra tekrar dene.`);
      }
      return { count: 1, ids: [h.model ?? "model"] };
    } else if (p.kind === "anthropic") {
      url = base.endsWith("/v1") ? `${base}/models` : `${base}/v1/models`;
      if (key) headers["x-api-key"] = key;
      headers["anthropic-version"] = "2023-06-01";
    } else {
      url = `${base}/models`;
      if (key) headers.authorization = `Bearer ${key}`;
    }
    let res: Response;
    try {
      res = await fetch(url, { headers, signal: AbortSignal.timeout(Math.min(20_000, Number(p.timeout_ms))) });
    } catch (e) {
      const c = (e as { cause?: { code?: string } }).cause?.code;
      throw new ActionError(`Sağlayıcıya ulaşılamadı${c ? ` (${c})` : ""}. Adresi ve ağ erişimini kontrol et.`);
    }
    const text = await res.text();
    if (!res.ok) {
      let msg = text.slice(0, 200);
      try { const j = JSON.parse(text); msg = j?.error?.message ?? j?.message ?? msg; } catch { /* düz metin */ }
      if (res.status === 401 || res.status === 403) throw new ActionError(`Anahtar reddedildi (${res.status}): ${msg}`);
      throw new ActionError(`Sağlayıcı ${res.status} döndü: ${msg}`);
    }
    let ids: string[] = [];
    try {
      const j = JSON.parse(text);
      const arr = Array.isArray(j?.data) ? j.data : Array.isArray(j?.models) ? j.models : [];
      ids = arr.map((m: { id?: string; name?: string; model?: string }) => m.id ?? m.name ?? m.model).filter(Boolean).slice(0, 300);
    } catch { /* liste yok */ }
    return { count: ids.length, ids };
  },
});

/* ============================================================
   MODELLER
   ============================================================ */

const overridesSchema = jsonObject("İstek düzeltmeleri").superRefine((o, ctx) => {
  const allowed = new Set(["drop", "rename", "set"]);
  for (const k of Object.keys(o)) if (!allowed.has(k)) ctx.addIssue({ code: "custom", message: `Bilinmeyen anahtar: '${k}' (drop, rename, set kullanılabilir)` });
  const d = (o as { drop?: unknown }).drop;
  if (d !== undefined && !(Array.isArray(d) && d.every((x) => typeof x === "string"))) ctx.addIssue({ code: "custom", message: "'drop' metin dizisi olmalı" });
  const r = (o as { rename?: unknown }).rename;
  if (r !== undefined && !(r && typeof r === "object" && !Array.isArray(r) && Object.values(r).every((x) => typeof x === "string"))) ctx.addIssue({ code: "custom", message: "'rename' metin→metin eşlemesi olmalı" });
  const s = (o as { set?: unknown }).set;
  if (s !== undefined && !(s && typeof s === "object" && !Array.isArray(s))) ctx.addIssue({ code: "custom", message: "'set' bir nesne olmalı" });
});

const modelSchema = z.object({
  id: z.preprocess((v) => (v === "" ? undefined : v), uuid.optional()),
  provider_id: uuid,
  name: reqText("Model adı", 200),
  display_name: optText(120),
  input_per_m: optNumber("Giriş fiyatı", { min: 0, max: 100000 }),
  output_per_m: optNumber("Çıkış fiyatı", { min: 0, max: 100000 }),
  max_concurrency: optNumber("Eşzamanlı istek", { min: 0, max: 10000, int: true }),
  queue_timeout_sec: optNumber("Kuyruk bekleme süresi", { min: 0, max: 600 }),
  request_overrides: overridesSchema,
  is_enabled: bool,
});

export const saveModel = defineAction({
  role: "admin", schema: modelSchema, notify: true, revalidate: PATHS,
  unique: "Bu sağlayıcıda aynı isimde bir model zaten var.",
  inUse: "Seçilen sağlayıcı bulunamadı.",
  success: (r: { created: boolean }) => (r.created ? "Model eklendi" : "Model güncellendi"),
  run: async (v, user) => {
    const sql = db();
    const row = {
      provider_id: v.provider_id,
      name: v.name,
      display_name: v.display_name,
      input_per_m: v.input_per_m ?? 0,
      output_per_m: v.output_per_m ?? 0,
      max_concurrency: v.max_concurrency ?? 0,
      queue_timeout_ms: Math.round((v.queue_timeout_sec ?? 30) * 1000),
      request_overrides: v.request_overrides as never,
      is_enabled: v.is_enabled,
    };
    if (v.id) {
      const r = await sql`update models set ${sql(row)}, updated_at = now() where id = ${v.id}`;
      if (r.count === 0) throw new ActionError("Model bulunamadı.");
      await audit(user, "model_updated", { type: "model", id: v.id }, { name: v.name });
      return { created: false };
    }
    const [m] = await sql`insert into models ${sql(row)} returning id`;
    await audit(user, "model_created", { type: "model", id: m!.id as string }, { name: v.name });
    return { created: true };
  },
});

export const toggleModel = defineAction({
  role: "admin", schema: toggleSchema, notify: true, revalidate: PATHS,
  success: (on: boolean) => (on ? "Model açıldı" : "Model kapatıldı"),
  run: async (v, user) => {
    await db()`update models set is_enabled = ${v.enabled}, updated_at = now() where id = ${v.id}`;
    await audit(user, v.enabled ? "model_enabled" : "model_disabled", { type: "model", id: v.id });
    return v.enabled;
  },
});

export const deleteModel = defineAction({
  role: "admin", schema: z.object({ id: uuid }), notify: true, revalidate: PATHS,
  success: "Model silindi",
  run: async (v, user) => {
    const [used] = await db()`select pl.name as pipeline, s.name as step from pipeline_steps s join pipelines pl on pl.id = s.pipeline_id
                              where s.config->>'engine_model_id' = ${v.id} limit 1`;
    if (used) throw new ActionError(`Bu motor “${used.pipeline}” hattının “${used.step}” adımında kullanılıyor. Önce adımdan kaldır.`);
    const [m] = await db()`delete from models where id = ${v.id} returning name`;
    if (!m) throw new ActionError("Model bulunamadı.");
    await audit(user, "model_deleted", { type: "model", id: v.id }, { name: m.name });
  },
});

/* ============================================================
   ROTALAR (takma adlar)
   ============================================================ */

const routeSchema = z.object({
  id: z.preprocess((v) => (v === "" ? undefined : v), uuid.optional()),
  alias: reqText("Takma ad", 100).refine((a) => /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(a),
    "Takma ad harf/rakamla başlamalı; yalnızca harf, rakam ve . _ : / - içerebilir"),
  description: optText(300),
  targets: uuidList.refine((a) => a.length > 0, "En az bir model seç").refine((a) => new Set(a).size === a.length, "Aynı model iki kez seçilemez"),
  is_default: bool,
  is_enabled: bool,
});

export const saveRoute = defineAction({
  role: "admin", schema: routeSchema, notify: true, revalidate: PATHS.concat("/projeler"),
  unique: "Bu takma ad zaten kullanılıyor.",
  inUse: "Seçilen modellerden biri bulunamadı.",
  success: (r: { created: boolean }) => (r.created ? "Takma ad oluşturuldu" : "Takma ad güncellendi"),
  run: async (v, user) => {
    let id = v.id;
    if (v.targets.length) {
      const [t] = await db()`select 1 from models m join providers p on p.id = m.provider_id
                             where m.id in ${db()(v.targets)} and p.kind = 'translator' limit 1`;
      if (t) throw new ActionError("Çeviri motoru bir takma ada eklenemez; işlem hattındaki çeviri adımından seçilir.");
    }
    await db().begin(async (tx) => {
      if (v.is_default) await tx`update routes set is_default = false where is_default and id is distinct from ${v.id ?? null}::uuid`;
      if (id) {
        // Takma adın adı değiştiyse işlem hattı adımlarındaki başvuruları da güncelle
        const [old] = await tx`select alias from routes where id = ${id}`;
        if (old && (old.alias as string).toLowerCase() !== v.alias.toLowerCase()) {
          await tx`update pipeline_steps set config = jsonb_set(config, '{route_alias}', to_jsonb(${v.alias}::text)), updated_at = now()
                   where lower(config->>'route_alias') = lower(${old.alias as string})`;
          await tx`update pipeline_steps set config = jsonb_set(config, '{fallback_route_alias}', to_jsonb(${v.alias}::text)), updated_at = now()
                   where lower(config->>'fallback_route_alias') = lower(${old.alias as string})`;
        }
        const r = await tx`update routes set alias = ${v.alias}, description = ${v.description}, is_default = ${v.is_default},
          is_enabled = ${v.is_enabled}, updated_at = now() where id = ${id}`;
        if (r.count === 0) throw new ActionError("Takma ad bulunamadı.");
        await tx`delete from route_targets where route_id = ${id}`;
      } else {
        const [r] = await tx`insert into routes (alias, description, is_default, is_enabled)
          values (${v.alias}, ${v.description}, ${v.is_default}, ${v.is_enabled}) returning id`;
        id = r!.id as string;
      }
      const rows = v.targets.map((m, i) => ({ route_id: id!, model_id: m, position: i }));
      await tx`insert into route_targets ${tx(rows, "route_id", "model_id", "position")}`;
    });
    await audit(user, v.id ? "route_updated" : "route_created", { type: "route", id }, { alias: v.alias, targets: v.targets.length });
    return { created: !v.id };
  },
});

export const toggleRoute = defineAction({
  role: "admin", schema: toggleSchema, notify: true, revalidate: PATHS,
  success: (on: boolean) => (on ? "Takma ad açıldı" : "Takma ad kapatıldı"),
  run: async (v, user) => {
    await db()`update routes set is_enabled = ${v.enabled}, updated_at = now() where id = ${v.id}`;
    await audit(user, v.enabled ? "route_enabled" : "route_disabled", { type: "route", id: v.id });
    return v.enabled;
  },
});

export const deleteRoute = defineAction({
  role: "admin", schema: z.object({ id: uuid }), notify: true, revalidate: PATHS.concat("/projeler"),
  success: "Takma ad silindi",
  run: async (v, user) => {
    const [used] = await db()`select pl.name as pipeline, s.name as step from pipeline_steps s join pipelines pl on pl.id = s.pipeline_id
                              join routes r on r.id = ${v.id}
                              where lower(s.config->>'route_alias') = lower(r.alias) or lower(s.config->>'fallback_route_alias') = lower(r.alias) limit 1`;
    if (used) throw new ActionError(`Bu takma ad “${used.pipeline}” hattının “${used.step}” adımında kullanılıyor. Önce adımda başka bir model seç.`);
    const [r] = await db()`delete from routes where id = ${v.id} returning alias`;
    if (!r) throw new ActionError("Takma ad bulunamadı.");
    await audit(user, "route_deleted", { type: "route", id: v.id }, { alias: r.alias });
  },
});

/* ============================================================
   DENEME — geçit üzerinden gerçek istek
   ============================================================ */

const testSchema = z.object({
  model_id: z.preprocess((v) => (v === "" ? undefined : v), uuid.optional()),
  alias: optText(100),
  prompt: reqText("Mesaj", 4000),
  system: optText(4000),
});

export const testCompletion = defineAction({
  role: "admin", schema: testSchema,
  success: "Yanıt alındı",
  run: async (v, user) => {
    const messages = [
      ...(v.system ? [{ role: "system", content: v.system }] : []),
      { role: "user", content: v.prompt },
    ];
    const body: Record<string, unknown> = { messages, max_tokens: 512 };
    if (v.model_id) body.model_id = v.model_id;
    else body.model = v.alias ?? "default";
    const t0 = Date.now();
    let res: Response;
    try {
      res = await fetch(`${env.gatewayInternalUrl}/internal/test`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-internal-token": env.internalToken },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(180_000),
      });
    } catch {
      throw new ActionError("Geçide ulaşılamadı. Geçit servisi çalışıyor mu?");
    }
    const j = await res.json().catch(() => ({})) as {
      choices?: Array<{ message?: { content?: string } }>; usage?: { prompt_tokens?: number; completion_tokens?: number };
      error?: { message?: string; code?: string };
    };
    await audit(user, "model_tested", { type: v.model_id ? "model" : "route", id: v.model_id ?? v.alias }, { status: res.status });
    if (!res.ok) throw new ActionError(j.error?.message ?? `Geçit ${res.status} döndü`);
    return {
      content: j.choices?.[0]?.message?.content ?? "",
      ms: Date.now() - t0,
      tokens_in: j.usage?.prompt_tokens ?? 0,
      tokens_out: j.usage?.completion_tokens ?? 0,
      model: res.headers.get("x-aip-model") ?? "",
      provider: decodeURIComponent(res.headers.get("x-aip-provider") ?? ""),
      fallback: res.headers.get("x-aip-fallback") === "1",
    };
  },
});
