import { LogOut } from "lucide-react";
import { atLeast, requireUser } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { logoutOtherSessions } from "@/lib/server/actions/users";
import { Card, CardHeader, Mono, PageHeader } from "@/components/ui/bits";
import { ConfirmButton } from "@/components/ui/controls";
import { PasswordForm } from "@/components/password-form";
import { GatewaySwitch, SettingsForm, type SettingsData } from "./settings-ui";
import { ago, dateTime, ROLE_LABEL } from "@/lib/format";

export const metadata = { title: "Ayarlar" };

const ACTION_LABEL: Record<string, string> = {
  login: "Giriş yaptı", logout: "Çıkış yaptı", login_failed: "Hatalı giriş denemesi", password_changed: "Parolasını değiştirdi",
  provider_created: "Sağlayıcı ekledi", provider_updated: "Sağlayıcıyı güncelledi", provider_deleted: "Sağlayıcıyı sildi",
  provider_enabled: "Sağlayıcıyı açtı", provider_disabled: "Sağlayıcıyı kapattı",
  model_created: "Model ekledi", model_updated: "Modeli güncelledi", model_deleted: "Modeli sildi",
  model_enabled: "Modeli açtı", model_disabled: "Modeli kapattı", model_tested: "Model denedi",
  route_created: "Takma ad oluşturdu", route_updated: "Takma adı güncelledi", route_deleted: "Takma adı sildi",
  route_enabled: "Takma adı açtı", route_disabled: "Takma adı kapattı",
  project_created: "Proje oluşturdu", project_updated: "Projeyi güncelledi", project_deleted: "Projeyi sildi",
  project_enabled: "Projeyi açtı", project_disabled: "Projeyi kapattı",
  api_key_created: "API anahtarı üretti", api_key_enabled: "Anahtarı açtı", api_key_disabled: "Anahtarı kapattı", api_key_deleted: "Anahtarı sildi",
  user_created: "Kullanıcı ekledi", user_updated: "Kullanıcıyı güncelledi", user_deleted: "Kullanıcıyı sildi", user_password_reset: "Parola sıfırladı",
  sessions_revoked: "Diğer oturumları kapattı", settings_updated: "Ayarları değiştirdi",
  gateway_enabled: "Geçidi açtı", gateway_disabled: "Geçidi kapattı",
};

function metaSummary(m: Record<string, unknown>): string {
  const v = m.name ?? m.alias ?? m.email ?? m.prefix;
  return typeof v === "string" ? v : "";
}

export default async function SettingsPage() {
  const user = await requireUser();
  const canEdit = atLeast(user.role, "admin");
  const sql = db();
  const [[s], sessions, auditRows] = await Promise.all([
    sql`select gateway_enabled, log_bodies, body_retention_days, log_retention_days, timezone, global_daily_budget_usd, job_ai_concurrency, job_translate_concurrency, job_retention_days, job_max_attempts from settings limit 1`,
    sql`select id, ip, user_agent, created_at, last_seen_at from sessions where user_id = ${user.id} and expires_at > now() order by last_seen_at desc`,
    canEdit
      ? sql`select id, created_at, user_email, action, target_type, meta, ip from audit_log order by created_at desc limit 40`
      : sql`select id, created_at, user_email, action, target_type, meta, ip from audit_log where user_id = ${user.id} order by created_at desc limit 20`,
  ]);

  return (
    <>
      <PageHeader title="Ayarlar" description="Genel çalışma ayarları, profilin ve yapılan değişikliklerin kaydı." />

      <div className="space-y-4">
        <GatewaySwitch on={!!s?.gateway_enabled} canEdit={canEdit} />

        <Card>
          <CardHeader title="Kayıt ve bütçe" description="Veritabanının yıllar içinde şişmemesi için eski kayıtlar otomatik temizlenir." />
          <div className="p-5"><SettingsForm s={s as unknown as SettingsData} canEdit={canEdit} /></div>
        </Card>

        <div id="profil" className="grid scroll-mt-6 gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader title="Profil" description={`${user.name} · ${user.email} · ${ROLE_LABEL[user.role]}`} />
            <div className="p-5"><PasswordForm /></div>
          </Card>
          <Card>
            <CardHeader title="Açık oturumlar" description="Tanımadığın bir oturum varsa hepsini kapat ve parolanı değiştir."
              action={sessions.length > 1 ? (
                <ConfirmButton action={logoutOtherSessions} fields={{}} title="Diğer oturumlar kapatılsın mı?" description="Bu cihaz dışındaki tüm oturumlar sonlandırılır." confirmLabel="Kapat" size="sm" variant="secondary">
                  <LogOut />Diğerlerini kapat
                </ConfirmButton>
              ) : undefined} />
            <ul className="mt-3 divide-y divide-border">
              {sessions.map((x) => (
                <li key={x.id as string} className="px-5 py-3 text-[13px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium">{summarizeUA(x.user_agent as string | null)}</span>
                    {x.id === user.session_id ? <span className="text-xs text-good">bu cihaz</span> : <span className="text-xs text-text-3">{ago(x.last_seen_at as Date)}</span>}
                  </div>
                  <p className="text-xs text-text-3">{(x.ip as string) ?? "IP yok"} · açılış {dateTime(x.created_at as Date)}</p>
                </li>
              ))}
            </ul>
          </Card>
        </div>

        <Card>
          <CardHeader title="Denetim kaydı" description={canEdit ? "Paneldeki son değişiklikler" : "Senin son işlemlerin"} />
          <ul className="mt-3 divide-y divide-border">
            {auditRows.map((a) => (
              <li key={String(a.id)} className="flex flex-col gap-0.5 px-5 py-2.5 text-[13px] sm:flex-row sm:items-center sm:gap-3">
                <span className="tabular w-40 shrink-0 text-xs text-text-3">{dateTime(a.created_at as Date)}</span>
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-medium">{(a.user_email as string) ?? "—"}</span>{" "}
                  <span className={a.action === "login_failed" ? "text-bad" : "text-text-2"}>{ACTION_LABEL[a.action as string] ?? (a.action as string)}</span>
                  {metaSummary(a.meta as Record<string, unknown>) && <> <Mono>{metaSummary(a.meta as Record<string, unknown>)}</Mono></>}
                </span>
                <span className="text-xs text-text-3">{(a.ip as string) ?? ""}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}

function summarizeUA(ua: string | null): string {
  if (!ua) return "Bilinmeyen cihaz";
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Mac OS X/.test(ua) ? "macOS" : /Windows/.test(ua) ? "Windows" : /Linux/.test(ua) ? "Linux" : "";
  const br = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "Tarayıcı";
  return [br, os].filter(Boolean).join(" · ");
}
