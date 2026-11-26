export type Role = "owner" | "admin" | "viewer";
export type ProviderKind = "openai" | "anthropic" | "translator";
export type RequestStatus = "success" | "error" | "rejected";

/** Proje/model yokken (ör. panel denemesi) özet tablosunda kullanılan boş kimlik */
export const NIL_UUID = "00000000-0000-0000-0000-000000000000";

export interface SettingsRow {
  gateway_enabled: boolean;
  log_bodies: boolean;
  body_retention_days: number;
  log_retention_days: number;
  timezone: string;
  global_daily_budget_usd: number | null;
  job_ai_concurrency: number;
  job_translate_concurrency: number;
  job_retention_days: number;
  job_max_attempts: number;
}

export interface ProviderRow {
  id: string;
  name: string;
  kind: ProviderKind;
  base_url: string;
  api_key_enc: string | null;
  extra_headers: Record<string, string>;
  timeout_ms: number;
  is_enabled: boolean;
}

export interface RequestOverrides {
  /** İstekten silinecek alanlar, ör. ["reasoning_effort"] */
  drop?: string[];
  /** Adı değişecek alanlar, ör. {"max_completion_tokens": "max_tokens"} */
  rename?: Record<string, string>;
  /** Her isteğe eklenecek/üzerine yazılacak alanlar */
  set?: Record<string, unknown>;
}

export interface ModelRow {
  id: string;
  provider_id: string;
  name: string;
  display_name: string | null;
  input_per_m: number;
  output_per_m: number;
  max_concurrency: number;
  queue_timeout_ms: number;
  request_overrides: RequestOverrides;
  is_enabled: boolean;
}

export interface RouteRow {
  id: string;
  alias: string;
  description: string | null;
  is_enabled: boolean;
  is_default: boolean;
}

export interface ProjectRow {
  id: string;
  name: string;
  slug: string;
  is_enabled: boolean;
  daily_budget_usd: number | null;
  monthly_budget_usd: number | null;
  rpm_limit: number | null;
  default_route_id: string | null;
  allow_all_routes: boolean;
}

export interface ApiKeyRow {
  id: string;
  project_id: string;
  name: string;
  prefix: string;
  is_enabled: boolean;
  expires_at: Date | null;
  rpm_limit: number | null;
}

/** Bir isteğin her denemesi (yedek zinciri) kayda bu biçimde düşer */
export interface AttemptLog {
  model: string;
  provider: string;
  ok: boolean;
  status?: number;
  code?: string;
  message?: string;
  ms: number;
  queue_ms?: number;
}

/** Geçidin Redis'e yazdığı canlı kuyruk görüntüsü */
export interface LiveSnapshot {
  instance: string;
  at: number;
  startedAt: number;
  inFlight: number;
  models: Array<{
    model_id: string;
    name: string;
    provider: string;
    running: number;
    waiting: number;
    limit: number;
    oldest_wait_ms: number;
  }>;
}
