import Link from "next/link";
import { Suspense } from "react";
import { ScrollText } from "lucide-react";
import { requireUser } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { Badge, Card, Empty, PageHeader } from "@/components/ui/bits";
import { RowLink } from "@/components/ui/row-link";
import { Select } from "@/components/ui/field";
import { buttonClass } from "@/components/ui/button-styles";
import { RequestDetail } from "./detail";
import { cn, dateTime, ms, num, usd } from "@/lib/format";

export const metadata = { title: "Kayıtlar" };
const PAGE = 50;

type SP = { proje?: string; durum?: string; ad?: string; once?: string; id?: string };

export default async function LogsPage({ searchParams }: { searchParams: Promise<SP> }) {
  await requireUser();
  const sp = await searchParams;
  const sql = db();

  const project = sp.proje && /^[0-9a-f-]{36}$/i.test(sp.proje) ? sp.proje : null;
  const status = ["success", "error", "rejected"].includes(sp.durum ?? "") ? sp.durum! : null;
  const alias = sp.ad?.trim().slice(0, 100) || null;
  // Sayfalama: "once" = son görülen kaydın zamanı|kimliği (kayıt eklendikçe kaymaz)
  let beforeAt: string | null = null, beforeId: string | null = null;
  if (sp.once) {
    const [a, b] = sp.once.split("|");
    if (a && b && !Number.isNaN(Date.parse(a)) && /^[0-9a-f-]{36}$/i.test(b)) { beforeAt = a; beforeId = b; }
  }

  const where = sql`and`.join([
    sql`true`,
    project && sql`r.project_id = ${project}`,
    status && sql`r.status = ${status}`,
    alias && sql`r.route_alias ilike ${"%" + alias.replace(/[%_\\]/g, "\\$&") + "%"}`,
    beforeAt && sql`(r.created_at, r.id) < (${beforeAt}::timestamptz, ${beforeId}::uuid)`,
  ]);

  const [rows, projects] = await Promise.all([
    sql`
      select r.id, r.created_at, r.status, r.http_status, r.route_alias, r.model_name, r.provider_name, r.error_code,
             r.fallback_used, r.stream, r.tokens_in, r.tokens_out, r.cost_usd, r.latency_ms, r.source, p.name as project_name
      from requests r left join projects p on p.id = r.project_id
      where ${where}
      order by r.created_at desc, r.id desc limit ${PAGE + 1}`,
    sql`select id, name from projects order by name`,
  ]);
  const hasMore = rows.length > PAGE;
  const list = rows.slice(0, PAGE);
  const last = list[list.length - 1];
  const qs = (extra: Record<string, string | null>) => {
    const q = new URLSearchParams();
    if (project) q.set("proje", project);
    if (status) q.set("durum", status);
    if (alias) q.set("ad", alias);
    for (const [k, v] of Object.entries(extra)) { if (v) q.set(k, v); else q.delete(k); }
    return q.size ? `?${q}` : "";
  };

  return (
    <>
      <PageHeader title="Kayıtlar" description="Geçitten geçen her istek. Bir satıra tıklayınca denemeleri, süreleri ve içeriği görürsün." />

      <Card className="mb-4 p-3">
        <form className="grid gap-2 sm:grid-cols-[1fr_1fr_1fr_auto]" action="/kayitlar">
          <Select name="proje" defaultValue={project ?? ""}>
            <option value="">Tüm projeler</option>
            {projects.map((p) => <option key={p.id as string} value={p.id as string}>{p.name as string}</option>)}
          </Select>
          <Select name="durum" defaultValue={status ?? ""}>
            <option value="">Tüm durumlar</option>
            <option value="success">Başarılı</option>
            <option value="error">Hata</option>
            <option value="rejected">Reddedildi</option>
          </Select>
          <input name="ad" defaultValue={alias ?? ""} placeholder="Takma ad ara…"
            className="h-10 rounded-xl border border-border bg-surface px-3 text-sm shadow-[var(--shadow-sm)] transition-[border-color,box-shadow] focus:border-accent focus:shadow-[0_0_0_3px_var(--ring)] focus:outline-none" />
          <div className="flex gap-2">
            <button className={buttonClass("primary", "md", "flex-1")}>Filtrele</button>
            {(project || status || alias) && <Link href="/kayitlar" className={buttonClass("ghost")}>Temizle</Link>}
          </div>
        </form>
      </Card>

      <Card>
        {list.length === 0 ? (
          <Empty icon={<ScrollText />} title="Kayıt yok" description={project || status || alias ? "Bu filtrelerle eşleşen istek yok." : "Geçitten henüz istek geçmedi."} />
        ) : (
          <ul className="divide-y divide-border">
            {list.map((r) => {
              const s = r.status as string;
              return (
                <li key={r.id as string}>
                  <RowLink href={`/kayitlar${qs({ id: r.id as string, once: sp.once ?? null })}`}
                    className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-1 px-5 py-3 text-[13px] transition-colors hover:bg-surface-2 sm:grid-cols-[auto_150px_1fr_auto_auto]">
                    <span className={cn("size-2 rounded-full", s === "success" ? "bg-good" : s === "error" ? "bg-bad" : "bg-text-3")} title={s} />
                    <span className="tabular hidden text-xs text-text-3 sm:block">{dateTime(r.created_at as Date)}</span>
                    <span className="min-w-0 truncate">
                      <span className="font-medium">{(r.project_name as string) ?? (r.source === "panel" ? "Panel" : "—")}</span>
                      <span className="text-text-3"> · {(r.route_alias as string) ?? "—"}{r.model_name ? ` → ${r.model_name}` : ""}</span>
                    </span>
                    <span className="flex items-center gap-1.5">
                      {r.fallback_used ? <Badge tone="warn">yedek</Badge> : null}
                      {r.stream ? <Badge>akış</Badge> : null}
                      {s !== "success" && r.error_code ? <Badge tone={s === "error" ? "bad" : "neutral"}>{r.error_code as string}</Badge> : null}
                    </span>
                    <span className="tabular hidden w-36 text-right text-xs text-text-3 sm:block">
                      {r.latency_ms != null ? ms(r.latency_ms as number) : "—"} · {usd(r.cost_usd as number)}
                    </span>
                    <span className="tabular col-span-2 col-start-2 text-xs text-text-3 sm:hidden">
                      {dateTime(r.created_at as Date)} · {r.latency_ms != null ? ms(r.latency_ms as number) : "—"} · {num((r.tokens_in as number) + (r.tokens_out as number))} token
                    </span>
                  </RowLink>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {(hasMore || beforeAt) && (
        <div className="mt-4 flex justify-between">
          {beforeAt ? <Link href={`/kayitlar${qs({ once: null })}`} className={buttonClass("secondary", "sm")}>En yeniler</Link> : <span />}
          {hasMore && last && (
            <Link href={`/kayitlar${qs({ once: `${new Date(last.created_at as Date).toISOString()}|${last.id}` })}`} className={buttonClass("secondary", "sm")}>Daha eski →</Link>
          )}
        </div>
      )}

      <Suspense><RequestDetail /></Suspense>
    </>
  );
}
