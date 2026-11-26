import { requireUser } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { Badge, Card, PageHeader } from "@/components/ui/bits";
import { LastLogin, NewUserDialog, RoleBadge, UserActions, type UserRow } from "./users-ui";

export const metadata = { title: "Kullanıcılar" };

export default async function UsersPage() {
  const me = await requireUser("admin");
  const users = await db()`
    select id, name, email, role, is_active, must_change_password, last_login_at, created_at
    from users order by case role when 'owner' then 0 when 'admin' then 1 else 2 end, created_at`;

  return (
    <>
      <PageHeader title="Kullanıcılar" description="Paneli kimlerin kullanabileceği ve neler yapabileceği. Her değişiklik denetim kaydına geçer."
        action={<NewUserDialog actorRole={me.role} />} />
      <Card>
        <ul className="divide-y divide-border">
          {(users as unknown as UserRow[]).map((u) => {
            const initials = u.name.split(/\s+/).map((s) => s[0]).join("").slice(0, 2).toUpperCase();
            return (
              <li key={u.id} className="anim-enter flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center">
                <div className="flex min-w-0 flex-1 items-center gap-3">
                  <span className={`flex size-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold ${u.is_active ? "bg-accent-soft text-accent-text" : "bg-surface-3 text-text-3"}`}>{initials}</span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13.5px] font-medium">{u.name}</span>
                      {u.id === me.id && <Badge>sen</Badge>}
                      <RoleBadge role={u.role} />
                      {!u.is_active && <Badge tone="bad">pasif</Badge>}
                      {u.must_change_password && u.is_active && <Badge tone="warn">parola bekleniyor</Badge>}
                    </div>
                    <p className="truncate text-xs text-text-3">{u.email} · <LastLogin at={u.last_login_at} /></p>
                  </div>
                </div>
                <UserActions u={u} actorRole={me.role} actorId={me.id} />
              </li>
            );
          })}
        </ul>
      </Card>
    </>
  );
}
