"use server";
import { z } from "zod";
import type { TransactionSql } from "postgres";
import { encryptSecret, randomToken } from "@aip/core/crypto";
import {
  KEY_RE, evaluateCondition, newsPipelineTemplate, validateAiConfig, validateCondition, validateTranslateConfig,
  type AiJsonConfig, type StepCondition, type TranslateConfig,
} from "@aip/core/pipeline";
import { db } from "../db";
import { env } from "../env";
import { audit } from "../audit";
import { ActionError, defineAction } from "../action";
import { notifyJobs } from "../redis";
import { bool, optText, optUuid, reqNumber, reqText, slugify, uuid } from "../schema-helpers";

const PATHS = ["/hatlar", "/isler", "/"];

/* ============================================================
   HAT
   ============================================================ */

const createSchema = z.object({
  project_id: uuid,
  name: reqText("Hat adı", 80),
  slug: optText(63),
  template: z.enum(["news", "empty"]),
  eval_alias: optText(100),
  summary_alias: optText(100),
  engine_model_id: optUuid,
  fallback_alias: optText(100),
});

export const createPipeline = defineAction({
  role: "admin", schema: createSchema, notify: true, revalidate: PATHS,
  unique: "Bu projede aynı kısa adla bir hat zaten var.",
  inUse: "Proje bulunamadı.",
  success: "Hat oluşturuldu",
  run: async (v, user) => {
    const slug = slugify(v.slug || v.name);
    let id = "";
    await db().begin(async (tx) => {
      const [p] = await tx`insert into pipelines (project_id, slug, name) values (${v.project_id}, ${slug}, ${v.name}) returning id`;
      id = p!.id as string;
      if (v.template === "news") {
        if (!v.eval_alias) throw new ActionError("Değerlendirme için bir model (takma ad) seç.");
        const steps = newsPipelineTemplate({
          evalAlias: v.eval_alias,
          summaryAlias: v.summary_alias || v.eval_alias,
          engineModelId: v.engine_model_id,
          fallbackAlias: v.fallback_alias || null,
        });
        if (!v.engine_model_id && !v.fallback_alias) {
          // Motor ve yedek yoksa çeviri adımı kapalı başlar (geçersiz yapılandırma ile çalışmasın)
          const tr = steps.find((s) => s.kind === "translate")!;
          tr.is_enabled = false;
        }
        for (const [i, s] of steps.entries()) {
          await tx`insert into pipeline_steps (pipeline_id, key, name, kind, position, is_enabled, config, condition)
            values (${id}, ${s.key}, ${s.name}, ${s.kind}, ${i}, ${s.is_enabled}, ${s.config as never}, ${s.condition as never})`;
        }
      }
    });
    await audit(user, "pipeline_created", { type: "pipeline", id }, { name: v.name, template: v.template });
    return { id };
  },
});

const updateSchema = z.object({
  id: uuid,
  name: reqText("Hat adı", 80),
  slug: reqText("Kısa ad", 63),
  description: optText(500),
  default_priority: reqNumber("Öncelik", { min: -100, max: 100, int: true }),
  callback_url: optText(500).refine((u) => {
    if (!u) return true;
    try { const x = new URL(u); return x.protocol === "https:" || x.protocol === "http:"; } catch { return false; }
  }, "Geçerli bir adres yaz (https://…)"),
  is_enabled: bool,
});

export const updatePipeline = defineAction({
  role: "admin", schema: updateSchema, notify: true, revalidate: PATHS,
  unique: "Bu projede aynı kısa adla bir hat zaten var.",
  success: "Hat kaydedildi",
  run: async (v, user) => {
    const slug = slugify(v.slug);
    const r = await db()`update pipelines set name = ${v.name}, slug = ${slug}, description = ${v.description},
      default_priority = ${v.default_priority}, callback_url = ${v.callback_url}, is_enabled = ${v.is_enabled}, updated_at = now()
      where id = ${v.id}`;
    if (r.count === 0) throw new ActionError("Hat bulunamadı.");
    await audit(user, "pipeline_updated", { type: "pipeline", id: v.id }, { name: v.name });
  },
});

export const togglePipeline = defineAction({
  role: "admin", schema: z.object({ id: uuid, enabled: bool }), notify: true, revalidate: PATHS,
  success: (on: boolean) => (on ? "Hat açıldı — yeni işler kabul ediliyor" : "Hat kapatıldı — yeni işler reddedilir, sıradakiler bekler"),
  run: async (v, user) => {
    await db()`update pipelines set is_enabled = ${v.enabled}, updated_at = now() where id = ${v.id}`;
    await audit(user, v.enabled ? "pipeline_enabled" : "pipeline_disabled", { type: "pipeline", id: v.id });
    if (v.enabled) await notifyJobs();
    return v.enabled;
  },
});

export const regenerateWebhookSecret = defineAction({
  role: "admin", schema: z.object({ id: uuid }), notify: true, revalidate: PATHS,
  success: "Yeni webhook anahtarı oluşturuldu — şimdi kopyala",
  run: async (v, user) => {
    const secret = `whsec_${randomToken(24)}`;
    const r = await db()`update pipelines set callback_secret_enc = ${encryptSecret(secret, env.masterKey)}, updated_at = now() where id = ${v.id}`;
    if (r.count === 0) throw new ActionError("Hat bulunamadı.");
    await audit(user, "pipeline_secret_rotated", { type: "pipeline", id: v.id });
    return { secret };
  },
});

export const deletePipeline = defineAction({
  role: "admin", schema: z.object({ id: uuid }), notify: true, revalidate: PATHS,
  success: "Hat silindi",
  run: async (v, user) => {
    let name = "";
    await db().begin(async (tx) => {
      // İşler önce silinir (görevleri kendiliğinden gider); hat silinince sahipsiz iş kalmasın
      await tx`delete from jobs where pipeline_id = ${v.id}`;
      const [p] = await tx`delete from pipelines where id = ${v.id} returning name`;
      if (!p) throw new ActionError("Hat bulunamadı.");
      name = p.name as string;
    });
    const p = { name };
    await audit(user, "pipeline_deleted", { type: "pipeline", id: v.id }, { name: p.name });
  },
});

/* ============================================================
   ADIMLAR
   ============================================================ */

async function otherSteps(pipelineId: string, exceptId: string | null) {
  const rows = await db()`select id, key, kind, config from pipeline_steps where pipeline_id = ${pipelineId}`;
  return rows.filter((r) => r.id !== exceptId) as unknown as Array<{ id: string; key: string; kind: string; config: AiJsonConfig }>;
}

function parseJson<T>(raw: string | null | undefined, label: string): T | null {
  if (!raw) return null;
  try { return JSON.parse(raw) as T; } catch { throw new ActionError(`${label} okunamadı`); }
}

async function checkCondition(pipelineId: string, stepId: string | null, key: string, c: StepCondition | null): Promise<void> {
  if (!c) return;
  const others = await otherSteps(pipelineId, stepId);
  const err = validateCondition(c, key, others.map((o) => o.key));
  if (err) throw new ActionError(err);
  const dep = others.find((o) => o.key === c.step)!;
  if (dep.kind !== "ai_json") throw new ActionError("Koşul yalnızca bir AI adımının sonucuna bağlanabilir.");
  const field = (dep.config.fields ?? []).find((f) => f.name === c.field);
  if (!field) throw new ActionError(`'${c.step}' adımında '${c.field}' alanı yok.`);
  if (field.type === "integer" && typeof c.value !== "number") throw new ActionError("Bu alan sayı; koşul değeri sayı olmalı.");
  if (field.type === "boolean" && typeof c.value !== "boolean") throw new ActionError("Bu alan evet/hayır; koşul değeri de öyle olmalı.");
  // Döngü: A → B → A
  if (c.step === key) throw new ActionError("Bir adım kendine bağlanamaz.");
  const chain = await db()`select key, condition from pipeline_steps where pipeline_id = ${pipelineId}`;
  const condOf = new Map(chain.map((r) => [r.key as string, (r.condition as StepCondition | null)?.step ?? null]));
  condOf.set(key, c.step);
  let cur: string | null = c.step;
  for (let i = 0; i < 20 && cur; i++) {
    if (cur === key) throw new ActionError("Adımlar birbirine döngüsel olarak bağlanamaz.");
    cur = condOf.get(cur) ?? null;
  }
}

const stepSchema = z.object({
  pipeline_id: uuid,
  id: z.preprocess((v) => (v === "" ? undefined : v), uuid.optional()),
  key: reqText("Adım anahtarı", 40).refine((k) => KEY_RE.test(k), "Anahtar küçük harfle başlamalı; yalnızca küçük harf, rakam ve alt çizgi"),
  name: reqText("Adım adı", 80),
  kind: z.enum(["ai_json", "translate"]),
  is_enabled: bool,
  config_json: reqText("Yapılandırma", 100_000),
  condition_json: optText(2_000),
});

export const saveStep = defineAction({
  role: "admin", schema: stepSchema, notify: true, revalidate: PATHS,
  unique: "Bu hatta aynı anahtarla bir adım zaten var.",
  success: (r: { created: boolean }) => (r.created ? "Adım eklendi" : "Adım kaydedildi"),
  run: async (v, user) => {
    const config = parseJson<AiJsonConfig | TranslateConfig>(v.config_json, "Yapılandırma")!;
    const condition = parseJson<StepCondition>(v.condition_json, "Koşul");
    const err = v.kind === "ai_json" ? validateAiConfig(config as AiJsonConfig) : validateTranslateConfig(config as TranslateConfig);
    if (err) throw new ActionError(err);
    if (v.kind === "ai_json") {
      const alias = (config as AiJsonConfig).route_alias;
      const [r] = await db()`select 1 from routes where lower(alias) = lower(${alias})`;
      if (!r) throw new ActionError(`'${alias}' adında bir takma ad yok.`);
    } else {
      const c = config as TranslateConfig;
      if (c.engine_model_id) {
        const [m] = await db()`select p.kind from models m join providers p on p.id = m.provider_id where m.id = ${c.engine_model_id}`;
        if (!m || m.kind !== "translator") throw new ActionError("Seçilen çeviri motoru bulunamadı.");
      }
      if (c.fallback_route_alias) {
        const [r] = await db()`select 1 from routes where lower(alias) = lower(${c.fallback_route_alias})`;
        if (!r) throw new ActionError(`'${c.fallback_route_alias}' adında bir takma ad yok.`);
      }
    }
    await checkCondition(v.pipeline_id, v.id ?? null, v.key, condition);

    if (v.id) {
      const [old] = await db()`select key from pipeline_steps where id = ${v.id} and pipeline_id = ${v.pipeline_id}`;
      if (!old) throw new ActionError("Adım bulunamadı.");
      await db().begin(async (tx) => {
        await tx`update pipeline_steps set key = ${v.key}, name = ${v.name}, is_enabled = ${v.is_enabled},
          config = ${config as never}, condition = ${condition as never}, updated_at = now() where id = ${v.id!}`;
        // Anahtar değiştiyse bu adıma bağlı koşulları da güncelle
        if (old.key !== v.key) {
          await tx`update pipeline_steps set condition = jsonb_set(condition, '{step}', to_jsonb(${v.key}::text))
                   where pipeline_id = ${v.pipeline_id} and condition->>'step' = ${old.key as string}`;
        }
      });
      await audit(user, "step_updated", { type: "pipeline_step", id: v.id }, { key: v.key });
      return { created: false };
    }
    const [{ n }] = await db()`select coalesce(max(position), -1)::int + 1 as n from pipeline_steps where pipeline_id = ${v.pipeline_id}` as unknown as [{ n: number }];
    const [s] = await db()`insert into pipeline_steps (pipeline_id, key, name, kind, position, is_enabled, config, condition)
      values (${v.pipeline_id}, ${v.key}, ${v.name}, ${v.kind}, ${n}, ${v.is_enabled}, ${config as never}, ${condition as never}) returning id`;
    await audit(user, "step_created", { type: "pipeline_step", id: s!.id as string }, { key: v.key });
    return { created: true };
  },
});

export const toggleStep = defineAction({
  role: "admin", schema: z.object({ id: uuid, enabled: bool }), notify: true, revalidate: PATHS,
  success: (on: boolean) => (on ? "Adım açıldı" : "Adım kapatıldı — yeni işlerde atlanacak"),
  run: async (v, user) => {
    if (v.enabled) {
      const [s] = await db()`select kind, config from pipeline_steps where id = ${v.id}`;
      if (!s) throw new ActionError("Adım bulunamadı.");
      const err = s.kind === "ai_json" ? validateAiConfig(s.config as AiJsonConfig) : validateTranslateConfig(s.config as TranslateConfig);
      if (err) throw new ActionError(`Adım açılamadı: ${err}. Önce adımı düzenle.`);
    }
    await db()`update pipeline_steps set is_enabled = ${v.enabled}, updated_at = now() where id = ${v.id}`;
    await audit(user, v.enabled ? "step_enabled" : "step_disabled", { type: "pipeline_step", id: v.id });
    return v.enabled;
  },
});

/** Hızlı eşik düzenleme: "önem ≥ 8" → 7 */
export const setStepThreshold = defineAction({
  role: "admin",
  schema: z.object({ id: uuid, value: reqNumber("Eşik", { min: -1_000_000, max: 1_000_000 }) }),
  notify: true, revalidate: PATHS,
  success: "Eşik güncellendi",
  run: async (v, user) => {
    const [s] = await db()`select condition from pipeline_steps where id = ${v.id}`;
    const c = s?.condition as StepCondition | null;
    if (!c) throw new ActionError("Bu adımın koşulu yok.");
    if (typeof c.value !== "number") throw new ActionError("Bu koşul sayısal değil.");
    await db()`update pipeline_steps set condition = jsonb_set(condition, '{value}', to_jsonb(${v.value}::numeric)), updated_at = now() where id = ${v.id}`;
    await audit(user, "step_threshold", { type: "pipeline_step", id: v.id }, { value: v.value });
  },
});

export const moveStep = defineAction({
  role: "admin", schema: z.object({ id: uuid, dir: z.enum(["up", "down"]) }), notify: true, revalidate: PATHS,
  success: "Sıra güncellendi",
  run: async (v) => {
    await db().begin(async (tx) => {
      const [s] = await tx`select pipeline_id from pipeline_steps where id = ${v.id}`;
      if (!s) throw new ActionError("Adım bulunamadı.");
      const rows = await tx`select id from pipeline_steps where pipeline_id = ${s.pipeline_id} order by position, created_at for update`;
      const ids = rows.map((r) => r.id as string);
      const i = ids.indexOf(v.id);
      const j = v.dir === "up" ? i - 1 : i + 1;
      if (j < 0 || j >= ids.length) return;
      [ids[i], ids[j]] = [ids[j]!, ids[i]!];
      for (const [pos, id] of ids.entries()) await tx`update pipeline_steps set position = ${pos} where id = ${id}`;
    });
  },
});

export const deleteStep = defineAction({
  role: "admin", schema: z.object({ id: uuid }), notify: true, revalidate: PATHS,
  success: "Adım silindi",
  run: async (v, user) => {
    const [s] = await db()`select pipeline_id, key from pipeline_steps where id = ${v.id}`;
    if (!s) throw new ActionError("Adım bulunamadı.");
    const [dep] = await db()`select name from pipeline_steps where pipeline_id = ${s.pipeline_id} and condition->>'step' = ${s.key as string} limit 1`;
    if (dep) throw new ActionError(`“${dep.name}” adımı bu adımın sonucuna bağlı. Önce onun koşulunu kaldır.`);
    await db()`delete from pipeline_steps where id = ${v.id}`;
    await audit(user, "step_deleted", { type: "pipeline_step", id: v.id }, { key: s.key });
  },
});

/* ============================================================
   İŞLER
   ============================================================ */

type Tx = TransactionSql<{ numeric: number; bigint: number }>;

/**
 * Bir işin başarısız / iptal edilmiş görevlerini yeniden sıraya koyar.
 * Koşullu adımlar (ör. özet) koşulu atlamasın diye:
 *  - bağlı olduğu adım zaten bitmişse koşul şimdi değerlendirilir (çalışır ya da atlanır),
 *  - bağlı olduğu adım da yeniden deneniyorsa "bekliyor"a alınır, sonucu gelince çözülür.
 * Bağlı olduğu adım başarısız olduğu için atlanmış görevler de geri açılır.
 * Dönüş: yeniden açılan görev sayısı.
 */
async function requeueJob(tx: Tx, jobId: string): Promise<number> {
  const [job] = await tx`select id, pipeline_id, result from jobs where id = ${jobId} for update`;
  if (!job) return 0;
  const steps = job.pipeline_id
    ? await tx`select key, condition from pipeline_steps where pipeline_id = ${job.pipeline_id as string}`
    : [];
  const condOf = new Map(steps.map((s) => [s.key as string, s.condition as StepCondition | null]));
  const tasks = await tx`select id, step_key, status, error from job_tasks where job_id = ${jobId}`;

  const isDepSkip = (t: { status: string; error: string | null }) =>
    t.status === "skipped" && !!t.error && (t.error.startsWith("Koşul adımı") || t.error.startsWith("Bağlı olduğu adım"));
  const reopen = tasks.filter((t) => t.status === "failed" || t.status === "canceled" || isDepSkip(t as never));
  if (reopen.length === 0) return 0;
  const reopenedSteps = new Set(reopen.map((t) => t.step_key as string));
  const doneSteps = new Set(tasks.filter((t) => t.status === "done").map((t) => t.step_key as string));
  const result = (job.result ?? {}) as Record<string, unknown>;

  // Bir adımın bağlı olduğu zincirde yeniden denenen adım var mı?
  const waitsOnRetry = (key: string): boolean => {
    let cur = condOf.get(key)?.step ?? null;
    for (let i = 0; i < 20 && cur; i++) {
      if (reopenedSteps.has(cur)) return true;
      cur = condOf.get(cur)?.step ?? null;
    }
    return false;
  };

  let n = 0;
  for (const t of reopen) {
    const key = t.step_key as string;
    const cond = condOf.get(key) ?? null;
    let next: "queued" | "waiting" | "skipped" = "queued";
    let reason: string | null = null;
    if (cond) {
      if (waitsOnRetry(key)) next = "waiting";
      else if (!doneSteps.has(cond.step)) { next = "skipped"; reason = `Koşul adımı (${cond.step}) sonuç üretmedi`; }
      else if (!evaluateCondition(cond, result[cond.step])) { next = "skipped"; reason = "Koşul sağlanmadı"; }
    }
    await tx`update job_tasks set status = ${next}, attempts = 0, run_after = now(), error = ${reason}, error_code = null,
               locked_by = null, locked_until = null, finished_at = ${next === "skipped" ? new Date() : null}
             where id = ${t.id as string}`;
    if (next !== "skipped") n++;
  }
  if (n > 0) {
    await tx`update jobs set status = 'queued', finished_at = null, error = null, callback_status = null,
               callback_next_at = null, callback_attempts = 0, callback_error = null, updated_at = now()
             where id = ${jobId}`;
  } else {
    // Hepsi koşul gereği atlandı: başarısız görev kalmadıysa iş artık tamamdır
    await tx`update jobs set status = 'done', error = null, updated_at = now()
             where id = ${jobId} and not exists (select 1 from job_tasks where job_id = ${jobId} and status = 'failed')`;
  }
  return n;
}

export const retryJob = defineAction({
  role: "admin", schema: z.object({ id: uuid }), revalidate: ["/isler", "/"],
  success: (n: number) => (n > 0 ? `${n} görev yeniden sıraya alındı` : "Tekrar denenecek başarısız görev yok"),
  run: async (v, user) => {
    const n = (await db().begin((tx) => requeueJob(tx as unknown as Tx, v.id))) as number;
    if (n > 0) await notifyJobs();
    await audit(user, "job_retried", { type: "job", id: v.id }, { tasks: n });
    return n;
  },
});

export const cancelJob = defineAction({
  role: "admin", schema: z.object({ id: uuid }), revalidate: ["/isler", "/"],
  success: "İş iptal edildi",
  run: async (v, user) => {
    await db().begin(async (tx) => {
      const [j] = await tx`select status from jobs where id = ${v.id} for update`;
      if (!j) throw new ActionError("İş bulunamadı.");
      if (!["queued", "running"].includes(j.status as string)) throw new ActionError("Yalnızca sıradaki veya işlenen iş iptal edilebilir.");
      await tx`update job_tasks set status = 'canceled', error = 'Panelden iptal edildi', finished_at = now()
               where job_id = ${v.id} and status in ('waiting','queued')`;
      await tx`update jobs set status = 'canceled', finished_at = now(), updated_at = now() where id = ${v.id}`;
    });
    await audit(user, "job_canceled", { type: "job", id: v.id });
  },
});

/** Son 7 gündeki tüm başarısız / kısmi işleri tekrar dene (ör. çeviri motoru bir süre kapalı kaldıysa) */
export const retryAllFailed = defineAction({
  role: "admin", schema: z.object({ pipeline_id: optUuid }), revalidate: ["/isler", "/"],
  success: (n: number) => (n > 0 ? `${n} iş yeniden sıraya alındı` : "Başarısız iş yok"),
  run: async (v, user) => {
    const jobs = await db()`select id from jobs where status in ('failed','partial')
                            and created_at > now() - interval '7 days'
                            ${v.pipeline_id ? db()`and pipeline_id = ${v.pipeline_id}` : db()``}
                            order by created_at limit 5000`;
    let n = 0;
    for (const j of jobs) {
      if (((await db().begin((tx) => requeueJob(tx as unknown as Tx, j.id as string))) as number) > 0) n++;
    }
    if (n) await notifyJobs();
    await audit(user, "jobs_bulk_retried", { type: "pipeline", id: v.pipeline_id }, { count: n });
    return n;
  },
});

/** Bitmiş bir işin sonucunu webhook adresine yeniden gönder */
export const resendWebhook = defineAction({
  role: "admin", schema: z.object({ id: uuid }), revalidate: ["/isler"],
  success: "Sonuç birkaç saniye içinde yeniden gönderilecek",
  run: async (v, user) => {
    const [j] = await db()`select j.finished_at, coalesce(j.callback_url, pl.callback_url) as url
                           from jobs j left join pipelines pl on pl.id = j.pipeline_id where j.id = ${v.id}`;
    if (!j) throw new ActionError("İş bulunamadı.");
    if (!j.finished_at) throw new ActionError("İş henüz bitmedi; bitince sonuç kendiliğinden gönderilir.");
    if (!j.url) throw new ActionError("Bu hatta webhook adresi tanımlı değil (İşlem hatları › Ayarlar).");
    await db()`update jobs set callback_status = 'pending', callback_next_at = now(), callback_attempts = 0, callback_error = null
               where id = ${v.id}`;
    await audit(user, "job_webhook_resent", { type: "job", id: v.id });
  },
});

/** Gönderilemeyen tüm webhook'ları yeniden sıraya al (alıcı uzun süre kapalı kaldıysa) */
export const resendFailedWebhooks = defineAction({
  role: "admin", schema: z.object({ pipeline_id: optUuid }), revalidate: ["/isler"],
  success: (n: number) => (n > 0 ? `${n} sonuç yeniden gönderilecek` : "Gönderilemeyen sonuç yok"),
  run: async (v, user) => {
    const r = await db()`update jobs set callback_status = 'pending', callback_next_at = now(), callback_attempts = 0, callback_error = null
                         where callback_status = 'failed'
                         ${v.pipeline_id ? db()`and pipeline_id = ${v.pipeline_id}` : db()``}`;
    await audit(user, "jobs_webhook_bulk_resent", { type: "pipeline", id: v.pipeline_id }, { count: r.count });
    return r.count;
  },
});
