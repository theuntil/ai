"use client";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Activity, CircleSlash, Server, WifiOff } from "lucide-react";
import type { LiveSnapshot } from "@aip/core/types";
import { Badge, Card, CardHeader, Empty } from "@/components/ui/bits";
import { ENGINE_STATUS, cn, ms, num, time } from "@/lib/format";

interface Recent {
  id: string; created_at: string; status: string; route_alias: string | null; model_name: string | null;
  provider_name: string | null; latency_ms: number | null; queue_ms: number | null; fallback_used: boolean;
  error_code: string | null; stream: boolean; project_name: string | null;
}
interface Live {
  ok: boolean; instances: LiveSnapshot[]; recent: Recent[]; last5: { n: number; err: number; avg_queue: number };
  configured: Array<{ id: string; name: string; provider: string; limit: number }>;
  jobs?: Record<"ai" | "translate", { running: number; ready: number; delayed: number; oldest_ms: number; limit: number }>;
  engines?: Array<{ id: string; name: string; status: string; detail: string | null; waiting: number; tokensPerSec: number | null; busyRatio: number | null; lastError: string | null }>;
}

export function LiveQueue() {
  const [data, setData] = useState<Live | null>(null);
  const [error, setError] = useState(false);
  const [paused, setPaused] = useState(false);
  const timer = useRef<NodeJS.Timeout | null>(null);

  useEffect(() => {
    let stop = false;
    const tick = async () => {
      if (document.hidden || paused) { timer.current = setTimeout(tick, 2000); return; }
      try {
        const r = await fetch("/api/live", { cache: "no-store" });
        if (r.status === 401) { location.href = "/giris"; return; }
        setData(await r.json());
        setError(false);
      } catch { setError(true); }
      if (!stop) timer.current = setTimeout(tick, 2000);
    };
    void tick();
    return () => { stop = true; if (timer.current) clearTimeout(timer.current); };
  }, [paused]);

  if (!data) {
    return <div className="space-y-4"><div className="skeleton h-28 rounded-2xl" /><div className="skeleton h-64 rounded-2xl" /></div>;
  }

  // Tüm örneklerdeki modelleri birleştir
  const models = new Map<string, { name: string; provider: string; running: number; waiting: number; limit: number; oldest: number }>();
  for (const inst of data.instances) for (const m of inst.models) {
    const cur = models.get(m.model_id) ?? { name: m.name, provider: m.provider, running: 0, waiting: 0, limit: 0, oldest: 0 };
    cur.running += m.running; cur.waiting += m.waiting; cur.limit += m.limit; cur.oldest = Math.max(cur.oldest, m.oldest_wait_ms);
    models.set(m.model_id, cur);
  }
  for (const c of data.configured ?? []) {
    if (!models.has(c.id)) models.set(c.id, { name: c.name, provider: c.provider, running: 0, waiting: 0, limit: c.limit, oldest: 0 });
  }
  const list = [...models.entries()].sort((a, b) => (b[1].running + b[1].waiting) - (a[1].running + a[1].waiting));
  const inFlight = data.instances.reduce((a, i) => a + i.inFlight, 0);
  const waiting = list.reduce((a, [, m]) => a + m.waiting, 0);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-[13px] text-text-2">
          <span className={cn("size-2 rounded-full", error || !data.ok ? "bg-bad" : paused ? "bg-warn" : "live-dot bg-good")} />
          {error ? "Bağlantı sorunu, yeniden deneniyor…" : !data.ok ? "Redis'e ulaşılamıyor — canlı veri yok" : paused ? "Duraklatıldı" : "Canlı · 2 saniyede bir yenilenir"}
        </div>
        <button onClick={() => setPaused((p) => !p)} className="rounded-lg px-2.5 py-1 text-[13px] text-text-2 transition-colors hover:bg-surface-3 hover:text-text">
          {paused ? "Devam et" : "Duraklat"}
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Tile label="Şu an işleniyor" value={num(inFlight)} highlight={inFlight > 0} />
        <Tile label="Kuyrukta bekleyen" value={num(waiting)} tone={waiting > 0 ? "warn" : undefined} />
        <Tile label="Son 5 dk istek" value={num(data.last5.n)} sub={data.last5.err ? `${num(data.last5.err)} hata` : "hata yok"} />
        <Tile label="Ort. kuyruk bekleme" value={data.last5.avg_queue ? ms(data.last5.avg_queue) : "—"} sub="son 5 dk" />
      </div>

      {data.jobs && (
        <Card>
          <CardHeader title="İşlem hatları" description="Haber işleri iki ayrı şeritte çalışır: AI (değerlendirme, özet) ve çeviri motoru"
            action={<Link href="/isler" className="text-[13px] font-medium text-accent-text hover:underline">Tüm işler</Link>} />
          <ul className="mt-3 divide-y divide-border">
            {(["ai", "translate"] as const).map((k) => {
              const l = data.jobs![k];
              const cap = Math.max(1, l.limit);
              return (
                <li key={k} className="px-5 py-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[13.5px] font-medium">{k === "ai" ? "AI şeridi" : "Çeviri şeridi"}</span>
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {l.limit === 0 ? <Badge tone="warn">durduruldu (eşzamanlılık 0)</Badge>
                        : <Badge tone={l.running > 0 ? "accent" : "neutral"}>{l.running} çalışıyor / {l.limit}</Badge>}
                      {l.ready > 0 && <Badge tone="warn">{l.ready} sırada · en eski {ms(l.oldest_ms)}</Badge>}
                      {l.delayed > 0 && <Badge>{l.delayed} tekrar bekliyor</Badge>}
                    </div>
                  </div>
                  {k === "translate" && (data.engines ?? []).map((e) => {
                    const es = ENGINE_STATUS[e.status] ?? { label: e.status, tone: "neutral" as const };
                    return (
                      <div key={e.id} className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-text-3">
                        <span className="text-text-2">{e.name}</span>
                        <Badge tone={es.tone} dot>{es.label}</Badge>
                        {e.status === "ready" && e.tokensPerSec != null && <span className="tabular">{e.tokensPerSec} token/sn</span>}
                        {e.status === "ready" && e.busyRatio != null && <span className="tabular">doluluk %{Math.round(e.busyRatio * 100)}</span>}
                        {e.waiting > 0 && <span>{e.waiting} istek motorda bekliyor</span>}
                        {e.status !== "ready" && e.detail && <span className="truncate">{e.detail}</span>}
                      </div>
                    );
                  })}
                  <div className="mt-3 flex gap-1">
                    {Array.from({ length: Math.min(cap, 24) }).map((_, i) => (
                      <span key={i} className={cn("h-2 flex-1 rounded-full transition-colors duration-300", i < l.running ? "bg-accent" : "bg-surface-3")} />
                    ))}
                    {l.ready > 0 && Array.from({ length: Math.min(l.ready, 12) }).map((_, i) => (
                      <span key={`w${i}`} className="live-dot h-2 w-3 rounded-full bg-warn/70" />
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>
        </Card>
      )}

      <Card>
        <CardHeader title="Modeller" description="Sınırı olan modellerde dolu çubuk = aynı anda çalışan istek" />
        {list.length === 0 ? (
          <Empty icon={data.ok ? <CircleSlash /> : <WifiOff />} title={data.ok ? "Henüz etkinlik yok" : "Canlı veri alınamıyor"}
            description={data.ok ? "Geçit bir istek işlediğinde modeller burada görünür." : "Geçit ve panelin aynı Redis'e bağlı olduğundan emin ol."} />
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {list.map(([id, m]) => {
              const cap = m.limit > 0 ? m.limit : Math.max(1, m.running);
              return (
                <li key={id} className="px-5 py-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="text-[13.5px] font-medium">{m.name}</span>
                      <span className="ml-2 text-xs text-text-3">{m.provider}</span>
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                      <Badge tone={m.running > 0 ? "accent" : "neutral"}>{m.running} çalışıyor{m.limit > 0 ? ` / ${m.limit}` : ""}</Badge>
                      {m.waiting > 0 && <Badge tone="warn">{m.waiting} bekliyor · en eski {ms(m.oldest)}</Badge>}
                    </div>
                  </div>
                  <div className="mt-3 flex gap-1">
                    {Array.from({ length: Math.min(cap, 24) }).map((_, i) => (
                      <span key={i} className={cn("h-2 flex-1 rounded-full transition-colors duration-300", i < m.running ? "bg-accent" : "bg-surface-3")} />
                    ))}
                    {m.waiting > 0 && Array.from({ length: Math.min(m.waiting, 12) }).map((_, i) => (
                      <span key={`w${i}`} className="live-dot h-2 w-3 rounded-full bg-warn/70" />
                    ))}
                  </div>
                  {m.limit === 0 && <p className="mt-1.5 text-[11px] text-text-3">Eşzamanlılık sınırı yok</p>}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <Card>
          <CardHeader title="Son istekler" action={<Link href="/kayitlar" className="text-[13px] font-medium text-accent-text hover:underline">Tüm kayıtlar</Link>} />
          {data.recent.length === 0 ? <Empty icon={<Activity />} title="Kayıt yok" /> : (
            <ul className="mt-3 divide-y divide-border">
              {data.recent.map((r) => (
                <li key={r.id} className="anim-enter">
                  <Link href={`/kayitlar?id=${r.id}`} className="flex items-center gap-3 px-5 py-2.5 text-[13px] transition-colors hover:bg-surface-2">
                    <span className={cn("size-2 shrink-0 rounded-full", r.status === "success" ? "bg-good" : r.status === "error" ? "bg-bad" : "bg-text-3")} />
                    <span className="tabular w-16 shrink-0 text-xs text-text-3">{time(r.created_at)}</span>
                    <span className="min-w-0 flex-1 truncate">
                      <span className="font-medium">{r.project_name ?? "Panel"}</span>
                      <span className="text-text-3"> · {r.route_alias ?? "—"}{r.model_name ? ` → ${r.model_name}` : ""}</span>
                    </span>
                    {r.fallback_used && <Badge tone="warn">yedek</Badge>}
                    {r.error_code && r.status !== "success" && <Badge tone={r.status === "error" ? "bad" : "neutral"}>{r.error_code}</Badge>}
                    <span className="tabular hidden w-16 shrink-0 text-right text-xs text-text-3 sm:block">{r.latency_ms != null ? ms(r.latency_ms) : ""}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>
        <Card className="p-5">
          <h3 className="flex items-center gap-2 text-sm font-semibold"><Server className="size-4 text-text-3" />Geçit örnekleri</h3>
          {data.instances.length === 0 ? <p className="mt-3 text-[13px] text-text-3">Çalışan örnek görünmüyor.</p> : (
            <ul className="mt-3 space-y-3">
              {data.instances.map((i) => (
                <li key={i.instance} className="rounded-xl bg-surface-2 p-3 text-[13px]">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs">{i.instance}</span>
                    <span className="live-dot size-2 rounded-full bg-good" />
                  </div>
                  <p className="mt-1 text-xs text-text-3">Çalışma süresi: {ms(Date.now() - i.startedAt)} · {i.inFlight} açık istek</p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

function Tile({ label, value, sub, tone, highlight }: { label: string; value: string; sub?: string; tone?: "warn"; highlight?: boolean }) {
  return (
    <Card className={cn("p-4 transition-colors duration-300", highlight && "border-accent/30")}>
      <p className="text-xs text-text-3">{label}</p>
      <p className={cn("tabular mt-1 text-2xl font-semibold tracking-tight", tone === "warn" && "text-warn")}>{value}</p>
      {sub && <p className="mt-0.5 text-xs text-text-3">{sub}</p>}
    </Card>
  );
}
