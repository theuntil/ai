import "server-only";
import { db } from "./db";

/** Adım düzenleyicisinin seçenek listeleri */
export async function pipelineOptions() {
  const sql = db();
  const [routes, engines, projects] = await Promise.all([
    // Sohbet modelleri: çeviri motoru içeren takma adlar hariç
    sql`select r.alias from routes r
        where not exists (select 1 from route_targets t join models m on m.id = t.model_id join providers p on p.id = m.provider_id
                          where t.route_id = r.id and p.kind = 'translator')
        order by r.alias`,
    sql`select m.id, coalesce(m.display_name, m.name) as label, p.name as provider, m.is_enabled and p.is_enabled as on
        from models m join providers p on p.id = m.provider_id where p.kind = 'translator' order by label`,
    sql`select id, name from projects order by name`,
  ]);
  return {
    routes: routes.map((r) => ({ value: r.alias as string, label: r.alias as string })),
    engines: engines.map((e) => ({ value: e.id as string, label: `${e.label} — ${e.provider}${e.on ? "" : " (kapalı)"}` })),
    projects: projects.map((p) => ({ value: p.id as string, label: p.name as string })),
  };
}
