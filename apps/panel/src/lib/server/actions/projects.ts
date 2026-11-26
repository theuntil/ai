"use server";
import { z } from "zod";
import { generateApiKey } from "@aip/core/crypto";
import { db } from "../db";
import { audit } from "../audit";
import { ActionError, defineAction } from "../action";
import { bool, optNumber, optText, optUuid, reqText, slugify, uuid, uuidList } from "../schema-helpers";

const PATHS = ["/projeler", "/"];

const projectSchema = z.object({
  id: z.preprocess((v) => (v === "" ? undefined : v), uuid.optional()),
  name: reqText("Proje adı", 80),
  slug: optText(63),
  description: optText(500),
  daily_budget_usd: optNumber("Günlük bütçe", { min: 0, max: 1_000_000 }),
  monthly_budget_usd: optNumber("Aylık bütçe", { min: 0, max: 10_000_000 }),
  rpm_limit: optNumber("Dakikalık sınır", { min: 1, max: 1_000_000, int: true }),
  default_route_id: optUuid,
  allow_all_routes: bool,
  routes: uuidList,
  is_enabled: bool,
});

export const saveProject = defineAction({
  role: "admin", schema: projectSchema, notify: true, revalidate: PATHS,
  unique: "Bu kısa adla (slug) bir proje zaten var.",
  inUse: "Seçilen varsayılan model bulunamadı.",
  success: (r: { created: boolean; id: string }) => (r.created ? "Proje oluşturuldu" : "Proje güncellendi"),
  run: async (v, user) => {
    const slug = v.slug ? slugify(v.slug) : slugify(v.name);
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(slug)) throw new ActionError("Kısa ad yalnızca küçük harf, rakam ve tire içerebilir.");
    if (!v.allow_all_routes && v.routes.length === 0) throw new ActionError("En az bir model seç ya da “Tüm modeller” seçeneğini aç.");
    if (!v.allow_all_routes && v.default_route_id && !v.routes.includes(v.default_route_id)) {
      throw new ActionError("Varsayılan model, izin verilen modeller arasında olmalı.");
    }
    let id = v.id;
    await db().begin(async (tx) => {
      const row = {
        name: v.name, slug, description: v.description,
        daily_budget_usd: v.daily_budget_usd, monthly_budget_usd: v.monthly_budget_usd, rpm_limit: v.rpm_limit,
        default_route_id: v.default_route_id, allow_all_routes: v.allow_all_routes, is_enabled: v.is_enabled,
      };
      if (id) {
        const r = await tx`update projects set ${tx(row)}, updated_at = now() where id = ${id}`;
        if (r.count === 0) throw new ActionError("Proje bulunamadı.");
        await tx`delete from project_routes where project_id = ${id}`;
      } else {
        const [p] = await tx`insert into projects ${tx(row)} returning id`;
        id = p!.id as string;
      }
      if (!v.allow_all_routes && v.routes.length) {
        await tx`insert into project_routes ${tx(v.routes.map((r) => ({ project_id: id!, route_id: r })), "project_id", "route_id")}`;
      }
    });
    await audit(user, v.id ? "project_updated" : "project_created", { type: "project", id }, { name: v.name });
    return { created: !v.id, id: id! };
  },
});

export const toggleProject = defineAction({
  role: "admin", schema: z.object({ id: uuid, enabled: bool }), notify: true, revalidate: PATHS,
  success: (on: boolean) => (on ? "Proje açıldı — istekler kabul ediliyor" : "Proje kapatıldı — istekler reddedilecek"),
  run: async (v, user) => {
    await db()`update projects set is_enabled = ${v.enabled}, updated_at = now() where id = ${v.id}`;
    await audit(user, v.enabled ? "project_enabled" : "project_disabled", { type: "project", id: v.id });
    return v.enabled;
  },
});

export const deleteProject = defineAction({
  role: "admin", schema: z.object({ id: uuid }), notify: true, revalidate: PATHS,
  success: "Proje ve anahtarları silindi",
  run: async (v, user) => {
    const [p] = await db()`delete from projects where id = ${v.id} returning name`;
    if (!p) throw new ActionError("Proje bulunamadı.");
    await audit(user, "project_deleted", { type: "project", id: v.id }, { name: p.name });
  },
});

/* ============================================================
   API ANAHTARLARI
   ============================================================ */

const keySchema = z.object({
  project_id: uuid,
  name: reqText("Anahtar adı", 80),
  expires_days: optNumber("Geçerlilik süresi", { min: 1, max: 3650, int: true }),
  rpm_limit: optNumber("Dakikalık sınır", { min: 1, max: 1_000_000, int: true }),
});

export const createKey = defineAction({
  role: "admin", schema: keySchema, notify: true, revalidate: PATHS,
  inUse: "Proje bulunamadı.",
  success: "Anahtar oluşturuldu — şimdi kopyala, bir daha gösterilmeyecek",
  run: async (v, user) => {
    const k = generateApiKey();
    const [row] = await db()`
      insert into api_keys (project_id, name, prefix, key_hash, expires_at, rpm_limit, created_by)
      values (${v.project_id}, ${v.name}, ${k.prefix}, ${k.hash},
              ${v.expires_days ? db()`now() + make_interval(days => ${v.expires_days}::int)` : null},
              ${v.rpm_limit}, ${user.id})
      returning id`;
    await audit(user, "api_key_created", { type: "api_key", id: row!.id as string }, { project_id: v.project_id, name: v.name, prefix: k.prefix });
    return { key: k.key };
  },
});

export const toggleKey = defineAction({
  role: "admin", schema: z.object({ id: uuid, enabled: bool }), notify: true, revalidate: PATHS,
  success: (on: boolean) => (on ? "Anahtar açıldı" : "Anahtar kapatıldı — bu anahtarla gelen istekler hemen reddedilir"),
  run: async (v, user) => {
    await db()`update api_keys set is_enabled = ${v.enabled} where id = ${v.id}`;
    await audit(user, v.enabled ? "api_key_enabled" : "api_key_disabled", { type: "api_key", id: v.id });
    return v.enabled;
  },
});

export const deleteKey = defineAction({
  role: "admin", schema: z.object({ id: uuid }), notify: true, revalidate: PATHS,
  success: "Anahtar silindi",
  run: async (v, user) => {
    const [k] = await db()`delete from api_keys where id = ${v.id} returning prefix, name`;
    if (!k) throw new ActionError("Anahtar bulunamadı.");
    await audit(user, "api_key_deleted", { type: "api_key", id: v.id }, { prefix: k.prefix, name: k.name });
  },
});
