import { z } from "zod";

/** Form alanları metin gelir; boş metin = değer yok */
export const optText = (max = 500) =>
  z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? null : typeof v === "string" ? v.trim() : v),
    z.string().max(max, `En fazla ${max} karakter`).nullable());

export const reqText = (label: string, max = 200) =>
  z.preprocess((v) => (typeof v === "string" ? v.trim() : v),
    z.string({ error: `${label} gerekli` }).min(1, `${label} gerekli`).max(max, `${label} en fazla ${max} karakter olabilir`));

export const optNumber = (label: string, opts: { min?: number; max?: number; int?: boolean } = {}) =>
  z.preprocess((v) => {
    if (v == null) return null;
    const s = String(v).trim().replace(",", ".");
    if (s === "") return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : NaN;
  }, z.number({ error: `${label} sayı olmalı` })
    .refine((n) => !Number.isNaN(n), `${label} sayı olmalı`)
    .refine((n) => opts.min == null || n >= opts.min, `${label} en az ${opts.min} olmalı`)
    .refine((n) => opts.max == null || n <= opts.max, `${label} en fazla ${opts.max} olabilir`)
    .refine((n) => !opts.int || Number.isInteger(n), `${label} tam sayı olmalı`)
    .nullable());

export const reqNumber = (label: string, opts: { min?: number; max?: number; int?: boolean } = {}) =>
  optNumber(label, opts).refine((n) => n != null, `${label} gerekli`).transform((n) => n as number);

export const bool = z.preprocess((v) => v === true || v === "1" || v === "on" || v === "true", z.boolean());

export const uuid = z.string().uuid("Geçersiz kimlik");
export const optUuid = z.preprocess((v) => (v === "" || v == null ? null : v), z.string().uuid().nullable());

export const uuidList = z.preprocess(
  (v) => (Array.isArray(v) ? v : v == null || v === "" ? [] : [v]),
  z.array(z.string().uuid()).max(50),
);

/** Metin alanından JSON nesnesi */
export const jsonObject = (label: string) =>
  z.preprocess((v) => {
    if (v == null || (typeof v === "string" && v.trim() === "")) return {};
    if (typeof v !== "string") return v;
    try { return JSON.parse(v); } catch { return Symbol.for("bad-json"); }
  }, z.record(z.string(), z.unknown(), { error: `${label} geçerli bir JSON nesnesi olmalı` }));

export function slugify(s: string): string {
  const map: Record<string, string> = { ç: "c", ğ: "g", ı: "i", ö: "o", ş: "s", ü: "u", Ç: "c", Ğ: "g", İ: "i", Ö: "o", Ş: "s", Ü: "u" };
  return s.replace(/[çğıöşüÇĞİÖŞÜ]/g, (c) => map[c] ?? c)
    .toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "proje";
}
