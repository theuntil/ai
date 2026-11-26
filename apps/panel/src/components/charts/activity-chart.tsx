"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { cn, num, usd } from "@/lib/format";

interface Bucket { key: string; label: string; success: number; errors: number; rejected: number; cost: number }

/**
 * Zaman içinde istekler (yığılmış sütun: başarılı + hatalı + reddedilen)
 * veya maliyet (tek seri). İnce sütunlar, 2px boşluk, üzerine gelince
 * ayrıntı. Tek eksen — iki ölçü asla aynı grafikte üst üste binmez.
 */
export function ActivityChart({ buckets }: { buckets: Bucket[] }) {
  const [mode, setMode] = useState<"req" | "cost">("req");
  const [hover, setHover] = useState<number | null>(null);

  // Gerçek genişlikte çiz: sütun köşeleri esneyip bozulmasın
  const box = useRef<HTMLDivElement | null>(null);
  const [W, setW] = useState(720);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => { if (e) setW(Math.max(280, Math.round(e.contentRect.width))); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = 220, PAD_L = 44, PAD_B = 24, PAD_T = 8;
  const n = Math.max(1, buckets.length);
  const slot = (W - PAD_L) / n;
  const barW = Math.max(3, Math.min(28, slot * 0.62));

  const max = useMemo(() => {
    const vals = buckets.map((b) => (mode === "req" ? b.success + b.errors + b.rejected : b.cost));
    const m = Math.max(0, ...vals);
    if (m === 0) return mode === "req" ? 4 : 0.01;
    // Güzel tavan değeri
    const pow = 10 ** Math.floor(Math.log10(m));
    const steps = [1, 2, 2.5, 5, 10];
    for (const s of steps) if (m <= s * pow) return s * pow;
    return 10 * pow;
  }, [buckets, mode]);

  const y = (v: number) => PAD_T + (H - PAD_T - PAD_B) * (1 - v / max);
  const ticks = [0, max / 2, max];
  // Etiketler çakışmasın: her ~80 piksele en fazla bir tarih
  const labelEvery = Math.max(1, Math.ceil(n / Math.max(3, Math.floor((W - PAD_L) / 80))));
  const empty = buckets.every((b) => b.success + b.errors + b.rejected === 0);
  const h = hover != null && !empty ? buckets[hover] : null;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3 px-5">
        <div className="inline-flex rounded-xl bg-surface-3 p-0.5 text-[13px]">
          {([["req", "İstekler"], ["cost", "Maliyet"]] as const).map(([v, l]) => (
            <button
              key={v} onClick={() => setMode(v)}
              className={cn("rounded-[10px] px-3 py-1 font-medium transition-all duration-200",
                mode === v ? "bg-surface text-text shadow-[var(--shadow-sm)]" : "text-text-3 hover:text-text-2")}
            >{l}</button>
          ))}
        </div>
        <div className="flex items-center gap-4 text-xs text-text-2">
          {mode === "req" ? (
            <>
              <Legend color="var(--series-1)" label="Başarılı" />
              <Legend color="var(--critical)" label="Hata" />
              <Legend color="var(--border-strong)" label="Reddedildi" />
            </>
          ) : <Legend color="var(--series-1)" label="Maliyet (USD)" />}
        </div>
      </div>

      <div className="relative px-3" ref={box}>
        <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="block h-[220px] w-full" role="img"
          aria-label={mode === "req" ? "Zaman içinde istek sayısı" : "Zaman içinde maliyet"}
          onMouseLeave={() => setHover(null)}>
          {ticks.map((t, i) => (
            <g key={i}>
              <line x1={PAD_L} x2={W} y1={y(t)} y2={y(t)} stroke="var(--grid)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            </g>
          ))}
          {buckets.map((b, i) => {
            const cx = PAD_L + slot * i + slot / 2;
            const x = cx - barW / 2;
            const active = hover === i;
            const dim = hover != null && !active ? 0.45 : 1;
            if (mode === "cost") {
              const top = y(b.cost);
              const hh = Math.max(0, y(0) - top);
              return (
                <g key={b.key} opacity={dim} style={{ transition: "opacity 150ms" }}>
                  {hh > 0 && <rect className="col-grow" x={x} y={top} width={barW} height={hh} rx={Math.min(4, barW / 2)} fill="var(--series-1)" style={{ animationDelay: `${i * 12}ms` }} />}
                  <rect x={PAD_L + slot * i} y={0} width={slot} height={H} fill="transparent" onMouseEnter={() => setHover(i)} />
                </g>
              );
            }
            // Yığılmış: alttan başarılı, hata, reddedilen — aralarında 2px boşluk
            const segs = [
              { v: b.success, c: "var(--series-1)" },
              { v: b.errors, c: "var(--critical)" },
              { v: b.rejected, c: "var(--border-strong)" },
            ].filter((s) => s.v > 0);
            let acc = 0;
            return (
              <g key={b.key} opacity={dim} style={{ transition: "opacity 150ms" }}>
                {segs.map((s, si) => {
                  const y0 = y(acc), y1 = y(acc + s.v);
                  acc += s.v;
                  const gap = si > 0 ? 2 : 0;
                  const hh = Math.max(1, y0 - y1 - gap);
                  const isTop = si === segs.length - 1;
                  return (
                    <rect key={si} className="col-grow" x={x} y={y1} width={barW} height={hh}
                      rx={isTop ? Math.min(4, barW / 2) : 1} fill={s.c} style={{ animationDelay: `${i * 12}ms` }} />
                  );
                })}
                <rect x={PAD_L + slot * i} y={0} width={slot} height={H} fill="transparent" onMouseEnter={() => setHover(i)} />
              </g>
            );
          })}
          <line x1={PAD_L} x2={W} y1={y(0)} y2={y(0)} stroke="var(--border-strong)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        </svg>

        {/* Eksen etiketleri SVG dışında: ölçeklenince bozulmasın */}
        <div className="pointer-events-none absolute inset-x-3 top-0 h-[220px]">
          {ticks.map((t, i) => (
            <span key={i} className="tabular absolute left-0 -translate-y-1/2 text-[11px] text-text-3" style={{ top: `${(y(t) / H) * 100}%` }}>
              {mode === "req" ? num(Math.round(t)) : usd(t)}
            </span>
          ))}
        </div>
        <div className="relative mt-1 h-4" style={{ marginLeft: `${(PAD_L / W) * 100}%` }}>
          {buckets.map((b, i) => (i % labelEvery === 0 || i === n - 1) && (
            <span key={b.key} className="absolute -translate-x-1/2 whitespace-nowrap text-[11px] text-text-3" style={{ left: `${((i + 0.5) / n) * 100}%` }}>
              {b.label}
            </span>
          ))}
        </div>

        {h && hover != null && (
          <div
            className="pointer-events-none absolute top-2 z-10 min-w-40 rounded-xl border border-border bg-surface px-3 py-2.5 text-xs shadow-[var(--shadow-lg)] transition-[left] duration-100"
            style={{
              left: `calc(${((PAD_L + slot * hover + slot / 2) / W) * 100}% + 12px)`,
              transform: hover > n * 0.65 ? "translateX(calc(-100% - 24px))" : undefined,
            }}
          >
            <p className="mb-1.5 font-medium text-text">{h.label}</p>
            {mode === "req" ? (
              <div className="space-y-1 text-text-2">
                <Row color="var(--series-1)" label="Başarılı" value={num(h.success)} />
                <Row color="var(--critical)" label="Hata" value={num(h.errors)} />
                <Row color="var(--border-strong)" label="Reddedildi" value={num(h.rejected)} />
              </div>
            ) : <Row color="var(--series-1)" label="Maliyet" value={usd(h.cost)} />}
          </div>
        )}

        {empty && mode === "req" && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center pb-6 text-[13px] text-text-3">Bu dönemde istek yok</div>
        )}
      </div>
    </div>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return <span className="inline-flex items-center gap-1.5"><span className="size-2.5 rounded-[3px]" style={{ background: color }} />{label}</span>;
}
function Row({ color, label, value }: { color: string; label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="inline-flex items-center gap-1.5"><span className="size-2 rounded-[2px]" style={{ background: color }} />{label}</span>
      <span className="tabular font-medium text-text">{value}</span>
    </div>
  );
}
