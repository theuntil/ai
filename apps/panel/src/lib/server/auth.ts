import "server-only";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { randomToken, sha256 } from "@aip/core/crypto";
import type { Role } from "@aip/core/types";
import { db } from "./db";
import { env } from "./env";

export const SESSION_COOKIE = "aip_session";
const SESSION_DAYS = 7;

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  must_change_password: boolean;
  session_id: string;
}

const RANK: Record<Role, number> = { viewer: 1, admin: 2, owner: 3 };
export function atLeast(role: Role, min: Role): boolean { return RANK[role] >= RANK[min]; }
export function outranks(a: Role, b: Role): boolean { return RANK[a] > RANK[b]; }

export async function clientInfo(): Promise<{ ip: string | null; ua: string | null }> {
  const h = await headers();
  const xf = h.get("x-forwarded-for");
  const ip = (xf ? xf.split(",")[0]!.trim() : h.get("x-real-ip")) || null;
  return { ip: ip?.slice(0, 64) ?? null, ua: h.get("user-agent")?.slice(0, 300) ?? null };
}

export async function createSession(userId: string): Promise<void> {
  const token = randomToken(32);
  const { ip, ua } = await clientInfo();
  await db()`
    insert into sessions (id, user_id, ip, user_agent, expires_at)
    values (${sha256(token)}, ${userId}, ${ip}, ${ua}, now() + make_interval(days => ${SESSION_DAYS}::int))`;
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true, secure: env.cookieSecure, sameSite: "lax", path: "/", maxAge: SESSION_DAYS * 86400,
  });
}

export async function destroySession(): Promise<void> {
  const jar = await cookies();
  const t = jar.get(SESSION_COOKIE)?.value;
  if (t) await db()`delete from sessions where id = ${sha256(t)}`;
  jar.delete(SESSION_COOKIE);
}

/** Geçerli kullanıcı (istek başına bir kez sorgulanır) */
export const currentUser = cache(async (): Promise<SessionUser | null> => {
  const t = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!t || t.length > 100) return null;
  const id = sha256(t);
  const rows = await db()`
    select u.id, u.email, u.name, u.role, u.must_change_password, s.id as session_id,
           (s.last_seen_at < now() - interval '10 minutes') as stale
    from sessions s join users u on u.id = s.user_id
    where s.id = ${id} and s.expires_at > now() and u.is_active`;
  const r = rows[0] as unknown as (SessionUser & { stale: boolean }) | undefined;
  if (!r) return null;
  if (r.stale) {
    // Kayan süre: kullanıldıkça 7 gün uzar (10 dakikada bir yazılır)
    await db()`update sessions set last_seen_at = now(), expires_at = now() + make_interval(days => ${SESSION_DAYS}::int) where id = ${id}`;
  }
  const { stale: _s, ...user } = r;
  return user;
});

/** Sayfa koruması: giriş yoksa giriş sayfasına */
export async function requireUser(min: Role = "viewer"): Promise<SessionUser> {
  const u = await currentUser();
  if (!u) redirect("/giris");
  if (u.must_change_password) redirect("/sifre");
  if (!atLeast(u.role, min)) redirect("/");
  return u;
}

export class ActionError extends Error {}

/** İşlem koruması: yetki yoksa hata (yönlendirme değil) */
export async function requireActionUser(min: Role): Promise<SessionUser> {
  const u = await currentUser();
  if (!u) throw new ActionError("Oturumun sona erdi, yeniden giriş yap.");
  if (u.must_change_password && min !== "viewer") throw new ActionError("Önce parolanı değiştirmelisin.");
  if (!atLeast(u.role, min)) throw new ActionError("Bu işlem için yetkin yok.");
  return u;
}
