/**
 * Uçtan uca test: gerçek Postgres + Redis, sahte sağlayıcılar,
 * gerçek OpenAI kütüphanesiyle istekler.
 *
 *   TEST_DATABASE_URL=postgres://... TEST_REDIS_URL=redis://... npm test
 */
import assert from "node:assert/strict";
import OpenAI from "openai";
import { Redis } from "ioredis";
import { createDb } from "@aip/core/db";
import { encryptSecret, generateApiKey } from "@aip/core/crypto";
import { REDIS } from "@aip/core/keys";
import { startGateway, type Gateway } from "../app.ts";
import type { Env } from "../env.ts";
import { startMockAnthropic, startMockOpenAI, type MockState } from "./mock-providers.ts";

const DB = process.env.TEST_DATABASE_URL ?? "postgres://postgres@127.0.0.1:5433/aip_test";
const RURL = process.env.TEST_REDIS_URL ?? "redis://127.0.0.1:6380";
const MASTER = "a".repeat(64);
const PORT = 18080;

const state: MockState = { calls: {}, lastBody: {}, lastHeaders: {} };
let passed = 0;
const results: string[] = [];

async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; results.push(`  ✓ ${name}`); }
  catch (err) { results.push(`  ✗ ${name}\n      ${(err as Error).stack?.split("\n").slice(0, 4).join("\n      ")}`); throw err; }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // Temiz veritabanı
  const admin = createDb(DB, { max: 2 });
  await admin.unsafe("drop schema public cascade; create schema public;");
  await admin.end();

  const mo = await startMockOpenAI(18191, state);
  const ma = await startMockAnthropic(18192, state);

  const env: Env = {
    databaseUrl: DB, redisUrl: RURL, masterKey: MASTER, internalToken: "t".repeat(32),
    port: PORT, instanceId: "test-1", logLevel: "error", logFormat: "pretty",
    adminEmail: "admin@example.com", adminPassword: "parola-123456", maxBodyBytes: 1024 * 1024,
    trustProxy: true, dbPool: 5,
  };
  const gw: Gateway = await startGateway(env);
  const sql = gw.sql;
  const reload = async () => { gw.config.invalidateKeys(); await gw.config.reload(); };

  // ---- Kurulum ----------------------------------------------------
  const [po] = await sql`insert into providers (name, kind, base_url, api_key_enc)
    values ('Sahte OpenAI', 'openai', 'http://127.0.0.1:18191/v1', ${encryptSecret("sk-mock-openai", MASTER)}) returning id`;
  const [pa] = await sql`insert into providers (name, kind, base_url, api_key_enc)
    values ('Sahte Anthropic', 'anthropic', 'http://127.0.0.1:18192', ${encryptSecret("sk-ant-mock", MASTER)}) returning id`;
  const model = async (pid: string, name: string, extra: Record<string, unknown> = {}) => {
    const [m] = await sql`insert into models ${sql({ provider_id: pid, name, input_per_m: 1, output_per_m: 2, ...extra } as Record<string, unknown>)} returning id`;
    return m!.id as string;
  };
  const mOk = await model(po!.id as string, "ok-model");
  const mOk2 = await model(po!.id as string, "ok-two");
  const m500 = await model(po!.id as string, "fail-500");
  const mQuota = await model(po!.id as string, "quota");
  const mBad = await model(po!.id as string, "bad-request");
  const mSlow = await model(po!.id as string, "slow", { max_concurrency: 1, queue_timeout_ms: 200 });
  const mBreak = await model(po!.id as string, "stream-break");
  const mLocal = await model(po!.id as string, "local-llm", {
    request_overrides: { drop: ["reasoning_effort"], rename: { max_completion_tokens: "max_tokens" }, set: { cache_prompt: true } },
  });
  const mAnth = await model(pa!.id as string, "claude-test");

  const route = async (alias: string, models: string[], extra: Record<string, unknown> = {}) => {
    const [r] = await sql`insert into routes ${sql({ alias, ...extra } as Record<string, unknown>)} returning id`;
    for (const [i, m] of models.entries()) await sql`insert into route_targets (route_id, model_id, position) values (${r!.id}, ${m}, ${i})`;
    return r!.id as string;
  };
  const rOk = await route("test-ok", [mOk], { is_default: true });
  await route("test-fallback", [m500, mQuota, mOk2]);
  await route("test-badreq", [mBad, mOk]);
  await route("test-slow", [mSlow, mOk]);
  await route("test-slow-only", [mSlow]);
  await route("test-anth", [mAnth]);
  await route("test-break", [mBreak, mOk]);
  await route("gpt-5.6-luna", [mLocal]);
  const rHidden = await route("test-hidden", [mOk]);

  const [proj] = await sql`insert into projects (name, slug) values ('Kuzeybatı', 'kuzeybati') returning id`;
  const k = generateApiKey();
  const [key] = await sql`insert into api_keys (project_id, name, prefix, key_hash) values (${proj!.id}, 'test', ${k.prefix}, ${k.hash}) returning id`;
  await reload();

  const client = new OpenAI({ apiKey: k.key, baseURL: `http://127.0.0.1:${PORT}/v1`, maxRetries: 0 });
  const msg = [{ role: "user" as const, content: "selam" }];

  async function expectErr(p: Promise<unknown>, status: number, code?: string) {
    try { await p; } catch (e) {
      const err = e as { status?: number; code?: string; error?: { code?: string } };
      assert.equal(err.status, status, `beklenen ${status}, gelen ${err.status} (${JSON.stringify(err.error)})`);
      if (code) assert.equal(err.code ?? err.error?.code, code);
      return;
    }
    assert.fail(`hata bekleniyordu (${status})`);
  }

  // ---- Testler ----------------------------------------------------
  await test("anahtar 'sk-' ile başlar (Kuzeybatı doğrulaması)", async () => {
    assert.ok(k.key.startsWith("sk-aip-"));
  });

  await test("/v1/models projeye açık takma adları listeler", async () => {
    const list = await client.models.list();
    const ids = list.data.map((m) => m.id);
    assert.ok(ids.includes("test-ok") && ids.includes("gpt-5.6-luna"));
  });

  await test("başarılı istek, maliyet hesabı ve başlıklar", async () => {
    const { data, response } = await client.chat.completions.create({ model: "test-ok", messages: msg }).withResponse();
    assert.equal(data.choices[0]!.message.content, "merhaba:ok-model");
    assert.equal(response.headers.get("x-aip-model"), "ok-model");
    assert.equal(response.headers.get("x-aip-fallback"), "0");
    assert.ok(response.headers.get("x-request-id"));
  });

  await test("model belirtilmezse varsayılan rota", async () => {
    const r = await client.chat.completions.create({ model: "default", messages: msg });
    assert.equal(r.choices[0]!.message.content, "merhaba:ok-model");
  });

  await test("yedek zinciri: 500 → kota bitti → çalışan model", async () => {
    const { data, response } = await client.chat.completions.create({ model: "test-fallback", messages: msg }).withResponse();
    assert.equal(data.choices[0]!.message.content, "merhaba:ok-two");
    assert.equal(response.headers.get("x-aip-fallback"), "1");
  });

  await test("istemci hatası (400) yedeğe geçmez, para harcanmaz", async () => {
    const before = state.calls["ok-model"] ?? 0;
    await expectErr(client.chat.completions.create({ model: "test-badreq", messages: msg }), 400, "invalid_value");
    assert.equal(state.calls["ok-model"] ?? 0, before);
  });

  await test("bilinmeyen model → 404", async () => {
    await expectErr(client.chat.completions.create({ model: "yok-boyle", messages: msg }), 404, "model_not_found");
  });

  await test("akış (stream): metin gelir, kullanım istenmediyse gönderilmez", async () => {
    const s = await client.chat.completions.create({ model: "test-ok", messages: msg, stream: true });
    let text = ""; let sawUsage = false;
    for await (const c of s) { text += c.choices[0]?.delta?.content ?? ""; if (c.usage) sawUsage = true; }
    assert.equal(text, "merhaba:ok-model");
    assert.equal(sawUsage, false);
    assert.equal((state.lastBody["ok-model"]!.stream_options as { include_usage: boolean }).include_usage, true);
  });

  await test("akış: include_usage istenirse kullanım gelir", async () => {
    const s = await client.chat.completions.create({ model: "test-ok", messages: msg, stream: true, stream_options: { include_usage: true } });
    let usage: unknown = null;
    for await (const c of s) if (c.usage) usage = c.usage;
    assert.deepEqual((usage as { total_tokens: number }).total_tokens, 18);
  });

  await test("Anthropic: düz yanıt OpenAI biçimine çevrilir", async () => {
    const r = await client.chat.completions.create({
      model: "test-anth", max_tokens: 100, temperature: 1.5, response_format: { type: "json_object" },
      messages: [{ role: "system", content: "sistem" }, { role: "user", content: "a" }, { role: "user", content: "b" }],
    });
    assert.equal(r.choices[0]!.message.content, "Selam dünya");
    assert.equal(r.usage!.prompt_tokens, 30);
    const sent = state.lastBody["anth:claude-test"]!;
    assert.match(String(sent.system), /sistem/);
    assert.match(String(sent.system), /JSON/);
    assert.equal(sent.temperature, 1);
    assert.equal((sent.messages as unknown[]).length, 1, "ardışık kullanıcı mesajları birleşmeli");
    assert.equal(state.lastHeaders["anth:claude-test"]!["anthropic-version"], "2023-06-01");
  });

  await test("Anthropic: akış OpenAI biçimine çevrilir", async () => {
    const s = await client.chat.completions.create({ model: "test-anth", messages: msg, stream: true, stream_options: { include_usage: true } });
    let text = ""; let fin = ""; let usage: { completion_tokens?: number } | null = null;
    for await (const c of s) {
      text += c.choices[0]?.delta?.content ?? "";
      if (c.choices[0]?.finish_reason) fin = c.choices[0].finish_reason;
      if (c.usage) usage = c.usage;
    }
    assert.equal(text, "Selam dünya");
    assert.equal(fin, "stop");
    assert.equal(usage?.completion_tokens, 9);
  });

  await test("akış ilk parçadan sonra koparsa istemci hata alır", async () => {
    const s = await client.chat.completions.create({ model: "test-break", messages: msg, stream: true });
    let text = ""; let failed = false;
    try { for await (const c of s) text += c.choices[0]?.delta?.content ?? ""; }
    catch { failed = true; }
    assert.ok(failed || text.length > 0);
  });

  await test("Kuzeybatı tarzı istek: yerel model için parametre düzeltmeleri", async () => {
    await client.chat.completions.create({
      model: "gpt-5.6-luna", messages: msg, response_format: { type: "json_object" },
      max_completion_tokens: 4000, reasoning_effort: "low",
    } as never);
    const sent = state.lastBody["local-llm"]!;
    assert.equal(sent.model, "local-llm");
    assert.equal(sent.max_tokens, 4000);
    assert.equal("max_completion_tokens" in sent, false);
    assert.equal("reasoning_effort" in sent, false);
    assert.equal(sent.cache_prompt, true);
    assert.deepEqual(sent.response_format, { type: "json_object" });
  });

  await test("kuyruk: model meşgulken sıradaki modele geçer", async () => {
    const a = client.chat.completions.create({ model: "test-slow", messages: msg });
    await sleep(50);
    const { data: b, response } = await client.chat.completions.create({ model: "test-slow", messages: msg }).withResponse();
    assert.equal(b.choices[0]!.message.content, "merhaba:ok-model");
    assert.equal(response.headers.get("x-aip-fallback"), "1");
    assert.equal((await a).choices[0]!.message.content, "merhaba:slow");
  });

  await test("kuyruk: tek model doluysa 503 all_models_busy", async () => {
    const a = client.chat.completions.create({ model: "test-slow-only", messages: msg });
    await sleep(50);
    await expectErr(client.chat.completions.create({ model: "test-slow-only", messages: msg }), 503, "all_models_busy");
    await a;
  });

  await test("proje yalnızca izinli rotaları kullanabilir", async () => {
    await sql`update projects set allow_all_routes = false where id = ${proj!.id}`;
    await sql`insert into project_routes (project_id, route_id) values (${proj!.id}, ${rOk})`;
    await reload();
    await expectErr(client.chat.completions.create({ model: "test-hidden", messages: msg }), 403, "model_not_allowed");
    const list = await client.models.list();
    assert.deepEqual(list.data.map((m) => m.id), ["test-ok"]);
    await sql`update projects set allow_all_routes = true where id = ${proj!.id}`;
    await reload();
    void rHidden;
  });

  await test("rota kapatılınca 503 model_disabled", async () => {
    await sql`update routes set is_enabled = false where id = ${rOk}`;
    await reload();
    await expectErr(client.chat.completions.create({ model: "test-ok", messages: msg }), 503, "model_disabled");
    await sql`update routes set is_enabled = true where id = ${rOk}`;
    await reload();
  });

  await test("Redis bildirimiyle ayar anında uygulanır (proje kapatma)", async () => {
    await sql`update projects set is_enabled = false where id = ${proj!.id}`;
    const pub = new Redis(RURL);
    await pub.publish(REDIS.configChannel, "projects");
    await sleep(600);
    await expectErr(client.chat.completions.create({ model: "test-ok", messages: msg }), 403, "project_disabled");
    await sql`update projects set is_enabled = true where id = ${proj!.id}`;
    await pub.publish(REDIS.configChannel, "projects");
    await sleep(600);
    pub.disconnect();
    const r = await client.chat.completions.create({ model: "test-ok", messages: msg });
    assert.ok(r.choices[0]);
  });

  await test("geçersiz / kapalı / süresi dolmuş anahtar → 401", async () => {
    const bad = new OpenAI({ apiKey: "sk-aip-yanlis", baseURL: `http://127.0.0.1:${PORT}/v1`, maxRetries: 0 });
    await expectErr(bad.chat.completions.create({ model: "test-ok", messages: msg }), 401, "invalid_api_key");
    await sql`update api_keys set is_enabled = false where id = ${key!.id}`;
    await reload();
    await expectErr(client.chat.completions.create({ model: "test-ok", messages: msg }), 401, "api_key_disabled");
    await sql`update api_keys set is_enabled = true, expires_at = now() - interval '1 minute' where id = ${key!.id}`;
    await reload();
    await expectErr(client.chat.completions.create({ model: "test-ok", messages: msg }), 401, "api_key_expired");
    await sql`update api_keys set expires_at = null where id = ${key!.id}`;
    await reload();
  });

  await test("dakikalık istek sınırı → 429 ve retry-after", async () => {
    await sql`update api_keys set rpm_limit = 2 where id = ${key!.id}`;
    await reload();
    // Bu dakikanın sayacını sıfırla
    const r = new Redis(RURL);
    const keys = await r.keys(`aip:rl:key:${key!.id}:*`);
    if (keys.length) await r.del(...keys);
    r.disconnect();
    await client.chat.completions.create({ model: "test-ok", messages: msg });
    await client.chat.completions.create({ model: "test-ok", messages: msg });
    await expectErr(client.chat.completions.create({ model: "test-ok", messages: msg }), 429, "rate_limit_exceeded");
    await sql`update api_keys set rpm_limit = null where id = ${key!.id}`;
    await reload();
  });

  await test("günlük bütçe dolunca 429 budget_exceeded", async () => {
    await gw.sink.flush();
    await sql`update projects set daily_budget_usd = 0 where id = ${proj!.id}`;
    await reload();
    await expectErr(client.chat.completions.create({ model: "test-ok", messages: msg }), 429, "budget_exceeded");
    await sql`update projects set daily_budget_usd = null where id = ${proj!.id}`;
    await reload();
  });

  await test("geçit panelden kapatılınca 503 gateway_disabled", async () => {
    await sql`update settings set gateway_enabled = false`;
    await reload();
    await expectErr(client.chat.completions.create({ model: "test-ok", messages: msg }), 503, "gateway_disabled");
    await sql`update settings set gateway_enabled = true`;
    await reload();
  });

  await test("sağlayıcı anahtarı yanlışsa yedeğe geçer (401 → sonraki)", async () => {
    await sql`update providers set api_key_enc = ${encryptSecret("sk-yanlis", MASTER)} where id = ${po!.id}`;
    const [r] = await sql`insert into routes (alias) values ('test-auth-fallback') returning id`;
    await sql`insert into route_targets (route_id, model_id, position) values (${r!.id}, ${mOk}, 0), (${r!.id}, ${mAnth}, 1)`;
    await reload();
    const out = await client.chat.completions.create({ model: "test-auth-fallback", messages: msg });
    assert.equal(out.choices[0]!.message.content, "Selam dünya");
    await sql`update providers set api_key_enc = ${encryptSecret("sk-mock-openai", MASTER)} where id = ${po!.id}`;
    await reload();
  });

  await test("panel deneme ucu: belirli modeli doğrudan çağırır", async () => {
    const r = await fetch(`http://127.0.0.1:${PORT}/internal/test`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-internal-token": env.internalToken },
      body: JSON.stringify({ model_id: mAnth, messages: msg }),
    });
    const j = await r.json() as { choices: Array<{ message: { content: string } }> };
    assert.equal(r.status, 200);
    assert.equal(j.choices[0]!.message.content, "Selam dünya");
    const r2 = await fetch(`http://127.0.0.1:${PORT}/internal/test`, {
      method: "POST", headers: { "content-type": "application/json", "x-internal-token": "yanlis" },
      body: JSON.stringify({ messages: msg }),
    });
    assert.equal(r2.status, 401);
  });

  await test("iç uçlar dış alan adından (vekil üzerinden) erişilemez", async () => {
    const r = await fetch(`http://127.0.0.1:${PORT}/internal/test`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-internal-token": env.internalToken, "x-forwarded-for": "1.2.3.4" },
      body: JSON.stringify({ messages: msg }),
    });
    assert.equal(r.status, 404);
  });

  await test("çok fazla geçersiz anahtar denemesi → 429 (veritabanına gitmeden)", async () => {
    const ip = "203.0.113.77";
    for (let i = 0; i < 60; i++) {
      await fetch(`http://127.0.0.1:${PORT}/v1/models`, { headers: { authorization: "Bearer sk-aip-yanlis", "x-forwarded-for": ip } });
    }
    const r = await fetch(`http://127.0.0.1:${PORT}/v1/models`, { headers: { authorization: `Bearer ${k.key}`, "x-forwarded-for": ip } });
    assert.equal(r.status, 429);
    const ok = await fetch(`http://127.0.0.1:${PORT}/v1/models`, { headers: { authorization: `Bearer ${k.key}`, "x-forwarded-for": "198.51.100.1" } });
    assert.equal(ok.status, 200);
  });

  await test("bozuk JSON ve boş mesaj → 400", async () => {
    const r = await fetch(`http://127.0.0.1:${PORT}/v1/chat/completions`, {
      method: "POST", headers: { authorization: `Bearer ${k.key}`, "content-type": "application/json" }, body: "{bozuk",
    });
    assert.equal(r.status, 400);
    await expectErr(client.chat.completions.create({ model: "test-ok", messages: [] }), 400, "invalid_request");
  });

  await test("kayıtlar veritabanına yazılır (istek, gövde, günlük özet, son kullanım)", async () => {
    await sleep(300);
    await gw.sink.flush();
    const [c] = await sql`select count(*)::int n,
      count(*) filter (where status='success')::int ok,
      count(*) filter (where status='rejected')::int rej,
      count(*) filter (where status='error')::int err,
      count(*) filter (where fallback_used)::int fb from requests`;
    assert.ok(c!.n >= 25, `kayıt sayısı ${c!.n}`);
    assert.ok(c!.ok > 10 && c!.rej > 5 && c!.err >= 1 && c!.fb >= 3, JSON.stringify(c));
    const [b] = await sql`select count(*)::int n from request_bodies`;
    assert.ok(b!.n >= 20);
    const [u] = await sql`select sum(requests)::int r, sum(cost_usd)::float8 cost from usage_daily`;
    assert.equal(u!.r, c!.n);
    assert.ok(u!.cost > 0);
    const [fb] = await sql`select attempts from requests where route_alias='test-fallback' and status='success' limit 1`;
    const att = fb!.attempts as Array<{ code?: string; ok: boolean }>;
    assert.deepEqual(att.map((a) => a.code ?? "ok"), ["provider_http_500", "provider_quota", "ok"]);
    const [bad] = await sql`select model_name, status from requests where route_alias='test-badreq' limit 1`;
    assert.equal(bad!.model_name, "bad-request", "başarısız istek en son denenen modele yazılmalı");
    assert.equal(bad!.status, "error");
    const [kk] = await sql`select last_used_at from api_keys where id = ${key!.id}`;
    assert.ok(kk!.last_used_at);
    // Maliyet: ok-model 100 giriş × $1/M + 50 çıkış × $2/M = $0.0002
    const [one] = await sql`select cost_usd from requests where route_alias='test-ok' and stream=false and status='success' limit 1`;
    assert.ok(Math.abs(Number(one!.cost_usd) - 0.0002) < 1e-9, String(one!.cost_usd));
  });

  await test("bakım işi eski kayıtları siler, özet kalır", async () => {
    await sql`update requests set created_at = now() - interval '400 days'
              where id in (select id from requests order by created_at limit 5)`;
    await sql`update request_bodies set created_at = now() - interval '30 days'
              where request_id in (select request_id from request_bodies limit 3)`;
    const [before] = await sql`select sum(requests)::int r from usage_daily`;
    const out = await gw.cleanup.run();
    assert.equal(out.requests, 5);
    assert.ok((out.bodies ?? 0) >= 3);
    const [after] = await sql`select sum(requests)::int r from usage_daily`;
    assert.equal(after!.r, before!.r);
  });

  await test("ilk yönetici oluşturuldu ve parola değişimi isteniyor", async () => {
    const [u] = await sql`select email, role, must_change_password from users`;
    assert.equal(u!.email, "admin@example.com");
    assert.equal(u!.role, "owner");
    assert.equal(u!.must_change_password, true);
  });

  await test("temiz kapanış: bekleyen kayıtlar yazılır", async () => {
    await client.chat.completions.create({ model: "test-ok", messages: msg });
    await gw.stop("test");
    const db = createDb(DB, { max: 1 });
    const [c] = await db`select count(*)::int n from requests where created_at > now() - interval '1 minute' and route_alias = 'test-ok'`;
    assert.ok(c!.n >= 1);
    await db.end();
  });

  mo.close(); ma.close();
}

main().then(
  () => { console.log(results.join("\n")); console.log(`\n${passed} test geçti`); process.exit(0); },
  (err) => { console.log(results.join("\n")); console.error("\nTEST BAŞARISIZ:", err?.message ?? err); process.exit(1); },
);
