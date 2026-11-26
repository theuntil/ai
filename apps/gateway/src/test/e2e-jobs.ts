/**
 * İş kuyruğu uçtan uca testleri: gerçek Postgres + Redis,
 * sahte AI ve sahte çeviri motoru.
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createDb } from "@aip/core/db";
import { encryptSecret, generateApiKey } from "@aip/core/crypto";
import { newsPipelineTemplate, type TranslateConfig } from "@aip/core/pipeline";
import { startGateway, type Gateway } from "../app.ts";
import { finishTask } from "../jobs/store.ts";
import type { Env } from "../env.ts";
import { startMockAi, startMockEngine, startWebhookReceiver, type PipeMockState } from "./mock-pipeline.ts";

process.env.AIP_BACKOFF_SCALE = "0.005";
process.env.AIP_FEED_LAG_MS = "0";

const DB = process.env.TEST_DATABASE_URL ?? "postgres://postgres@127.0.0.1:5433/aip_test";
const RURL = process.env.TEST_REDIS_URL ?? "redis://127.0.0.1:6380";
const MASTER = "a".repeat(64);
const PORT = 18081;
const AI_PORT = 18291, ENGINE_PORT = 18292, HOOK_PORT = 18293;
const BASE = `http://127.0.0.1:${PORT}`;
const SECRET = "whsec_test_123";

const st: PipeMockState = { calls: {}, lastBody: {}, engineDown: false, engineCalls: 0, webhooks: [], webhookFail: 0 };
let passed = 0;
const results: string[] = [];
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; results.push(`  ✓ ${name}`); }
  catch (err) { results.push(`  ✗ ${name}\n      ${(err as Error).stack?.split("\n").slice(0, 4).join("\n      ")}`); throw err; }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const NEWS_BODY = "Tekirdağ'da yeni sahil yolu açıldı. Yol 2026 yılında 1.250 metre uzatıldı.\n\nVali açılışta konuştu. Proje 3,5 milyon liraya mal oldu.";

async function main() {
  const admin = createDb(DB, { max: 2 });
  await admin.unsafe("drop schema public cascade; create schema public;");
  await admin.end();

  const servers = [await startMockAi(AI_PORT, st), await startMockEngine(ENGINE_PORT, st), await startWebhookReceiver(HOOK_PORT, st)];
  const env: Env = {
    databaseUrl: DB, redisUrl: RURL, masterKey: MASTER, internalToken: "t".repeat(32),
    port: PORT, instanceId: "jobs-test", logLevel: "error", logFormat: "pretty",
    adminEmail: "", adminPassword: "", maxBodyBytes: 1024 * 1024, trustProxy: true, dbPool: 8,
  };
  const gw: Gateway = await startGateway(env);
  const sql = gw.sql;
  const reload = async () => { gw.config.invalidateKeys(); await gw.config.reload(); };

  // ---- Kurulum: sağlayıcılar, modeller, takma adlar, proje, hat ----
  const [pAi] = await sql`insert into providers (name, kind, base_url) values ('Sahte AI', 'openai', ${`http://127.0.0.1:${AI_PORT}/v1`}) returning id`;
  const [pMt] = await sql`insert into providers (name, kind, base_url) values ('Çeviri motoru', 'translator', ${`http://127.0.0.1:${ENGINE_PORT}`}) returning id`;
  const mk = async (pid: string, name: string) => (await sql`insert into models (provider_id, name, input_per_m, output_per_m) values (${pid}, ${name}, 0.2, 1.2) returning id`)[0]!.id as string;
  const mEval = await mk(pAi!.id as string, "json-eval");
  const mSum = await mk(pAi!.id as string, "json-summary");
  const mTr = await mk(pAi!.id as string, "ai-ceviri");
  const mNoTemp = await mk(pAi!.id as string, "no-temp");
  const [mt] = await sql`insert into models (provider_id, name, display_name) values (${pMt!.id}, 'mock-mt', 'MADLAD (test)') returning id`;
  const route = async (alias: string, model: string) => {
    const [r] = await sql`insert into routes (alias) values (${alias}) returning id`;
    await sql`insert into route_targets (route_id, model_id, position) values (${r!.id}, ${model}, 0)`;
  };
  await route("degerlendirme", mEval);
  await route("ozet", mSum);
  await route("ai-ceviri", mTr);
  await route("sicakliksiz", mNoTemp);

  const [proj] = await sql`insert into projects (name, slug) values ('Kuzeybatı', 'kuzeybati') returning id`;
  const k = generateApiKey();
  await sql`insert into api_keys (project_id, name, prefix, key_hash) values (${proj!.id}, 'test', ${k.prefix}, ${k.hash})`;
  const [proj2] = await sql`insert into projects (name, slug) values ('Başka', 'baska') returning id`;
  const k2 = generateApiKey();
  await sql`insert into api_keys (project_id, name, prefix, key_hash) values (${proj2!.id}, 'test', ${k2.prefix}, ${k2.hash})`;

  const [pl] = await sql`insert into pipelines (project_id, slug, name, callback_url, callback_secret_enc)
    values (${proj!.id}, 'haber', 'Haber işleme', ${`http://127.0.0.1:${HOOK_PORT}/hook`}, ${encryptSecret(SECRET, MASTER)}) returning id`;
  const steps = newsPipelineTemplate({ evalAlias: "degerlendirme", summaryAlias: "ozet", engineModelId: mt!.id as string, fallbackAlias: "ai-ceviri" });
  for (const [i, s] of steps.entries()) {
    await sql`insert into pipeline_steps (pipeline_id, key, name, kind, position, is_enabled, config, condition)
      values (${pl!.id}, ${s.key}, ${s.name}, ${s.kind}, ${i}, ${s.is_enabled}, ${s.config as never}, ${s.condition as never})`;
  }
  await reload();

  const api = async (method: string, path: string, body?: unknown, key = k.key) => {
    const r = await fetch(BASE + path, {
      method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, json: await r.json() as Record<string, any> };
  };
  const waitJob = async (id: string, ms = 15_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const r = await api("GET", `/v1/jobs/${id}`);
      if (["done", "partial", "failed", "canceled"].includes(r.json.status)) return r.json;
      await sleep(150);
    }
    throw new Error(`İş zamanında bitmedi: ${id}`);
  };
  const news = (onem: number, extra = "") => ({
    title: `Sahil yolu açıldı ONEM=${onem}`, summary: "Yeni yol 1.250 metre.", body: NEWS_BODY + extra,
  });

  // ---- Testler -----------------------------------------------------
  let firstJobId = "";

  await test("önemli haber: değerlendirme + özet + 3 dilde çeviri", async () => {
    const r = await api("POST", "/v1/jobs", { pipeline: "haber", external_id: "haber-1", input: news(9) });
    assert.equal(r.status, 202, JSON.stringify(r.json));
    firstJobId = r.json.id;
    const j = await waitJob(r.json.id);
    assert.equal(j.status, "done", JSON.stringify(j.steps));
    assert.deepEqual(j.result.degerlendirme, { onem_puani: 9, cocuk_guvenli: true, instagram: "IG: Sahil yolu açıldı ONEM=9" });
    assert.match(j.result.ozet.ozet, /orta uzunlukta/);
    for (const lang of ["en", "ru", "ar"]) {
      assert.ok(j.result.ceviri[lang], `çeviri yok: ${lang}`);
      assert.ok(j.result.ceviri[lang].title.startsWith(`[${lang}] `));
    }
    // Paragraf yapısı korunmalı
    assert.equal(j.result.ceviri.en.body, `[en] Tekirdağ'da yeni sahil yolu açıldı. Yol 2026 yılında 1.250 metre uzatıldı.\n\n[en] Vali açılışta konuştu. Proje 3,5 milyon liraya mal oldu.`);
    assert.equal(j.steps.ceviri.en.engine, "MADLAD (test)");
  });

  await test("önem puanı düşük: özet koşul sağlanmadığı için atlanır", async () => {
    const before = st.calls["json-summary"] ?? 0;
    const r = await api("POST", "/v1/jobs", { pipeline: "haber", external_id: "haber-2", input: news(5) });
    const j = await waitJob(r.json.id);
    assert.equal(j.status, "done");
    assert.equal(j.result.degerlendirme.onem_puani, 5);
    assert.equal(j.result.ozet, undefined);
    assert.equal(j.steps.ozet.status, "skipped");
    assert.equal(j.steps.ozet.error, "Koşul sağlanmadı");
    assert.equal(st.calls["json-summary"] ?? 0, before, "özet modeli çağrılmamalı");
  });

  await test("aynı external_id ikinci kez: mevcut iş döner; force ile yeniden işlenir", async () => {
    const r = await api("POST", "/v1/jobs", { pipeline: "haber", external_id: "haber-1", input: news(9) });
    assert.equal(r.status, 200);
    assert.equal(r.json.existing, true);
    assert.equal(r.json.id, firstJobId);
    const f = await api("POST", "/v1/jobs", { pipeline: "haber", external_id: "haber-1", input: news(3), force: true });
    assert.equal(f.status, 202);
    const j = await waitJob(f.json.id);
    assert.equal(j.result.degerlendirme.onem_puani, 3);
    assert.equal(j.steps.ozet.status, "skipped");
  });

  await test("özet adımı panelden kapatılınca hiç çalışmaz", async () => {
    await sql`update pipeline_steps set is_enabled = false where key = 'ozet'`;
    await reload();
    const r = await api("POST", "/v1/jobs", { pipeline: "haber", input: news(10) });
    const j = await waitJob(r.json.id);
    assert.equal(j.status, "done");
    assert.equal(j.steps.ozet.status, "skipped");
    assert.equal(j.steps.ozet.error, "Adım panelden kapalı");
    await sql`update pipeline_steps set is_enabled = true where key = 'ozet'`;
    await reload();
  });

  await test("özet eşiği panelden değişince hemen uygulanır (8 → 6)", async () => {
    await sql`update pipeline_steps set condition = jsonb_set(condition, '{value}', '6') where key = 'ozet'`;
    await reload();
    const r = await api("POST", "/v1/jobs", { pipeline: "haber", input: news(6) });
    const j = await waitJob(r.json.id);
    assert.ok(j.result.ozet?.ozet, "eşik 6 iken önem 6 olan habere özet çıkmalı");
    await sql`update pipeline_steps set condition = jsonb_set(condition, '{value}', '8') where key = 'ozet'`;
    await reload();
  });

  await test("çeviride sayı kaybolursa AI yedeğine geçilir", async () => {
    const r = await api("POST", "/v1/jobs", { pipeline: "haber", input: news(4, "\n\nSAYISIZ 1453 yılında.") });
    const j = await waitJob(r.json.id);
    assert.equal(j.status, "done");
    assert.ok(j.result.ceviri.ru.body.startsWith("[AI-ru] "), j.result.ceviri.ru.body);
    assert.match(j.steps.ceviri.ru.engine, /\(yedek\)/);
  });

  await test("çeviri motoru çökerse: önce motor beklenir, son denemede AI yedeğiyle tamamlanır", async () => {
    st.engineDown = true;
    const r = await api("POST", "/v1/jobs", { pipeline: "haber", input: news(4) });
    const j = await waitJob(r.json.id);
    st.engineDown = false;
    assert.equal(j.status, "done");
    assert.ok(j.result.ceviri.en.title.startsWith("[AI-en] "));
    assert.equal(j.steps.ceviri.en.attempts, 5, "kısa kesintide AI'ya hemen geçilmemeli");
  });

  await test("'motor hatasında hemen yedeğe geç' seçiliyse ilk denemede AI'ya geçer", async () => {
    await sql`update pipeline_steps set config = jsonb_set(config, '{engine_retry_first}', 'false') where key = 'ceviri'`;
    await reload();
    st.engineDown = true;
    const r = await api("POST", "/v1/jobs", { pipeline: "haber", input: news(4) });
    const j = await waitJob(r.json.id);
    st.engineDown = false;
    assert.equal(j.status, "done");
    assert.equal(j.steps.ceviri.en.attempts, 1);
    assert.match(j.steps.ceviri.en.engine, /\(yedek\)/);
    await sql`update pipeline_steps set config = jsonb_set(config, '{engine_retry_first}', 'true') where key = 'ceviri'`;
    await reload();
  });

  await test("yedek yokken motor çökerse: tekrar denenir, sonra 'kısmi' biter", async () => {
    const [step] = await sql`select config from pipeline_steps where key = 'ceviri'`;
    const cfg = step!.config as TranslateConfig;
    await sql`update pipeline_steps set config = ${{ ...cfg, fallback_route_alias: null } as never} where key = 'ceviri'`;
    await reload();
    st.engineDown = true;
    const before = st.engineCalls;
    const r = await api("POST", "/v1/jobs", { pipeline: "haber", input: news(4) });
    const j = await waitJob(r.json.id, 20_000);
    st.engineDown = false;
    assert.equal(j.status, "partial", JSON.stringify(j.steps));
    assert.equal(j.steps.ceviri.en.status, "failed");
    assert.equal(j.steps.ceviri.en.attempts, 5, "panel varsayılanı: 5 deneme");
    assert.ok(st.engineCalls - before >= 15, "3 dil × 5 deneme");
    assert.equal(j.result.degerlendirme.onem_puani, 4, "değerlendirme yine de sonuçta olmalı");
    await sql`update pipeline_steps set config = ${cfg as never} where key = 'ceviri'`;
    await reload();
  });

  await test("webhook: imzalı gönderilir, alıcı hata verirse tekrar denenir", async () => {
    st.webhookFail = 1;
    const r = await api("POST", "/v1/jobs", { pipeline: "haber", external_id: "hook-1", input: news(2) });
    await waitJob(r.json.id);
    // ilk gönderim başarısız olur; bir sonrakini beklemeden zamanı öne çek
    const arrived = () => st.webhooks.some((h) => JSON.parse(h.body).job.id === r.json.id);
    for (let i = 0; i < 60 && !arrived(); i++) {
      await gw.webhooks.tick();
      await sql`update jobs set callback_next_at = now() where id = ${r.json.id} and callback_status = 'pending'`;
      await sleep(100);
    }
    const hook = st.webhooks.find((h) => JSON.parse(h.body).job.id === r.json.id);
    assert.ok(hook, "webhook gelmedi");
    const sig = String(hook!.headers["x-aip-signature"]);
    const [, t, v1] = /^t=(\d+),v1=([0-9a-f]+)$/.exec(sig) ?? [];
    assert.equal(v1, createHmac("sha256", SECRET).update(`${t}.${hook!.body}`).digest("hex"));
    const payload = JSON.parse(hook!.body);
    assert.equal(payload.event, "job.finished");
    assert.equal(payload.job.external_id, "hook-1");
    const [row] = await sql`select callback_status, callback_attempts from jobs where id = ${r.json.id}`;
    assert.equal(row!.callback_status, "sent");
    assert.equal(row!.callback_attempts, 2);
  });

  await test("değişiklik akışı: biten işler imleçle sırayla alınır", async () => {
    const a = await api("GET", "/v1/jobs?limit=3");
    assert.equal(a.status, 200);
    assert.equal(a.json.data.length, 3);
    assert.equal(a.json.has_more, true);
    const b = await api("GET", `/v1/jobs?limit=200&since=${encodeURIComponent(a.json.next)}`);
    const ids = new Set([...a.json.data, ...b.json.data].map((x: { id: string }) => x.id));
    const [c] = await sql`select count(*)::int n from jobs where finished_at is not null and project_id = ${proj!.id}`;
    assert.equal(ids.size, c!.n);
    assert.equal(a.json.data.length + b.json.data.length, c!.n, "akışta tekrar eden iş olmamalı");
    // Son imleçle tekrar sorulunca aynı iş yeniden gelmemeli
    const again = await api("GET", `/v1/jobs?since=${encodeURIComponent(b.json.next)}`);
    assert.equal(again.json.data.length, 0);
    assert.equal(again.json.next, b.json.next);
    const e = await api("GET", "/v1/jobs?external_id=hook-1&pipeline=haber");
    assert.equal(e.json.data.length, 1);
  });

  await test("başka projenin anahtarı işi göremez, hattı kullanamaz", async () => {
    const g = await api("GET", `/v1/jobs/${firstJobId}`, undefined, k2.key);
    assert.equal(g.status, 404);
    const p = await api("POST", "/v1/jobs", { pipeline: "haber", input: news(5) }, k2.key);
    assert.equal(p.status, 404);
    assert.equal(p.json.error.code, "pipeline_not_found");
  });

  await test("iptal: sıradaki görevler iptal edilir", async () => {
    await sql`update settings set job_ai_concurrency = 0, job_translate_concurrency = 0`;
    await reload();
    const r = await api("POST", "/v1/jobs", { pipeline: "haber", input: news(9) });
    const c = await api("POST", `/v1/jobs/${r.json.id}/cancel`);
    assert.equal(c.json.status, "canceled");
    assert.equal(c.json.steps.degerlendirme.status, "canceled");
    await sql`update settings set job_ai_concurrency = 4, job_translate_concurrency = 1`;
    await reload();
    await sleep(1500);
    const again = await api("GET", `/v1/jobs/${r.json.id}`);
    assert.equal(again.json.status, "canceled");
  });

  await test("işçi çökerse (kilit süresi dolarsa) görev kurtarılır", async () => {
    await sql`update settings set job_ai_concurrency = 0, job_translate_concurrency = 0`;
    await reload();
    const r = await api("POST", "/v1/jobs", { pipeline: "haber", input: news(5) });
    await sql`update job_tasks set status = 'running', locked_by = 'olu-isci', locked_until = now() - interval '1 minute', attempts = 1
              where job_id = ${r.json.id} and step_key = 'degerlendirme'`;
    await gw.worker.reap();
    const [t] = await sql`select status, error_code from job_tasks where job_id = ${r.json.id} and step_key = 'degerlendirme'`;
    assert.equal(t!.status, "queued");
    assert.equal(t!.error_code, "lease_expired");
    await sql`update settings set job_ai_concurrency = 4, job_translate_concurrency = 1`;
    await reload();
    const j = await waitJob(r.json.id);
    assert.equal(j.status, "done");
  });

  await test("model 'temperature' kabul etmezse parametresiz tekrar dener", async () => {
    await sql`update pipeline_steps set config = jsonb_set(config, '{route_alias}', '"sicakliksiz"') where key = 'degerlendirme'`;
    await reload();
    const r = await api("POST", "/v1/jobs", { pipeline: "haber", input: news(7) });
    const j = await waitJob(r.json.id);
    assert.equal(j.status, "done", JSON.stringify(j.steps));
    assert.equal(j.result.degerlendirme.onem_puani, 7);
    assert.equal("temperature" in st.lastBody["no-temp"]!, false);
    await sql`update pipeline_steps set config = jsonb_set(config, '{route_alias}', '"degerlendirme"') where key = 'degerlendirme'`;
    await reload();
  });

  await test("çocuğa uygun değil: 'hayır' yanıtı false olarak kaydedilir", async () => {
    const r = await api("POST", "/v1/jobs", { pipeline: "haber", input: { ...news(8), body: "CINAYET haberi." } });
    const j = await waitJob(r.json.id);
    assert.equal(j.result.degerlendirme.cocuk_guvenli, false);
  });

  await test("bütçe dolunca AI görevleri bekletilir (başarısız sayılmaz)", async () => {
    await sql`update projects set daily_budget_usd = 0 where id = ${proj!.id}`;
    await reload();
    const r = await api("POST", "/v1/jobs", { pipeline: "haber", input: news(5) });
    await sleep(1500);
    const [t] = await sql`select status, error_code, attempts from job_tasks where job_id = ${r.json.id} and step_key = 'degerlendirme'`;
    assert.equal(t!.status, "queued");
    assert.equal(t!.error_code, "budget_exceeded");
    assert.equal(t!.attempts, 0, "bütçe beklemesi deneme hakkı harcamamalı");
    await sql`update projects set daily_budget_usd = null where id = ${proj!.id}`;
    await sql`update job_tasks set run_after = now() where job_id = ${r.json.id}`;
    await reload();
    const j = await waitJob(r.json.id);
    assert.equal(j.status, "done");
  });

  await test("iş bazında callback_url yalnızca hattın webhook alan adında olabilir (iç ağa istek engeli)", async () => {
    const bad = await api("POST", "/v1/jobs", { pipeline: "haber", input: news(1), callback_url: "http://translator:8000/translate" });
    assert.equal(bad.status, 400);
    assert.match(bad.json.error.message, /aynı alan adında/);
    const ok = await api("POST", "/v1/jobs", { pipeline: "haber", input: news(1), callback_url: `http://127.0.0.1:${HOOK_PORT}/baska-yol` });
    assert.equal(ok.status, 202, JSON.stringify(ok.json));
    await waitJob(ok.json.id);
  });

  await test("kilidi başka işçiye geçmiş görevin eski sonucu yenisinin üzerine yazılmaz", async () => {
    await sql`update settings set job_ai_concurrency = 0, job_translate_concurrency = 0`;
    await reload();
    const r = await api("POST", "/v1/jobs", { pipeline: "haber", input: news(5) });
    const [t] = await sql`update job_tasks set status = 'running', locked_by = 'yeni-isci', locked_until = now() + interval '1 minute', attempts = 2
                          where job_id = ${r.json.id} and step_key = 'degerlendirme' returning id`;
    const stale = await finishTask(sql, { taskId: t!.id as string, status: "done", result: {}, publicResult: { onem_puani: 1 }, pipeline: null, owner: "eski-isci" });
    assert.equal(stale, null);
    const [after] = await sql`select status, locked_by from job_tasks where id = ${t!.id}`;
    assert.equal(after!.status, "running");
    assert.equal(after!.locked_by, "yeni-isci");
    await sql`update job_tasks set status = 'queued', locked_by = null, locked_until = null where id = ${t!.id}`;
    await sql`update settings set job_ai_concurrency = 4, job_translate_concurrency = 1`;
    await reload();
    const j = await waitJob(r.json.id);
    assert.equal(j.status, "done");
    assert.equal(j.result.degerlendirme.onem_puani, 5);
  });

  await test("anlık çeviri ucu: /v1/translate", async () => {
    const r = await api("POST", "/v1/translate", { texts: ["Merhaba dünya", "İkinci cümle"], source: "tr", target: "de" });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.translations, ["[de] Merhaba dünya", "[de] İkinci cümle"]);
    const bad = await api("POST", "/v1/translate", { texts: ["x"], source: "tr", target: "xx" });
    assert.equal(bad.status, 400);
  });

  await test("geçersiz istekler anlaşılır hata verir", async () => {
    assert.equal((await api("POST", "/v1/jobs", { input: news(1) })).status, 400);
    assert.equal((await api("POST", "/v1/jobs", { pipeline: "yok", input: news(1) })).status, 404);
    assert.equal((await api("POST", "/v1/jobs", { pipeline: "haber", input: "metin" })).status, 400);
    assert.equal((await api("POST", "/v1/jobs", { pipeline: "haber", input: news(1), priority: 500 })).status, 400);
    assert.equal((await api("GET", "/v1/jobs/olmayan-id")).status, 404);
  });

  await test("iş kayıtları: AI ve motor çağrıları 'job' kaynağıyla kayıtlarda", async () => {
    await gw.sink.flush();
    const [r] = await sql`select count(*) filter (where model_name = 'MADLAD (test)')::int mt,
                                 count(*) filter (where model_name = 'json-eval')::int ev
                          from requests where source = 'job'`;
    assert.ok(r!.mt > 10 && r!.ev > 5, JSON.stringify(r));
  });

  await gw.stop("test");
  for (const s of servers) s.close();
}

main().then(
  () => { console.log(results.join("\n")); console.log(`\n${passed} iş kuyruğu testi geçti`); process.exit(0); },
  (err) => { console.log(results.join("\n")); console.error("\nTEST BAŞARISIZ:", err?.message ?? err); process.exit(1); },
);
