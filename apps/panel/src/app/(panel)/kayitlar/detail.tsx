"use client";
import { useEffect, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { AlertTriangle, CheckCircle2, CircleSlash, Clock } from "lucide-react";
import type { AttemptLog } from "@aip/core/types";
import { Dialog, SheetContent } from "@/components/ui/dialog";
import { Badge, Mono } from "@/components/ui/bits";
import { CopyButton } from "@/components/ui/controls";
import { cn, dateTime, ms, num, usd } from "@/lib/format";

interface Detail {
  id: string; created_at: string; source: string; status: string; http_status: number; error_code: string | null; error_message: string | null;
  project_name: string | null; key_name: string | null; key_prefix: string | null; route_alias: string | null;
  model_name: string | null; provider_name: string | null; attempts: AttemptLog[]; fallback_used: boolean; stream: boolean;
  tokens_in: number; tokens_out: number; cost_usd: number; latency_ms: number | null; queue_ms: number | null; client_ip: string | null;
  body_request: unknown; body_response: unknown;
}

const STATUS = {
  success: { label: "Başarılı", tone: "good" as const, icon: <CheckCircle2 /> },
  error: { label: "Hata", tone: "bad" as const, icon: <AlertTriangle /> },
  rejected: { label: "Reddedildi", tone: "neutral" as const, icon: <CircleSlash /> },
};

export function RequestDetail() {
  const sp = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const id = sp.get("id");
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    let alive = true;
    setD(null); setErr(null);
    fetch(`/api/requests/${id}`, { cache: "no-store" })
      .then(async (r) => { const j = await r.json(); if (!alive) return; if (!r.ok) setErr(j.error ?? "Yüklenemedi"); else setD(j); })
      .catch(() => alive && setErr("Yüklenemedi"));
    return () => { alive = false; };
  }, [id]);

  const close = () => {
    const q = new URLSearchParams(sp.toString());
    q.delete("id");
    window.history.replaceState(null, "", `${path}${q.size ? `?${q}` : ""}`);
  };

  const st = d ? STATUS[d.status as keyof typeof STATUS] : null;
  return (
    <Dialog open={!!id} onOpenChange={(o) => !o && close()}>
      <SheetContent title="İstek ayrıntısı" description={id ?? undefined}>
        {err && <p className="p-5 text-[13px] text-bad">{err}</p>}
        {!d && !err && <div className="space-y-3 p-5">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton h-16" />)}</div>}
        {d && st && (
          <div className="anim-enter space-y-6 p-5">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={st.tone} className="[&_svg]:size-3.5">{st.icon}{st.label}</Badge>
              <Badge>HTTP {d.http_status}</Badge>
              {d.fallback_used && <Badge tone="warn">yedek model kullanıldı</Badge>}
              {d.stream && <Badge>akış</Badge>}
              {d.source === "panel" && <Badge tone="accent">panel denemesi</Badge>}
            </div>

            {d.error_message && (
              <div className="rounded-xl bg-bad-soft p-3 text-[13px] text-bad">
                <p className="font-medium">{d.error_code}</p>
                <p className="mt-0.5 break-words leading-relaxed">{d.error_message}</p>
              </div>
            )}

            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-[13px]">
              <Item k="Zaman" v={dateTime(d.created_at)} />
              <Item k="Proje" v={d.project_name ?? "—"} />
              <Item k="Anahtar" v={d.key_name ? <>{d.key_name} <Mono>{d.key_prefix}…</Mono></> : "—"} />
              <Item k="İstenen ad" v={d.route_alias ? <Mono>{d.route_alias}</Mono> : "—"} />
              <Item k="Yanıtlayan model" v={d.model_name ? `${d.model_name} · ${d.provider_name}` : "—"} />
              <Item k="Süre" v={d.latency_ms != null ? ms(d.latency_ms) : "—"} />
              <Item k="Kuyrukta bekleme" v={d.queue_ms ? ms(d.queue_ms) : "—"} />
              <Item k="Token" v={`${num(d.tokens_in)} giriş · ${num(d.tokens_out)} çıkış`} />
              <Item k="Maliyet" v={usd(d.cost_usd)} />
              <Item k="İstemci IP" v={d.client_ip ?? "—"} />
            </dl>

            {d.attempts?.length > 0 && (
              <div>
                <h4 className="mb-2 text-[13px] font-semibold">Denemeler</h4>
                <ol className="relative space-y-2 border-l border-border pl-4">
                  {d.attempts.map((a, i) => (
                    <li key={i} className="relative">
                      <span className={cn("absolute -left-[21px] top-2.5 size-2.5 rounded-full ring-4 ring-surface", a.ok ? "bg-good" : "bg-bad")} />
                      <div className="rounded-xl border border-border p-3 text-[13px]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium">{a.model} <span className="font-normal text-text-3">· {a.provider}</span></span>
                          <span className="tabular inline-flex items-center gap-1 text-xs text-text-3"><Clock className="size-3" />{ms(a.ms)}{a.queue_ms ? ` (kuyruk ${ms(a.queue_ms)})` : ""}</span>
                        </div>
                        {!a.ok && <p className="mt-1 text-xs text-bad"><span className="font-medium">{a.code}</span>{a.status ? ` · HTTP ${a.status}` : ""}{a.message ? ` — ${a.message}` : ""}</p>}
                      </div>
                    </li>
                  ))}
                </ol>
              </div>
            )}

            <Json title="İstek" value={d.body_request} />
            <Json title="Yanıt" value={d.body_response} />
            {d.body_request == null && <p className="text-xs text-text-3">İstek ve yanıt içeriği saklanmamış (ayarlardan kapalı ya da saklama süresi dolmuş).</p>}
          </div>
        )}
      </SheetContent>
    </Dialog>
  );
}

function Item({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="min-w-0"><dt className="text-xs text-text-3">{k}</dt><dd className="mt-0.5 break-words">{v}</dd></div>;
}

function Json({ title, value }: { title: string; value: unknown }) {
  if (value == null) return null;
  const text = JSON.stringify(value, null, 2);
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <h4 className="text-[13px] font-semibold">{title}</h4>
        <CopyButton value={text} />
      </div>
      <pre className="max-h-80 overflow-auto rounded-xl bg-surface-3 p-3 font-mono text-[11.5px] leading-relaxed">{text}</pre>
    </div>
  );
}
