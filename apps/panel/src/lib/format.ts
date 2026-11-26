import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...a: ClassValue[]): string { return twMerge(clsx(a)); }

const nf = new Intl.NumberFormat("tr-TR");
const nfc = new Intl.NumberFormat("tr-TR", { notation: "compact", maximumFractionDigits: 1 });

export function num(n: number | null | undefined): string { return nf.format(Number(n ?? 0)); }
export function compact(n: number | null | undefined): string {
  const v = Number(n ?? 0);
  return Math.abs(v) < 10_000 ? nf.format(v) : nfc.format(v);
}

/** Dolar: küçük tutarlarda daha fazla basamak */
export function usd(n: number | null | undefined): string {
  const v = Number(n ?? 0);
  if (v === 0) return "$0";
  const digits = v < 0.01 ? 5 : v < 1 ? 4 : 2;
  return "$" + v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: digits });
}

export function pct(n: number | null | undefined, digits = 1): string {
  if (n == null || !Number.isFinite(n)) return "—";
  return `%${(n * 100).toLocaleString("tr-TR", { maximumFractionDigits: digits })}`;
}

export function ms(n: number | null | undefined): string {
  const v = Number(n ?? 0);
  if (v < 1000) return `${Math.round(v)} ms`;
  if (v < 60_000) return `${(v / 1000).toLocaleString("tr-TR", { maximumFractionDigits: 1 })} sn`;
  return `${(v / 60_000).toLocaleString("tr-TR", { maximumFractionDigits: 1 })} dk`;
}

const dtf = new Intl.DateTimeFormat("tr-TR", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Istanbul" });
const tf = new Intl.DateTimeFormat("tr-TR", { hour: "2-digit", minute: "2-digit", second: "2-digit", timeZone: "Europe/Istanbul" });

export function dateTime(d: Date | string | null | undefined): string {
  if (!d) return "—";
  return dtf.format(new Date(d));
}
export function time(d: Date | string | null | undefined): string {
  if (!d) return "—";
  return tf.format(new Date(d));
}

export function ago(d: Date | string | null | undefined): string {
  if (!d) return "hiç";
  const s = Math.round((Date.now() - new Date(d).getTime()) / 1000);
  if (s < 0) return "az sonra";
  if (s < 45) return "az önce";
  if (s < 3600) return `${Math.round(s / 60)} dk önce`;
  if (s < 86400) return `${Math.round(s / 3600)} sa önce`;
  if (s < 30 * 86400) return `${Math.round(s / 86400)} gün önce`;
  return dateTime(d);
}

export const ROLE_LABEL: Record<string, string> = { owner: "Sahip", admin: "Yönetici", viewer: "İzleyici" };
export const KIND_LABEL: Record<string, string> = { openai: "OpenAI uyumlu", anthropic: "Anthropic", translator: "Çeviri motoru" };

export const JOB_STATUS: Record<string, { label: string; tone: "neutral" | "accent" | "good" | "warn" | "bad" }> = {
  queued: { label: "Sırada", tone: "neutral" },
  running: { label: "İşleniyor", tone: "accent" },
  done: { label: "Tamamlandı", tone: "good" },
  partial: { label: "Kısmen", tone: "warn" },
  failed: { label: "Başarısız", tone: "bad" },
  canceled: { label: "İptal", tone: "neutral" },
};

export const TASK_STATUS: Record<string, { label: string; tone: "neutral" | "accent" | "good" | "warn" | "bad" }> = {
  waiting: { label: "Koşul bekliyor", tone: "neutral" },
  queued: { label: "Sırada", tone: "neutral" },
  running: { label: "Çalışıyor", tone: "accent" },
  done: { label: "Bitti", tone: "good" },
  failed: { label: "Başarısız", tone: "bad" },
  skipped: { label: "Atlandı", tone: "neutral" },
  canceled: { label: "İptal", tone: "neutral" },
};

/** Çeviri motoru durumu */
export const ENGINE_STATUS: Record<string, { label: string; tone: "good" | "warn" | "bad" | "neutral" | "accent" }> = {
  ready: { label: "Hazır", tone: "good" },
  downloading: { label: "Model indiriliyor", tone: "accent" },
  loading: { label: "Model yükleniyor", tone: "accent" },
  starting: { label: "Başlıyor", tone: "accent" },
  error: { label: "Hata", tone: "bad" },
  down: { label: "Ulaşılamıyor", tone: "bad" },
  off: { label: "Panelden kapalı", tone: "neutral" },
};
