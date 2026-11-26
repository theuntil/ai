import type { Db } from "./db.ts";
import { migrations } from "./migrations.ts";
import { hashPassword } from "./crypto.ts";

/** Birden fazla örnek aynı anda açılsa bile migration bir kez çalışsın */
const LOCK_ID = 727_101_001;

export async function runMigrations(sql: Db, log: (m: string) => void = () => {}): Promise<string[]> {
  const applied: string[] = [];
  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${LOCK_ID})`;
    await tx`
      create table if not exists schema_migrations (
        version text primary key,
        name text not null,
        applied_at timestamptz not null default now()
      )`;
    const done = new Set((await tx`select version from schema_migrations`).map((r) => r.version as string));
    for (const m of migrations) {
      if (done.has(m.version)) continue;
      log(`Veritabanı sürümü uygulanıyor: ${m.version} (${m.name})`);
      await tx.unsafe(m.sql);
      await tx`insert into schema_migrations (version, name) values (${m.version}, ${m.name})`;
      applied.push(m.version);
    }
  });
  return applied;
}

/**
 * İlk yönetici.
 *
 * Hiç kullanıcı yoksa ADMIN_EMAIL / ADMIN_PASSWORD ile "sahip"
 * oluşturulur ve ilk girişte parolasını değiştirmesi istenir.
 * Kullanıcı varsa hiçbir şey yapmaz — ortam değişkeni sonradan
 * değişse bile mevcut hesaplara dokunulmaz.
 */
export async function bootstrapOwner(
  sql: Db, email: string | undefined, password: string | undefined, log: (m: string) => void = () => {},
): Promise<void> {
  const [{ n }] = (await sql`select count(*)::int as n from users`) as unknown as [{ n: number }];
  if (n > 0) return;
  if (!email || !password) {
    log("UYARI: Hiç kullanıcı yok. İlk yönetici için ADMIN_EMAIL ve ADMIN_PASSWORD tanımlayın.");
    return;
  }
  if (password.length < 10) {
    log("UYARI: ADMIN_PASSWORD en az 10 karakter olmalı; ilk yönetici oluşturulmadı.");
    return;
  }
  const hash = await hashPassword(password);
  await sql`
    insert into users (email, name, password_hash, role, must_change_password)
    values (${email.trim().toLowerCase()}, 'Yönetici', ${hash}, 'owner', true)
    on conflict do nothing`;
  log(`İlk yönetici oluşturuldu: ${email}`);
}
