import type { Db } from "@aip/core/db";
import { dayInTz, monthInTz } from "@aip/core/time";
import { log } from "./log.ts";

interface Spend { day: number; month: number }

/**
 * Harcama takibi (bütçe kontrolü için).
 *
 * Veritabanındaki günlük özet 10 saniyede bir okunur; arada geçen
 * istekler bellekte eklenir. Bütçe bu yüzden "yaklaşık"tır: sınır
 * birkaç saniyelik gecikmeyle uygulanır, birkaç kuruş aşılabilir.
 * Her istekte veritabanına sorgu atmaktan çok daha sağlıklıdır.
 */
export class SpendTracker {
  private base = new Map<string, Spend>();     // proje -> harcama (db)
  private delta = new Map<string, Spend>();    // tazelemeden sonra eklenen
  private globalBase = 0;
  private globalDelta = 0;
  private dayKey = "";
  private monthKey = "";
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(private sql: Db, private tz: () => string) {}

  start(): void {
    void this.refresh();
    this.timer = setInterval(() => void this.refresh(), 10_000);
    this.timer.unref();
  }
  stop(): void { if (this.timer) clearInterval(this.timer); }

  async refresh(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const now = new Date();
      const tz = this.tz();
      const day = dayInTz(now, tz);
      const month = monthInTz(now, tz);
      // Yeni tazeleme dönemi: bundan sonra gelenler yeni deltaya
      const newDelta = new Map<string, Spend>();
      const prevDelta = this.delta;
      this.delta = newDelta;
      let prevGlobalDelta = this.globalDelta;
      this.globalDelta = 0;

      try {
        const rows = await this.sql`
          select project_key::text as p,
                 coalesce(sum(cost_usd) filter (where day = ${day}::date), 0)::float8 as d,
                 coalesce(sum(cost_usd), 0)::float8 as m
          from usage_daily
          where day >= ${month + "-01"}::date and day <= ${day}::date
          group by project_key`;
        const base = new Map<string, Spend>();
        let g = 0;
        for (const r of rows as unknown as Array<{ p: string; d: number; m: number }>) {
          base.set(r.p, { day: r.d, month: r.m });
          g += r.d;
        }
        this.base = base;
        this.globalBase = g;
        this.dayKey = day;
        this.monthKey = month;
        prevGlobalDelta = 0;
      } catch (err) {
        // Okuma başarısız: eski deltayı geri koy, hiçbir harcama kaybolmasın
        for (const [k, v] of prevDelta) this.addTo(this.delta, k, v.day, v.month);
        this.globalDelta += prevGlobalDelta;
        log.warn("Harcama özeti okunamadı", { err });
      }
    } finally {
      this.busy = false;
    }
  }

  private addTo(m: Map<string, Spend>, k: string, d: number, mo: number) {
    const cur = m.get(k) ?? { day: 0, month: 0 };
    cur.day += d; cur.month += mo;
    m.set(k, cur);
  }

  record(projectId: string | null, cost: number): void {
    if (!cost || cost <= 0) return;
    // Gün değiştiyse sonraki tazeleme düzeltir
    if (projectId) this.addTo(this.delta, projectId, cost, cost);
    this.globalDelta += cost;
  }

  project(projectId: string): Spend {
    const now = new Date();
    const tz = this.tz();
    if (dayInTz(now, tz) !== this.dayKey) {
      // Gece yarısı geçti, tazeleme gelene kadar günlük harcama 0
      const sameMonth = monthInTz(now, tz) === this.monthKey;
      const b = this.base.get(projectId);
      const d = this.delta.get(projectId);
      return { day: d?.day ?? 0, month: sameMonth ? (b?.month ?? 0) + (d?.month ?? 0) : (d?.month ?? 0) };
    }
    const b = this.base.get(projectId) ?? { day: 0, month: 0 };
    const d = this.delta.get(projectId) ?? { day: 0, month: 0 };
    return { day: b.day + d.day, month: b.month + d.month };
  }

  globalToday(): number {
    if (dayInTz(new Date(), this.tz()) !== this.dayKey) return this.globalDelta;
    return this.globalBase + this.globalDelta;
  }
}
