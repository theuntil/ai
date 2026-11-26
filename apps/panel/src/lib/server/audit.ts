import "server-only";
import { db } from "./db";
import { clientInfo, type SessionUser } from "./auth";

/** Panelde yapılan her değişiklik kayda geçer: kim, ne zaman, neyi */
export async function audit(
  user: Pick<SessionUser, "id" | "email"> | null,
  action: string,
  target?: { type: string; id?: string | null },
  meta: Record<string, unknown> = {},
): Promise<void> {
  try {
    const { ip } = await clientInfo();
    await db()`
      insert into audit_log (user_id, user_email, action, target_type, target_id, meta, ip)
      values (${user?.id ?? null}, ${user?.email ?? null}, ${action}, ${target?.type ?? null},
              ${target?.id ?? null}, ${meta as never}, ${ip})`;
  } catch {
    // Denetim kaydı yazılamazsa işlemi bozma
  }
}
