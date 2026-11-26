/**
 * Kayıt için veriyi kısalt: uzun metinler, büyük diziler ve görseller
 * (base64) veritabanını şişirmesin. Her istek gövdesi en fazla
 * birkaç on KB yer kaplar.
 */
export function clip(v: unknown, depth = 0): unknown {
  if (depth > 8) return "[…]";
  if (typeof v === "string") {
    if (v.startsWith("data:") && v.length > 200) return `[gömülü veri, ${Math.round(v.length / 1024)} KB]`;
    return v.length > 8000 ? v.slice(0, 8000) + `… [+${v.length - 8000} karakter]` : v;
  }
  if (Array.isArray(v)) {
    const out = v.slice(0, 100).map((x) => clip(x, depth + 1));
    if (v.length > 100) out.push(`[+${v.length - 100} öğe]`);
    return out;
  }
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    let n = 0;
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (n++ >= 100) { out["…"] = "[kısaltıldı]"; break; }
      out[k] = clip(x, depth + 1);
    }
    return out;
  }
  return v;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
