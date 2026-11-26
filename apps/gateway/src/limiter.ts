import type { LiveSnapshot } from "@aip/core/types";

export class QueueTimeout extends Error {
  constructor(public waitedMs: number, public full: boolean) {
    super(full ? "Model kuyruğu dolu" : "Model kuyruğunda bekleme süresi aşıldı");
  }
}

interface Waiter {
  resolve: () => void;
  reject: (e: Error) => void;
  at: number;
  timer: NodeJS.Timeout | null;
  onAbort: (() => void) | null;
  signal: AbortSignal | undefined;
}

interface Gate {
  running: number;
  limit: number;
  waiters: Waiter[];
  name: string;
  provider: string;
  lastUsed: number;
}

/** Bir model için en fazla bekleyen istek: bellek sınırsız büyümesin */
const MAX_WAITERS = 500;

/**
 * Model başına eşzamanlılık sınırı ve bekleme kuyruğu.
 *
 * Kendi sunucundaki model (llama.cpp) aynı anda ancak 1–2 isteği
 * kaldırır. Sınır dolunca istek burada sıraya girer; belirlenen süre
 * içinde sıra gelmezse zincirdeki bir sonraki modele (ör. dış
 * sağlayıcı) geçilir.
 */
export class ConcurrencyLimiter {
  private gates = new Map<string, Gate>();

  private gate(modelId: string, limit: number, name: string, provider: string): Gate {
    let g = this.gates.get(modelId);
    if (!g) {
      g = { running: 0, limit, waiters: [], name, provider, lastUsed: Date.now() };
      this.gates.set(modelId, g);
    }
    g.limit = limit;
    g.name = name;
    g.provider = provider;
    g.lastUsed = Date.now();
    return g;
  }

  /**
   * Yer ayır. Dönen `release` mutlaka BİR KEZ çağrılmalı; ikinci
   * çağrı etkisizdir (çift bırakma sayacı bozmasın).
   */
  async acquire(
    modelId: string, limit: number, timeoutMs: number,
    meta: { name: string; provider: string }, signal?: AbortSignal,
  ): Promise<{ release: () => void; waitedMs: number }> {
    const g = this.gate(modelId, limit, meta.name, meta.provider);
    const start = Date.now();

    const makeRelease = () => {
      let done = false;
      return () => {
        if (done) return;
        done = true;
        g.running = Math.max(0, g.running - 1);
        g.lastUsed = Date.now();
        this.drain(g);
      };
    };

    if (limit <= 0 || g.running < limit) {
      g.running++;
      return { release: makeRelease(), waitedMs: 0 };
    }
    if (timeoutMs <= 0 || g.waiters.length >= MAX_WAITERS) {
      throw new QueueTimeout(0, true);
    }
    if (signal?.aborted) throw new Error("İstemci bağlantıyı kapattı");

    await new Promise<void>((resolve, reject) => {
      const w: Waiter = { resolve, reject, at: start, timer: null, onAbort: null, signal };
      const remove = () => {
        const i = g.waiters.indexOf(w);
        if (i >= 0) g.waiters.splice(i, 1);
        if (w.timer) clearTimeout(w.timer);
        if (w.onAbort && signal) signal.removeEventListener("abort", w.onAbort);
      };
      w.timer = setTimeout(() => { remove(); reject(new QueueTimeout(Date.now() - start, false)); }, timeoutMs);
      if (signal) {
        w.onAbort = () => { remove(); reject(new Error("İstemci bağlantıyı kapattı")); };
        signal.addEventListener("abort", w.onAbort, { once: true });
      }
      w.resolve = () => { remove(); resolve(); };
      g.waiters.push(w);
    });
    // drain() running'i bizim adımıza artırdı
    return { release: makeRelease(), waitedMs: Date.now() - start };
  }

  private drain(g: Gate): void {
    while (g.waiters.length > 0 && (g.limit <= 0 || g.running < g.limit)) {
      const w = g.waiters[0]!;
      g.running++;
      w.resolve();  // kendini listeden çıkarır
    }
  }

  inFlight(): number {
    let n = 0;
    for (const g of this.gates.values()) n += g.running;
    return n;
  }

  snapshot(instance: string, startedAt: number): LiveSnapshot {
    const now = Date.now();
    const models: LiveSnapshot["models"] = [];
    for (const [id, g] of this.gates) {
      // Bir saattir kullanılmayan boş kapıları temizle
      if (g.running === 0 && g.waiters.length === 0 && now - g.lastUsed > 3_600_000) {
        this.gates.delete(id);
        continue;
      }
      models.push({
        model_id: id, name: g.name, provider: g.provider,
        running: g.running, waiting: g.waiters.length, limit: g.limit,
        oldest_wait_ms: g.waiters[0] ? now - g.waiters[0].at : 0,
      });
    }
    return { instance, at: now, startedAt, inFlight: this.inFlight(), models };
  }
}
