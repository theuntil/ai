type Level = "debug" | "info" | "warn" | "error";
const ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

let minLevel: Level = "info";
let format: "json" | "pretty" = "json";
let instance = "";

export function configureLog(level: Level, fmt: "json" | "pretty", inst: string): void {
  minLevel = ORDER[level] ? level : "info";
  format = fmt;
  instance = inst;
}

function ser(v: unknown): unknown {
  if (v instanceof Error) {
    return { name: v.name, message: v.message, code: (v as { code?: unknown }).code, stack: v.stack?.split("\n").slice(0, 6).join("\n") };
  }
  return v;
}

function write(level: Level, msg: string, ctx?: Record<string, unknown>): void {
  if (ORDER[level] < ORDER[minLevel]) return;
  const c: Record<string, unknown> = {};
  if (ctx) for (const [k, v] of Object.entries(ctx)) c[k] = ser(v);
  if (format === "json") {
    const line = JSON.stringify({ t: new Date().toISOString(), lvl: level, inst: instance, msg, ...c });
    (level === "error" || level === "warn" ? process.stderr : process.stdout).write(line + "\n");
  } else {
    const extra = Object.keys(c).length ? " " + JSON.stringify(c) : "";
    const line = `${new Date().toISOString().slice(11, 19)} ${level.toUpperCase().padEnd(5)} ${msg}${extra}`;
    (level === "error" || level === "warn" ? process.stderr : process.stdout).write(line + "\n");
  }
}

export const log = {
  debug: (m: string, c?: Record<string, unknown>) => write("debug", m, c),
  info: (m: string, c?: Record<string, unknown>) => write("info", m, c),
  warn: (m: string, c?: Record<string, unknown>) => write("warn", m, c),
  error: (m: string, c?: Record<string, unknown>) => write("error", m, c),
};

/** Aynı uyarıyı dakikada bir kez yaz — log dosyası şişmesin */
const lastWarn = new Map<string, number>();
export function warnThrottled(key: string, msg: string, ctx?: Record<string, unknown>, everyMs = 60_000): void {
  const now = Date.now();
  if ((lastWarn.get(key) ?? 0) + everyMs > now) return;
  lastWarn.set(key, now);
  if (lastWarn.size > 500) lastWarn.clear();
  write("warn", msg, ctx);
}
