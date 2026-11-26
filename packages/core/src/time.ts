/**
 * Bütçe ve günlük istatistikler panelde seçilen saat dilimine göre
 * gün sınırı çizer (varsayılan Europe/Istanbul). Sunucunun UTC
 * olması gece 00:00–03:00 arasını yanlış güne yazardı.
 */
const fmtCache = new Map<string, Intl.DateTimeFormat>();

function fmt(tz: string): Intl.DateTimeFormat {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
    fmtCache.set(tz, f);
  }
  return f;
}

export function isValidTimeZone(tz: string): boolean {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true; } catch { return false; }
}

/** YYYY-MM-DD, verilen saat diliminde */
export function dayInTz(d: Date, tz: string): string {
  try { return fmt(tz).format(d); } catch { return fmt("UTC").format(d); }
}

/** YYYY-MM, verilen saat diliminde */
export function monthInTz(d: Date, tz: string): string {
  return dayInTz(d, tz).slice(0, 7);
}
