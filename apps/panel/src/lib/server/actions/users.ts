"use server";
import { z } from "zod";
import { hashPassword, randomToken } from "@aip/core/crypto";
import { isValidTimeZone } from "@aip/core/time";
import type { Role } from "@aip/core/types";
import { db } from "../db";
import { audit } from "../audit";
import { ActionError, defineAction } from "../action";
import { outranks, type SessionUser } from "../auth";
import { bool, optNumber, reqNumber, reqText, uuid } from "../schema-helpers";

const ROLES = ["owner", "admin", "viewer"] as const;

/** Bir kullanıcı yalnızca kendinden düşük rütbeleri yönetebilir; sahip herkesi yönetir */
function canManage(actor: SessionUser, targetRole: Role): boolean {
  return actor.role === "owner" || outranks(actor.role, targetRole);
}

function tempPassword(): string {
  // Okunması ve yazılması kolay, tahmin edilmesi zor
  return randomToken(12).replace(/[-_]/g, "x").slice(0, 16);
}

async function assertOwnerRemains(excludeId: string): Promise<void> {
  const [r] = await db()`select count(*)::int n from users where role = 'owner' and is_active and id <> ${excludeId}`;
  if ((r?.n ?? 0) < 1) throw new ActionError("En az bir aktif sahip kalmalı.");
}

const createSchema = z.object({
  name: reqText("Ad", 80),
  email: reqText("E-posta", 200).pipe(z.email("Geçerli bir e-posta yaz")),
  role: z.enum(ROLES, { error: "Rol seç" }),
});

export const createUser = defineAction({
  role: "admin", schema: createSchema, revalidate: ["/kullanicilar"],
  unique: "Bu e-posta ile bir kullanıcı zaten var.",
  success: "Kullanıcı eklendi — geçici parolayı ilet",
  run: async (v, user) => {
    if (!canManage(user, v.role)) throw new ActionError("Bu rolde kullanıcı oluşturma yetkin yok.");
    const pw = tempPassword();
    const [u] = await db()`
      insert into users (email, name, password_hash, role, must_change_password)
      values (${v.email.toLowerCase()}, ${v.name}, ${await hashPassword(pw)}, ${v.role}, true) returning id`;
    await audit(user, "user_created", { type: "user", id: u!.id as string }, { email: v.email, role: v.role });
    return { password: pw, email: v.email.toLowerCase() };
  },
});

const updateSchema = z.object({ id: uuid, name: reqText("Ad", 80), role: z.enum(ROLES), is_active: bool });

export const updateUser = defineAction({
  role: "admin", schema: updateSchema, revalidate: ["/kullanicilar"],
  success: "Kullanıcı güncellendi",
  run: async (v, user) => {
    const [t] = await db()`select role, is_active from users where id = ${v.id}`;
    if (!t) throw new ActionError("Kullanıcı bulunamadı.");
    const self = v.id === user.id;
    if (self && (v.role !== user.role || !v.is_active)) throw new ActionError("Kendi rolünü veya durumunu değiştiremezsin.");
    if (!self && (!canManage(user, t.role as Role) || !canManage(user, v.role))) throw new ActionError("Bu kullanıcıyı yönetme yetkin yok.");
    if (t.role === "owner" && (v.role !== "owner" || !v.is_active)) await assertOwnerRemains(v.id);
    await db()`update users set name = ${v.name}, role = ${v.role}, is_active = ${v.is_active}, updated_at = now() where id = ${v.id}`;
    if (!v.is_active) await db()`delete from sessions where user_id = ${v.id}`;
    await audit(user, "user_updated", { type: "user", id: v.id }, { role: v.role, active: v.is_active });
  },
});

export const resetUserPassword = defineAction({
  role: "admin", schema: z.object({ id: uuid }), revalidate: ["/kullanicilar"],
  success: "Geçici parola oluşturuldu",
  run: async (v, user) => {
    const [t] = await db()`select role, email from users where id = ${v.id}`;
    if (!t) throw new ActionError("Kullanıcı bulunamadı.");
    if (v.id === user.id) throw new ActionError("Kendi parolanı Ayarlar → Profil bölümünden değiştir.");
    if (!canManage(user, t.role as Role)) throw new ActionError("Bu kullanıcıyı yönetme yetkin yok.");
    const pw = tempPassword();
    await db()`update users set password_hash = ${await hashPassword(pw)}, must_change_password = true, updated_at = now() where id = ${v.id}`;
    await db()`delete from sessions where user_id = ${v.id}`;
    await audit(user, "user_password_reset", { type: "user", id: v.id });
    return { password: pw, email: t.email as string };
  },
});

export const deleteUser = defineAction({
  role: "admin", schema: z.object({ id: uuid }), revalidate: ["/kullanicilar"],
  success: "Kullanıcı silindi",
  run: async (v, user) => {
    if (v.id === user.id) throw new ActionError("Kendini silemezsin.");
    const [t] = await db()`select role, email from users where id = ${v.id}`;
    if (!t) throw new ActionError("Kullanıcı bulunamadı.");
    if (!canManage(user, t.role as Role)) throw new ActionError("Bu kullanıcıyı silme yetkin yok.");
    if (t.role === "owner") await assertOwnerRemains(v.id);
    await db()`delete from users where id = ${v.id}`;
    await audit(user, "user_deleted", { type: "user", id: v.id }, { email: t.email });
  },
});

export const logoutOtherSessions = defineAction({
  role: "viewer", schema: z.object({}), revalidate: ["/ayarlar"],
  success: (n: number) => (n > 0 ? `${n} oturum kapatıldı` : "Başka açık oturum yok"),
  run: async (_v, user) => {
    const r = await db()`delete from sessions where user_id = ${user.id} and id <> ${user.session_id}`;
    await audit(user, "sessions_revoked", { type: "user", id: user.id }, { count: r.count });
    return r.count;
  },
});

/* ============================================================
   GENEL AYARLAR
   ============================================================ */

const settingsSchema = z.object({
  log_bodies: bool,
  body_retention_days: reqNumber("Gövde saklama süresi", { min: 1, max: 3650, int: true }),
  log_retention_days: reqNumber("Kayıt saklama süresi", { min: 1, max: 3650, int: true }),
  timezone: reqText("Saat dilimi", 64).refine(isValidTimeZone, "Geçersiz saat dilimi (ör. Europe/Istanbul)"),
  global_daily_budget_usd: optNumber("Genel günlük bütçe", { min: 0, max: 10_000_000 }),
  job_ai_concurrency: reqNumber("AI eşzamanlılığı", { min: 0, max: 64, int: true }),
  job_translate_concurrency: reqNumber("Çeviri eşzamanlılığı", { min: 0, max: 16, int: true }),
  job_retention_days: reqNumber("İş saklama süresi", { min: 1, max: 3650, int: true }),
  job_max_attempts: reqNumber("Deneme sayısı", { min: 1, max: 10, int: true }),
});

export const saveSettings = defineAction({
  role: "admin", schema: settingsSchema, notify: true, revalidate: ["/ayarlar", "/"],
  success: "Ayarlar kaydedildi",
  run: async (v, user) => {
    if (v.body_retention_days > v.log_retention_days) throw new ActionError("Gövde saklama süresi, kayıt saklama süresinden uzun olamaz.");
    await db()`update settings set log_bodies = ${v.log_bodies}, body_retention_days = ${v.body_retention_days},
      log_retention_days = ${v.log_retention_days}, timezone = ${v.timezone},
      global_daily_budget_usd = ${v.global_daily_budget_usd}, job_ai_concurrency = ${v.job_ai_concurrency},
      job_translate_concurrency = ${v.job_translate_concurrency}, job_retention_days = ${v.job_retention_days}, job_max_attempts = ${v.job_max_attempts}, updated_at = now()`;
    await audit(user, "settings_updated", { type: "settings" }, v);
  },
});

export const toggleGateway = defineAction({
  role: "admin", schema: z.object({ enabled: bool }), notify: true, revalidate: ["/", "/ayarlar"],
  success: (on: boolean) => (on ? "Geçit açıldı — istekler kabul ediliyor" : "Geçit kapatıldı — tüm API istekleri reddedilecek"),
  run: async (v, user) => {
    await db()`update settings set gateway_enabled = ${v.enabled}, updated_at = now()`;
    await audit(user, v.enabled ? "gateway_enabled" : "gateway_disabled", { type: "settings" });
    return v.enabled;
  },
});

