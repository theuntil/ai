import type { Db } from "@aip/core/db";
import { decryptSecret, sha256 } from "@aip/core/crypto";
import type {
  ApiKeyRow, ModelRow, ProjectRow, ProviderRow, RouteRow, SettingsRow,
} from "@aip/core/types";
import type { PipelineStep } from "@aip/core/pipeline";
import { log } from "./log.ts";

export interface ProviderRuntime extends Omit<ProviderRow, "api_key_enc"> {
  apiKey: string | null;
  keyError: boolean;
}
export interface RouteRuntime extends RouteRow { targets: string[] }
export interface ProjectRuntime extends ProjectRow { allowedRouteIds: Set<string> }
export interface PipelineRuntime {
  id: string;
  project_id: string;
  slug: string;
  name: string;
  is_enabled: boolean;
  default_priority: number;
  callback_url: string | null;
  callback_secret: string | null;
  steps: PipelineStep[];
}

export interface Snapshot {
  settings: SettingsRow;
  providers: Map<string, ProviderRuntime>;
  models: Map<string, ModelRow>;
  routesById: Map<string, RouteRuntime>;
  routesByAlias: Map<string, RouteRuntime>;
  defaultRoute: RouteRuntime | null;
  projects: Map<string, ProjectRuntime>;
  pipelines: Map<string, PipelineRuntime>;
  /** anahtar: `${project_id}:${slug}` */
  pipelinesBySlug: Map<string, PipelineRuntime>;
  loadedAt: number;
}

interface CachedKey { row: ApiKeyRow | null; at: number }

const KEY_TTL_MS = 30_000;
const NEG_KEY_TTL_MS = 10_000;
const KEY_CACHE_MAX = 20_000;

/**
 * Ayar önbelleği.
 *
 * Tablolar küçük (sağlayıcı, model, rota, proje) olduğu için hepsi
 * bellekte tutulur; her istekte veritabanına gidilmez. Panel bir şey
 * değiştirince Redis üzerinden haber verir ve anında tazelenir. Redis
 * mesajı kaçarsa bile 15 saniyede bir kendiliğinden tazelenir.
 *
 * Tazeleme başarısız olursa ESKİ görüntü kullanılmaya devam eder:
 * veritabanı birkaç saniye kesilse bile istekler akmaya devam eder.
 */
export class ConfigStore {
  private snap: Snapshot | null = null;
  private keyCache = new Map<string, CachedKey>();
  private reloading: Promise<void> | null = null;
  private pendingReload = false;

  constructor(private sql: Db, private masterKey: string) {}

  get(): Snapshot {
    if (!this.snap) throw new Error("Ayarlar henüz yüklenmedi");
    return this.snap;
  }

  /** Aynı anda gelen tazeleme istekleri tek sorguda birleşir */
  reload(): Promise<void> {
    if (this.reloading) { this.pendingReload = true; return this.reloading; }
    this.reloading = this.doReload()
      .catch((err) => log.error("Ayarlar tazelenemedi (eski ayarlarla devam)", { err }))
      .finally(() => {
        this.reloading = null;
        if (this.pendingReload) { this.pendingReload = false; void this.reload(); }
      });
    return this.reloading;
  }

  /**
   * Anahtar önbelleğini geçersiz kıl. Girişler silinmez, "eski" sayılır:
   * bir sonraki istekte veritabanından tazelenir; veritabanı o an yoksa
   * eski kayıt kullanılır (kapatılan anahtar DB dönünce reddedilir).
   */
  invalidateKeys(): void { for (const v of this.keyCache.values()) v.at = 0; }

  private async doReload(): Promise<void> {
    const sql = this.sql;
    const [settings, providers, models, routes, targets, projects, projectRoutes, pipelines, steps] = await Promise.all([
      sql`select gateway_enabled, log_bodies, body_retention_days, log_retention_days, timezone, global_daily_budget_usd,
                 job_ai_concurrency, job_translate_concurrency, job_retention_days, job_max_attempts from settings limit 1`,
      sql`select id, name, kind, base_url, api_key_enc, extra_headers, timeout_ms, is_enabled from providers`,
      sql`select id, provider_id, name, display_name, input_per_m, output_per_m, max_concurrency, queue_timeout_ms, request_overrides, is_enabled from models`,
      sql`select id, alias, description, is_enabled, is_default from routes`,
      sql`select route_id, model_id from route_targets order by route_id, position`,
      sql`select id, name, slug, is_enabled, daily_budget_usd, monthly_budget_usd, rpm_limit, default_route_id, allow_all_routes from projects`,
      sql`select project_id, route_id from project_routes`,
      sql`select id, project_id, slug, name, is_enabled, default_priority, callback_url, callback_secret_enc from pipelines`,
      sql`select id, pipeline_id, key, name, kind, position, is_enabled, config, condition from pipeline_steps order by pipeline_id, position, created_at`,
    ]);

    const s = settings[0] as unknown as SettingsRow | undefined;
    if (!s) throw new Error("settings satırı yok");

    const prevProviders = this.snap?.providers;
    const pmap = new Map<string, ProviderRuntime>();
    for (const r of providers as unknown as ProviderRow[]) {
      let apiKey: string | null = null;
      let keyError = false;
      if (r.api_key_enc) {
        try { apiKey = decryptSecret(r.api_key_enc, this.masterKey); }
        catch (err) {
          keyError = true;
          if (!prevProviders?.get(r.id)?.keyError) {
            log.error("Sağlayıcı anahtarı çözülemedi — MASTER_KEY değişmiş olabilir", { provider: r.name, err });
          }
        }
      }
      const { api_key_enc: _omit, ...rest } = r;
      pmap.set(r.id, { ...rest, extra_headers: r.extra_headers ?? {}, apiKey, keyError });
    }

    const mmap = new Map<string, ModelRow>();
    for (const m of models as unknown as ModelRow[]) {
      mmap.set(m.id, { ...m, request_overrides: m.request_overrides ?? {} });
    }

    const tmap = new Map<string, string[]>();
    for (const t of targets as unknown as Array<{ route_id: string; model_id: string }>) {
      const arr = tmap.get(t.route_id) ?? [];
      arr.push(t.model_id);
      tmap.set(t.route_id, arr);
    }
    const rById = new Map<string, RouteRuntime>();
    const rByAlias = new Map<string, RouteRuntime>();
    let def: RouteRuntime | null = null;
    for (const r of routes as unknown as RouteRow[]) {
      const rt: RouteRuntime = { ...r, targets: tmap.get(r.id) ?? [] };
      rById.set(r.id, rt);
      rByAlias.set(r.alias.toLowerCase(), rt);
      if (r.is_default) def = rt;
    }

    const prMap = new Map<string, Set<string>>();
    for (const pr of projectRoutes as unknown as Array<{ project_id: string; route_id: string }>) {
      const set = prMap.get(pr.project_id) ?? new Set<string>();
      set.add(pr.route_id);
      prMap.set(pr.project_id, set);
    }
    const projMap = new Map<string, ProjectRuntime>();
    for (const p of projects as unknown as ProjectRow[]) {
      projMap.set(p.id, { ...p, allowedRouteIds: prMap.get(p.id) ?? new Set() });
    }

    const stepMap = new Map<string, PipelineStep[]>();
    for (const st of steps as unknown as Array<PipelineStep & { pipeline_id: string }>) {
      const { pipeline_id, ...step } = st;
      const arr = stepMap.get(pipeline_id) ?? [];
      arr.push(step);
      stepMap.set(pipeline_id, arr);
    }
    const plMap = new Map<string, PipelineRuntime>();
    const plBySlug = new Map<string, PipelineRuntime>();
    for (const pl of pipelines as unknown as Array<Omit<PipelineRuntime, "steps" | "callback_secret"> & { callback_secret_enc: string | null }>) {
      let secret: string | null = null;
      if (pl.callback_secret_enc) {
        try { secret = decryptSecret(pl.callback_secret_enc, this.masterKey); }
        catch { log.error("Hat webhook anahtarı çözülemedi — MASTER_KEY değişmiş olabilir", { hat: pl.slug }); }
      }
      const { callback_secret_enc: _e, ...rest } = pl;
      const rt: PipelineRuntime = { ...rest, callback_secret: secret, steps: stepMap.get(pl.id) ?? [] };
      plMap.set(pl.id, rt);
      plBySlug.set(`${pl.project_id}:${pl.slug}`, rt);
    }

    this.snap = {
      settings: s,
      providers: pmap,
      models: mmap,
      routesById: rById,
      routesByAlias: rByAlias,
      defaultRoute: def,
      projects: projMap,
      pipelines: plMap,
      pipelinesBySlug: plBySlug,
      loadedAt: Date.now(),
    };
  }

  /**
   * API anahtarını doğrula. Geçersiz anahtarlar da kısa süre önbelleğe
   * alınır: biri rastgele anahtarlarla saldırsa veritabanı yorulmasın.
   */
  async findKey(raw: string): Promise<ApiKeyRow | null> {
    const hash = sha256(raw);
    const now = Date.now();
    const hit = this.keyCache.get(hash);
    if (hit && now - hit.at < (hit.row ? KEY_TTL_MS : NEG_KEY_TTL_MS)) return hit.row;

    let rows;
    try {
      rows = await this.sql`
        select id, project_id, name, prefix, is_enabled, expires_at, rpm_limit
        from api_keys where key_hash = ${hash} limit 1`;
    } catch (err) {
      // Veritabanı geçici olarak yoksa: daha önce doğrulanmış anahtar çalışmaya devam etsin
      if (hit?.row) return hit.row;
      throw Object.assign(new Error("Anahtar şu an doğrulanamıyor (veritabanı erişilemiyor)"), { cause: err, dbDown: true });
    }
    const row = (rows[0] as unknown as ApiKeyRow | undefined) ?? null;
    if (this.keyCache.size >= KEY_CACHE_MAX) this.keyCache.clear();
    this.keyCache.set(hash, { row, at: now });
    return row;
  }
}
