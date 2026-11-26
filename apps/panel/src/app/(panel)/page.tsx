import Link from "next/link";
import { AlertTriangle, ArrowUpRight, CheckCircle2, Circle, Coins, Gauge, Hash, Timer } from "lucide-react";
import { requireUser } from "@/lib/server/auth";
import { overview, PERIODS, type Period } from "@/lib/server/stats";
import { engineStatuses } from "@/lib/server/engines";
import { db } from "@/lib/server/db";
import { Badge, Card, CardHeader, Empty, PageHeader } from "@/components/ui/bits";
import { ActivityChart } from "@/components/charts/activity-chart";
import { ago, cn, compact, ms, num, pct, usd } from "@/lib/format";

export const metadata = { title: "Genel bakış" };

export default async function Dashboard({ searchParams }: { searchParams: Promise<{ donem?: string }> }) {
  await requireUser();
  const sp = await searchParams;
  const period: Period = (["24s", "7g", "30g"] as const).includes(sp.donem as Period) ? (sp.donem as Period) : "7g";
  const [d, engines, [alerts]] = await Promise.all([
    overview(period),
    engineStatuses().catch(() => []),
    db()`select (select count(*) from jobs where callback_status = 'failed')::int as webhook_failed,
                (select count(*) from job_tasks where status = 'queued' and run_after <= now() - interval '10 minutes')::int as stuck,
                (select gateway_enabled from settings limit 1) as gateway_enabled`,
  ]);
  const badEngines = engines.filter((e) => e.status !== "ready" && e.status !== "off");
  const t = d.totals;
  const attempted = t.success + t.errors;
  const successRate = attempted > 0 ? t.success / attempted : null;
  const s = d.setup;
  const setupDone = !!(s.providers && s.models && s.routes && s.projects && s.keys && s.pipelines);
  const j = d.jobs;

  return (
    <>
      <PageHeader
        title="Genel bakış"
        description="Tüm projelerin yapay zekâ trafiği tek ekranda."
        action={
          <div className="inline-flex rounded-xl border border-border bg-surface p-0.5 shadow-[var(--shadow-sm)]">
            {PERIODS.map((p) => (
              <Link key={p.v} href={`/?donem=${p.v}`} scroll={false}
                className={cn("rounded-[10px] px-3 py-1.5 text-[13px] font-medium transition-all duration-200",
                  period === p.v ? "bg-accent-soft text-accent-text" : "text-text-3 hover:text-text")}>
                {p.label}
              </Link>
            ))}
          </div>
        }
      />

      {(badEngines.length > 0 || (alerts?.webhook_failed as number) > 0 || (alerts?.stuck as number) > 0 || alerts?.gateway_enabled === false) && (
        <div className="anim-enter mb-4 space-y-2">
          {alerts?.gateway_enabled === false && (
            <Alert tone="bad" href="/ayarlar" text="AI geçidi panelden kapalı: yeni istekler reddediliyor, işler bekliyor." link="Ayarlar" />
          )}
          {badEngines.map((e) => (
            <Alert key={e.id} tone={e.status === "down" || e.status === "error" ? "bad" : "warn"} href="/kuyruk"
              text={`Çeviri motoru (${e.name}): ${e.status === "downloading" ? "model indiriliyor" : e.status === "loading" ? "model yükleniyor" : e.status === "starting" ? "başlıyor" : e.status === "down" ? "ulaşılamıyor" : "hata verdi"}${e.detail ? ` — ${e.detail}` : ""}. Çeviriler bekler ya da seçtiysen yedek AI ile yapılır.`}
              link="Kuyruk" />
          ))}
          {(alerts?.stuck as number) > 0 && (
            <Alert tone="warn" href="/kuyruk" text={`${num(alerts!.stuck as number)} görev 10 dakikadan uzun süredir sırada bekliyor. Eşzamanlılık 0 olabilir, proje/hat kapalı olabilir ya da işçi yetişemiyor.`} link="Kuyruk" />
          )}
          {(alerts?.webhook_failed as number) > 0 && (
            <Alert tone="warn" href="/isler?durum=webhook" text={`${num(alerts!.webhook_failed as number)} iş sonucu projeye gönderilemedi (webhook adresi yanıt vermedi).`} link="Yeniden gönder" />
          )}
        </div>
      )}

      {!setupDone && <SetupGuide s={s} />}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat className="anim-enter anim-enter-1" icon={<Hash />} label="İstek" value={compact(t.requests)}
          sub={t.rejected > 0 ? `${num(t.rejected)} reddedildi` : "toplam"} />
        <Stat className="anim-enter anim-enter-2" icon={<Gauge />} label="Başarı oranı" value={pct(successRate)}
          sub={t.errors > 0 ? `${num(t.errors)} hata` : "hata yok"} tone={successRate != null && successRate < 0.95 ? "warn" : undefined} />
        <Stat className="anim-enter anim-enter-3" icon={<Coins />} label="Maliyet" value={usd(t.cost)}
          sub={`${compact(t.tokens_in + t.tokens_out)} token`} />
        <Stat className="anim-enter anim-enter-4" icon={<Timer />} label="Ortalama süre" value={t.requests ? ms(t.latency_avg) : "—"}
          sub="başarılı istekler" />
      </div>

      <Card className="anim-enter anim-enter-2 mt-4 pb-4">
        <CardHeader title="Etkinlik" description={period === "24s" ? "Saatlik" : "Günlük"} className="mb-3" />
        <ActivityChart buckets={d.buckets} />
      </Card>

      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <Distribution title="Projelere göre" items={d.byProject} total={t.requests} hrefBase="/projeler/" />
        <Distribution title="Modellere göre" items={d.byModel} total={t.requests} />
      </div>

      {j.total > 0 && (
        <Card className="anim-enter anim-enter-3 mt-4 overflow-hidden">
          <CardHeader title="Haber işleri" description="İşlem hatlarına bırakılan haberler"
            action={<Link href="/isler" className="text-[13px] font-medium text-accent-text hover:underline">Tüm işler</Link>} />
          <dl className="grid grid-cols-2 gap-px border-t border-border bg-border sm:grid-cols-4 lg:grid-cols-7">
            {([
              ["İş", num(j.total), j.open ? `${num(j.open)} işleniyor` : "toplam"],
              ["Tamamlanan", num(j.done), j.bad ? `${num(j.bad)} sorunlu` : "sorun yok"],
              ["Önem ≥ 8", num(j.high), j.total ? pct(j.high / j.total) : "—"],
              ["Özet çıkan", num(j.summarized), "yalnızca önemli haberler"],
              ["Çocuğa uygun değil", num(j.not_kid_safe), j.total ? pct(j.not_kid_safe / j.total) : "—"],
              ["Çeviri", num(j.tr?.done ?? 0), j.tr?.avg_ms ? `ort. ${ms(j.tr.avg_ms)} / dil` : "—"],
              ["Yedeğe geçiş", j.tr?.done ? pct((j.tr.fallback ?? 0) / j.tr.done) : "—", "motor yerine AI"],
            ] as const).map(([k, v, sub]) => (
              <div key={k} className="bg-surface px-4 py-3.5">
                <dt className="text-xs text-text-3">{k}</dt>
                <dd className="tabular mt-0.5 text-lg font-semibold tracking-tight">{v}</dd>
                <dd className="text-[11px] text-text-3">{sub}</dd>
              </div>
            ))}
          </dl>
        </Card>
      )}

      <Card className="anim-enter anim-enter-3 mt-4">
        <CardHeader title="Son hatalar" description="Modele ulaşıp başarısız olan istekler"
          action={<Link href="/kayitlar?durum=error" className="inline-flex items-center gap-1 text-[13px] font-medium text-accent-text hover:underline">Tümü <ArrowUpRight className="size-3.5" /></Link>} />
        {d.recentErrors.length === 0 ? (
          <Empty icon={<CheckCircle2 />} title="Hata yok" description="Son zamanlarda başarısız olan bir istek olmadı." />
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {d.recentErrors.map((e) => (
              <li key={e.id as string}>
                <Link href={`/kayitlar?id=${e.id}`} className="flex items-start gap-3 px-5 py-3 transition-colors hover:bg-surface-2">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-bad" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-[13px]">
                      <span className="font-medium">{(e.project_name as string) ?? "Panel"}</span>
                      <span className="text-text-3">·</span>
                      <span className="text-text-2">{(e.route_alias as string) ?? "—"}</span>
                      <Badge tone="bad">{e.error_code as string}</Badge>
                    </div>
                    <p className="mt-0.5 truncate text-xs text-text-3">{e.error_message as string}</p>
                  </div>
                  <span className="shrink-0 text-xs text-text-3">{ago(e.created_at as Date)}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}

function Stat({ icon, label, value, sub, tone, className }: { icon: React.ReactNode; label: string; value: string; sub?: string; tone?: "warn"; className?: string }) {
  return (
    <Card className={cn("p-4 sm:p-5", className)}>
      <div className="flex items-center gap-2 text-[13px] text-text-2 [&_svg]:size-4 [&_svg]:text-text-3">{icon}{label}</div>
      <p className={cn("tabular mt-2 text-2xl font-semibold tracking-tight sm:text-[28px]", tone === "warn" && "text-warn")}>{value}</p>
      {sub && <p className="mt-0.5 text-xs text-text-3">{sub}</p>}
    </Card>
  );
}

function Distribution({ title, items, total, hrefBase }: {
  title: string; items: Array<{ id: string; name: string; requests: number; errors: number; cost: number }>; total: number; hrefBase?: string;
}) {
  const max = Math.max(1, ...items.map((i) => i.requests));
  return (
    <Card className="anim-enter anim-enter-3 pb-2">
      <CardHeader title={title} description="İstek sayısı ve maliyet" />
      {items.length === 0 ? (
        <p className="px-5 py-10 text-center text-[13px] text-text-3">Bu dönemde veri yok</p>
      ) : (
        <ul className="mt-4 space-y-1 px-2">
          {items.map((it, i) => {
            const inner = (
              <>
                <div className="flex items-baseline justify-between gap-3 text-[13px]">
                  <span className="truncate font-medium">{it.name}</span>
                  <span className="tabular shrink-0 text-text-2">
                    {num(it.requests)} <span className="text-text-3">· {usd(it.cost)}</span>
                  </span>
                </div>
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-3">
                  <div className="bar-grow h-full rounded-full bg-[var(--series-1)]" style={{ width: `${(it.requests / max) * 100}%`, animationDelay: `${i * 50}ms` }} />
                </div>
                <div className="mt-1 flex justify-between text-[11px] text-text-3">
                  <span>{total > 0 ? pct(it.requests / total, 0) : "—"} pay</span>
                  {it.errors > 0 && <span className="text-bad">{num(it.errors)} hata</span>}
                </div>
              </>
            );
            const valid = hrefBase && it.id && it.id !== "00000000-0000-0000-0000-000000000000";
            return (
              <li key={it.id + it.name}>
                {valid ? (
                  <Link href={`${hrefBase}${it.id}`} className="block rounded-xl px-3 py-2 transition-colors hover:bg-surface-2">{inner}</Link>
                ) : <div className="px-3 py-2">{inner}</div>}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function SetupGuide({ s }: { s: Record<string, number | boolean> }) {
  const steps = [
    { done: !!s.providers, title: "Sağlayıcı ekle", desc: "OpenAI (AI) ve yerel çeviri motoru.", href: "/modeller?sekme=saglayicilar" },
    { done: !!s.models, title: "Model tanımla", desc: "Sağlayıcıdaki model adını ve fiyatını gir.", href: "/modeller?sekme=modeller" },
    { done: !!s.routes, title: "Takma ad oluştur", desc: "Projelerin çağıracağı isim ve yedek zinciri.", href: "/modeller" },
    { done: !!s.projects, title: "Proje oluştur", desc: "Ör. Kuzeybatı Haber. Bütçe ve sınırlar burada.", href: "/projeler" },
    { done: !!s.keys, title: "API anahtarı üret", desc: "Projenin .env dosyasına yapıştırılacak anahtar.", href: "/projeler" },
    { done: !!s.pipelines, title: "İşlem hattı kur", desc: "“Haber işleme” şablonu: değerlendirme, özet, çeviri.", href: "/hatlar" },
  ];
  const next = steps.findIndex((x) => !x.done);
  return (
    <Card className="anim-enter mb-4 overflow-hidden">
      <div className="border-b border-border bg-accent-soft/50 px-5 py-4">
        <p className="text-sm font-semibold">Kuruluma hoş geldin</p>
        <p className="mt-0.5 text-[13px] text-text-2">Altı adımda ilk projen bağlanmaya hazır olur.</p>
      </div>
      <ol className="grid gap-px bg-border sm:grid-cols-3 lg:grid-cols-6">
        {steps.map((st, i) => (
          <li key={st.title} className="bg-surface">
            <Link href={st.href} className={cn("flex h-full flex-col gap-1.5 p-4 transition-colors hover:bg-surface-2", i === next && "bg-surface-2")}>
              <span className="flex items-center gap-2 text-[13px] font-medium">
                {st.done ? <CheckCircle2 className="size-4 text-good" /> : <Circle className={cn("size-4", i === next ? "text-accent" : "text-text-3")} />}
                {st.title}
              </span>
              <span className="text-xs leading-relaxed text-text-3">{st.desc}</span>
            </Link>
          </li>
        ))}
      </ol>
    </Card>
  );
}

function Alert({ tone, text, href, link }: { tone: "warn" | "bad"; text: string; href: string; link: string }) {
  return (
    <div className={cn("flex items-start gap-3 rounded-xl border px-4 py-3 text-[13px]",
      tone === "bad" ? "border-bad/30 bg-bad-soft text-bad" : "border-warn/30 bg-warn-soft text-warn")}>
      <AlertTriangle className="mt-0.5 size-4 shrink-0" />
      <span className="flex-1 leading-relaxed">{text}</span>
      <Link href={href} className="shrink-0 font-medium underline-offset-2 hover:underline">{link} →</Link>
    </div>
  );
}
