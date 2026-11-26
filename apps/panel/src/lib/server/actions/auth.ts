"use server";
import { redirect } from "next/navigation";
import { z } from "zod";
import { DUMMY_PASSWORD_HASH, hashPassword, verifyPassword } from "@aip/core/crypto";
import { db } from "../db";
import { clientInfo, createSession, currentUser, destroySession } from "../auth";
import { audit } from "../audit";
import type { ActionState } from "../../action-state";

const MAX_FAILS = 8;
const WINDOW_MIN = 15;

export async function loginAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const email = String(fd.get("email") ?? "").trim().toLowerCase().slice(0, 200);
  const password = String(fd.get("password") ?? "").slice(0, 200);
  if (!email || !password) return { ok: false, error: "E-posta ve parola gerekli.", at: Date.now() };

  const { ip } = await clientInfo();
  const sql = db();

  // Kaba kuvvet koruması: son 15 dakikada bu e-posta veya IP için çok fazla hatalı deneme
  const [f] = await sql`
    select count(*)::int as n from audit_log
    where action = 'login_failed' and created_at > now() - make_interval(mins => ${WINDOW_MIN}::int)
      and (meta->>'email' = ${email} or (${ip}::text is not null and ip = ${ip}))`;
  if ((f?.n ?? 0) >= MAX_FAILS) {
    return { ok: false, error: `Çok fazla hatalı deneme. ${WINDOW_MIN} dakika sonra tekrar dene.`, at: Date.now() };
  }

  const [u] = await sql`select id, email, password_hash, is_active from users where lower(email) = ${email}`;
  // Kullanıcı yoksa da aynı süre harca (zamanlama ile e-posta tahmini olmasın)
  const ok = await verifyPassword(password, (u?.password_hash as string) ?? DUMMY_PASSWORD_HASH);
  if (!u || !ok || !u.is_active) {
    await audit(null, "login_failed", { type: "user", id: (u?.id as string) ?? null }, { email });
    return { ok: false, error: "E-posta veya parola hatalı.", at: Date.now() };
  }

  await createSession(u.id as string);
  await sql`update users set last_login_at = now() where id = ${u.id}`;
  await audit({ id: u.id as string, email: u.email as string }, "login");
  redirect("/");
}

export async function logoutAction(): Promise<void> {
  const u = await currentUser();
  await destroySession();
  if (u) await audit(u, "logout");
  redirect("/giris");
}

const pwSchema = z.object({
  current: z.string().min(1, "Mevcut parolanı yaz"),
  next: z.string().min(10, "Yeni parola en az 10 karakter olmalı").max(200),
  confirm: z.string(),
}).refine((v) => v.next === v.confirm, { message: "Yeni parolalar eşleşmiyor", path: ["confirm"] })
  .refine((v) => v.next !== v.current, { message: "Yeni parola eskisiyle aynı olamaz", path: ["next"] });

export async function changePasswordAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const u = await currentUser();
  if (!u) return { ok: false, error: "Oturumun sona erdi.", at: Date.now() };
  const p = pwSchema.safeParse(Object.fromEntries(fd.entries()));
  if (!p.success) {
    const fieldErrors: Record<string, string> = {};
    for (const i of p.error.issues) fieldErrors[String(i.path[0])] ??= i.message;
    return { ok: false, error: Object.values(fieldErrors)[0]!, fieldErrors, at: Date.now() };
  }
  const sql = db();
  const [row] = await sql`select password_hash from users where id = ${u.id}`;
  if (!row || !(await verifyPassword(p.data.current, row.password_hash as string))) {
    return { ok: false, error: "Mevcut parola hatalı.", fieldErrors: { current: "Mevcut parola hatalı" }, at: Date.now() };
  }
  const hash = await hashPassword(p.data.next);
  await sql`update users set password_hash = ${hash}, must_change_password = false, updated_at = now() where id = ${u.id}`;
  // Diğer cihazlardaki oturumları kapat
  await sql`delete from sessions where user_id = ${u.id} and id <> ${u.session_id}`;
  await audit(u, "password_changed", { type: "user", id: u.id });
  return { ok: true, message: "Parolan değiştirildi. Diğer cihazlardaki oturumlar kapatıldı.", at: Date.now() };
}
