import "server-only";
import { revalidatePath } from "next/cache";
import type { z } from "zod";
import type { Role } from "@aip/core/types";
import { ActionError, requireActionUser, type SessionUser } from "./auth";
import { isFkViolation, isUniqueViolation } from "./db";
import { notifyGateway } from "./redis";
import type { ActionState } from "../action-state";

interface Opts<S extends z.ZodType, R> {
  role: Role;
  schema: S;
  /** Benzersizlik ihlalinde gösterilecek mesaj */
  unique?: string;
  /** Silme engellendiğinde (bağlı kayıt var) gösterilecek mesaj */
  inUse?: string;
  /** Geçide değişiklik bildirilsin mi? */
  notify?: boolean;
  revalidate?: string[];
  run: (input: z.infer<S>, user: SessionUser) => Promise<R>;
  success: string | ((r: R) => string);
}

/** FormData → düz nesne. Aynı isimden birden fazla alan dizi olur. */
export function formToObject(fd: FormData): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of fd.entries()) {
    if (k.startsWith("$ACTION")) continue;
    if (k.endsWith("[]")) {
      const key = k.slice(0, -2);
      (out[key] = (out[key] as unknown[] | undefined) ?? []);
      (out[key] as unknown[]).push(v);
    } else out[k] = v;
  }
  return out;
}

/**
 * Tüm panel işlemlerinin ortak kalıbı:
 * yetki → doğrulama → işlem → geçide bildir → sayfayı tazele.
 * Hatalar kullanıcıya anlaşılır Türkçe mesaj olarak döner; ham
 * veritabanı hatası asla ekrana gitmez.
 */
export function defineAction<S extends z.ZodType, R = unknown>(o: Opts<S, R>) {
  return async (_prev: ActionState, fd: FormData): Promise<ActionState> => {
    try {
      const user = await requireActionUser(o.role);
      const parsed = o.schema.safeParse(formToObject(fd));
      if (!parsed.success) {
        const fieldErrors: Record<string, string> = {};
        for (const issue of parsed.error.issues) {
          const k = String(issue.path[0] ?? "_");
          if (!fieldErrors[k]) fieldErrors[k] = issue.message;
        }
        return { ok: false, error: Object.values(fieldErrors)[0] ?? "Geçersiz bilgi", fieldErrors, at: Date.now() };
      }
      const r = await o.run(parsed.data, user);
      if (o.notify) await notifyGateway("config");
      for (const p of o.revalidate ?? []) revalidatePath(p, "layout");
      const message = typeof o.success === "function" ? o.success(r) : o.success;
      return { ok: true, message, data: r as unknown, at: Date.now() };
    } catch (err) {
      if (err instanceof ActionError) return { ok: false, error: err.message, at: Date.now() };
      if (isUniqueViolation(err)) return { ok: false, error: o.unique ?? "Bu kayıt zaten var.", at: Date.now() };
      if (isFkViolation(err)) return { ok: false, error: o.inUse ?? "Bu kayıt başka yerlerde kullanılıyor.", at: Date.now() };
      console.error("[panel] işlem hatası", err);
      return { ok: false, error: "Beklenmeyen bir hata oldu. Tekrar dene; sürerse kayıtlara bak.", at: Date.now() };
    }
  };
}

export { ActionError };
