/**
 * Veritabanı sürümleri.
 *
 * Her sürüm bir kez, sırayla ve tek işlem (transaction) içinde
 * çalışır. Çalışmış bir sürüm ASLA değiştirilmez; değişiklik her
 * zaman yeni bir sürüm olarak eklenir.
 *
 * SQL dosya yerine kod içinde: derlenmiş imaja dosya kopyalamayı
 * unutmak gibi bir hata olamaz.
 */
export interface Migration { version: string; name: string; sql: string }

export const migrations: Migration[] = [
  {
    version: "0001",
    name: "temel şema",
    sql: /* sql */ `
-- ============================================================
--  KULLANICILAR VE OTURUMLAR
-- ============================================================
create table users (
  id             uuid primary key default gen_random_uuid(),
  email          text not null,
  name           text not null,
  password_hash  text not null,
  role           text not null check (role in ('owner','admin','viewer')),
  is_active      boolean not null default true,
  must_change_password boolean not null default false,
  last_login_at  timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create unique index users_email_uq on users (lower(email));

create table sessions (
  id            text primary key,              -- jetonun sha256 özeti
  user_id       uuid not null references users(id) on delete cascade,
  ip            text,
  user_agent    text,
  created_at    timestamptz not null default now(),
  last_seen_at  timestamptz not null default now(),
  expires_at    timestamptz not null
);
create index sessions_user_idx on sessions (user_id);
create index sessions_expires_idx on sessions (expires_at);

-- ============================================================
--  GENEL AYARLAR (tek satır)
-- ============================================================
create table settings (
  id                      boolean primary key default true check (id),
  gateway_enabled         boolean not null default true,
  log_bodies              boolean not null default true,
  body_retention_days     int not null default 14  check (body_retention_days between 1 and 3650),
  log_retention_days      int not null default 180 check (log_retention_days between 1 and 3650),
  timezone                text not null default 'Europe/Istanbul',
  global_daily_budget_usd numeric(14,4) check (global_daily_budget_usd is null or global_daily_budget_usd >= 0),
  updated_at              timestamptz not null default now()
);
insert into settings (id) values (true);

-- ============================================================
--  SAĞLAYICILAR, MODELLER, ROTALAR
-- ============================================================
create table providers (
  id             uuid primary key default gen_random_uuid(),
  name           text not null,
  kind           text not null check (kind in ('openai','anthropic')),
  base_url       text not null,
  api_key_enc    text,
  extra_headers  jsonb not null default '{}'::jsonb,
  timeout_ms     int not null default 120000 check (timeout_ms between 1000 and 1800000),
  is_enabled     boolean not null default true,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create unique index providers_name_uq on providers (lower(name));

create table models (
  id                 uuid primary key default gen_random_uuid(),
  provider_id        uuid not null references providers(id) on delete restrict,
  name               text not null,                 -- sağlayıcıdaki model adı
  display_name       text,
  input_per_m        numeric(14,6) not null default 0 check (input_per_m >= 0),
  output_per_m       numeric(14,6) not null default 0 check (output_per_m >= 0),
  max_concurrency    int not null default 0 check (max_concurrency >= 0),        -- 0 = sınırsız
  queue_timeout_ms   int not null default 30000 check (queue_timeout_ms between 0 and 600000),
  request_overrides  jsonb not null default '{}'::jsonb,
  is_enabled         boolean not null default true,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  unique (provider_id, name)
);

create table routes (
  id           uuid primary key default gen_random_uuid(),
  alias        text not null,
  description  text,
  is_enabled   boolean not null default true,
  is_default   boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint routes_alias_format check (alias ~ '^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$')
);
create unique index routes_alias_uq on routes (lower(alias));
create unique index routes_one_default on routes (is_default) where is_default;

create table route_targets (
  route_id  uuid not null references routes(id) on delete cascade,
  model_id  uuid not null references models(id) on delete cascade,
  position  int not null,
  primary key (route_id, model_id)
);
create index route_targets_model_idx on route_targets (model_id);

-- ============================================================
--  PROJELER VE ANAHTARLAR
-- ============================================================
create table projects (
  id                  uuid primary key default gen_random_uuid(),
  name                text not null,
  slug                text not null,
  description         text,
  is_enabled          boolean not null default true,
  daily_budget_usd    numeric(14,4) check (daily_budget_usd is null or daily_budget_usd >= 0),
  monthly_budget_usd  numeric(14,4) check (monthly_budget_usd is null or monthly_budget_usd >= 0),
  rpm_limit           int check (rpm_limit is null or rpm_limit > 0),
  default_route_id    uuid references routes(id) on delete set null,
  allow_all_routes    boolean not null default true,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint projects_slug_format check (slug ~ '^[a-z0-9][a-z0-9-]{0,62}$')
);
create unique index projects_slug_uq on projects (slug);

create table project_routes (
  project_id  uuid not null references projects(id) on delete cascade,
  route_id    uuid not null references routes(id) on delete cascade,
  primary key (project_id, route_id)
);

create table api_keys (
  id            uuid primary key default gen_random_uuid(),
  project_id    uuid not null references projects(id) on delete cascade,
  name          text not null,
  prefix        text not null,
  key_hash      text not null unique,
  is_enabled    boolean not null default true,
  expires_at    timestamptz,
  rpm_limit     int check (rpm_limit is null or rpm_limit > 0),
  last_used_at  timestamptz,
  created_by    uuid references users(id) on delete set null,
  created_at    timestamptz not null default now()
);
create index api_keys_project_idx on api_keys (project_id);

-- ============================================================
--  İSTEK KAYITLARI VE İSTATİSTİK
--  requests: ayrıntılı kayıt, saklama süresi dolunca silinir.
--  usage_daily: günlük özet, kalıcıdır ve çok küçüktür.
-- ============================================================
create table requests (
  id              uuid primary key,
  created_at      timestamptz not null default now(),
  source          text not null default 'api' check (source in ('api','panel')),
  project_id      uuid references projects(id) on delete set null,
  api_key_id      uuid references api_keys(id) on delete set null,
  route_alias     text,
  provider_id     uuid references providers(id) on delete set null,
  model_id        uuid references models(id) on delete set null,
  provider_name   text,
  model_name      text,
  status          text not null check (status in ('success','error','rejected')),
  http_status     int,
  error_code      text,
  error_message   text,
  attempts        jsonb not null default '[]'::jsonb,
  fallback_used   boolean not null default false,
  stream          boolean not null default false,
  tokens_in       int not null default 0,
  tokens_out      int not null default 0,
  cost_usd        numeric(16,8) not null default 0,
  latency_ms      int,
  queue_ms        int,
  client_ip       text
);
create index requests_created_idx on requests (created_at desc);
create index requests_project_created_idx on requests (project_id, created_at desc);
create index requests_status_created_idx on requests (status, created_at desc);
create index requests_model_created_idx on requests (model_id, created_at desc);

create table request_bodies (
  request_id  uuid primary key references requests(id) on delete cascade,
  created_at  timestamptz not null default now(),
  request     jsonb,
  response    jsonb
);
create index request_bodies_created_idx on request_bodies (created_at);

create table usage_daily (
  day          date not null,
  project_key  uuid not null,   -- FK yok: proje silinse de geçmiş kalır. Projesiz istek = NIL_UUID
  model_key    uuid not null,
  project_name text,
  model_name   text,
  requests     int not null default 0,
  success      int not null default 0,
  errors       int not null default 0,
  rejected     int not null default 0,
  tokens_in    bigint not null default 0,
  tokens_out   bigint not null default 0,
  cost_usd     numeric(18,8) not null default 0,
  latency_sum  bigint not null default 0,
  primary key (day, project_key, model_key)
);
create index usage_daily_project_day_idx on usage_daily (project_key, day);

-- ============================================================
--  DENETİM KAYDI
-- ============================================================
create table audit_log (
  id           bigint generated always as identity primary key,
  created_at   timestamptz not null default now(),
  user_id      uuid references users(id) on delete set null,
  user_email   text,
  action       text not null,
  target_type  text,
  target_id    text,
  meta         jsonb not null default '{}'::jsonb,
  ip           text
);
create index audit_log_created_idx on audit_log (created_at desc);
create index audit_log_action_created_idx on audit_log (action, created_at desc);
`,
  },
  {
    version: "0002",
    name: "işlem hatları, iş kuyruğu, çeviri motoru",
    sql: /* sql */ `
-- ============================================================
--  ÇEVİRİ MOTORU: yeni sağlayıcı türü
--  İş kuyruğundan gelen istekler kayıtlarda "job" kaynağıyla görünür
-- ============================================================
alter table providers drop constraint providers_kind_check;
alter table providers add constraint providers_kind_check check (kind in ('openai','anthropic','translator'));

alter table requests drop constraint requests_source_check;
alter table requests add constraint requests_source_check check (source in ('api','panel','job'));

-- ============================================================
--  AYARLAR: işçi eşzamanlılığı ve iş saklama süresi
-- ============================================================
alter table settings
  add column job_ai_concurrency        int not null default 4  check (job_ai_concurrency between 0 and 64),
  add column job_translate_concurrency int not null default 1  check (job_translate_concurrency between 0 and 16),
  add column job_retention_days        int not null default 30 check (job_retention_days between 1 and 3650);

-- ============================================================
--  İŞLEM HATLARI
--  Bir proje, bir hatta iş bırakır; hat sırayla tanımlı adımları
--  çalıştırır. Adımlar panelden açılıp kapanır, koşula bağlanır.
-- ============================================================
create table pipelines (
  id                  uuid primary key default gen_random_uuid(),
  project_id          uuid not null references projects(id) on delete cascade,
  slug                text not null,
  name                text not null,
  description         text,
  is_enabled          boolean not null default true,
  default_priority    int not null default 0,
  callback_url        text,
  callback_secret_enc text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint pipelines_slug_format check (slug ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  unique (project_id, slug)
);

create table pipeline_steps (
  id           uuid primary key default gen_random_uuid(),
  pipeline_id  uuid not null references pipelines(id) on delete cascade,
  key          text not null,
  name         text not null,
  kind         text not null check (kind in ('ai_json','translate')),
  position     int not null default 0,
  is_enabled   boolean not null default true,
  config       jsonb not null default '{}'::jsonb,
  condition    jsonb,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint pipeline_steps_key_format check (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  unique (pipeline_id, key)
);
create index pipeline_steps_pipeline_idx on pipeline_steps (pipeline_id, position);

-- ============================================================
--  İŞLER VE GÖREVLER
--  Bir iş = bir haber. Görev = bir adımın bir parçası
--  (ör. çeviri adımı her dil için ayrı görev).
-- ============================================================
create table jobs (
  id                 uuid primary key default gen_random_uuid(),
  project_id         uuid not null references projects(id) on delete cascade,
  pipeline_id        uuid references pipelines(id) on delete set null,
  api_key_id         uuid references api_keys(id) on delete set null,
  external_id        text,
  priority           int not null default 0,
  status             text not null default 'queued'
                     check (status in ('queued','running','done','partial','failed','canceled')),
  input              jsonb not null,
  result             jsonb not null default '{}'::jsonb,
  error              text,
  callback_url       text,
  callback_status    text check (callback_status in ('pending','sent','failed')),
  callback_attempts  int not null default 0,
  callback_next_at   timestamptz,
  callback_error     text,
  created_at         timestamptz not null default now(),
  updated_at         timestamptz not null default now(),
  finished_at        timestamptz
);
create unique index jobs_external_uq on jobs (pipeline_id, external_id) where external_id is not null;
create index jobs_created_idx on jobs (created_at desc);
create index jobs_status_created_idx on jobs (status, created_at desc);
create index jobs_project_created_idx on jobs (project_id, created_at desc);
create index jobs_finished_idx on jobs (finished_at) where finished_at is not null;
create index jobs_callback_due_idx on jobs (callback_next_at) where callback_status = 'pending';

create table job_tasks (
  id            uuid primary key default gen_random_uuid(),
  job_id        uuid not null references jobs(id) on delete cascade,
  step_key      text not null,
  kind          text not null check (kind in ('ai_json','translate')),
  lane          text not null check (lane in ('ai','translate')),
  lang          text not null default '',
  status        text not null
                check (status in ('waiting','queued','running','done','failed','skipped','canceled')),
  priority      int not null default 0,
  attempts      int not null default 0,
  max_attempts  int not null default 3,
  run_after     timestamptz not null default now(),
  locked_by     text,
  locked_until  timestamptz,
  result        jsonb,
  error         text,
  error_code    text,
  engine        text,
  ms            int,
  created_at    timestamptz not null default now(),
  started_at    timestamptz,
  finished_at   timestamptz,
  unique (job_id, step_key, lang)
);
-- İşçinin "sıradaki görev" sorgusu bu indeksten okur
create index job_tasks_ready_idx on job_tasks (lane, priority desc, created_at) where status = 'queued';
create index job_tasks_running_idx on job_tasks (locked_until) where status = 'running';
create index job_tasks_job_idx on job_tasks (job_id);
`,
  },
  {
    version: "0003",
    name: "iş deneme sayısı ayarı, sorgu indeksleri",
    sql: `
-- Bir görev en fazla kaç kez denenir (panel › Ayarlar). Bütçe doluyken
-- yapılan bekletmeler bu hakkı harcamaz.
alter table settings
  add column job_max_attempts int not null default 5 check (job_max_attempts between 1 and 10);

-- Panel sorguları (hat bazında sayımlar, son 24 saat istatistikleri, sonuç akışı)
create index jobs_pipeline_created_idx on jobs (pipeline_id, created_at desc);
create index jobs_project_finished_idx on jobs (project_id, finished_at) where finished_at is not null;
create index jobs_callback_failed_idx on jobs (finished_at desc) where callback_status = 'failed';
create index job_tasks_kind_created_idx on job_tasks (kind, created_at desc);
`,
  },
];
