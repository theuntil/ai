"use client";
import { useCallback, useEffect, useState, useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Ban, Languages, RotateCcw, Send, Sparkles } from "lucide-react";
import { toast } from "sonner";
import { LANG_LABEL } from "@aip/core/pipeline";
import { cancelJob, resendWebhook, retryJob } from "@/lib/server/actions/pipelines";
import { Dialog, SheetContent } from "@/components/ui/dialog";
import { Badge, Mono } from "@/components/ui/bits";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/controls";
import { JOB_STATUS, TASK_STATUS, cn, dateTime, ms } from "@/lib/format";

interface Task {
  id: string; step_key: string; lang: string; kind: string; status: string; attempts: number; max_attempts: number;
  error: string | null; error_code: string | null; engine: string | null; ms: number | null; run_after: string; step_name: string | null;
}
interface Detail {
  id: string; external_id: string | null; status: string; priority: number; input: Record<string, unknown>;
  result: Record<string, unknown> | null; error: string | null; created_at: string; finished_at: string | null;
  callback_url: string | null; pipeline_callback: string | null; callback_status: string | null; callback_attempts: number; callback_error: string | null;
  pipeline_name: string | null; project_name: string | null; key_name: string | null; tasks: Task[];
}

const CB_LABEL: Record<string, string> = { pending: "gönderilecek", sent: "gönderildi", failed: "gönderilemedi" };

export function JobDetail({ canEdit }: { canEdit: boolean }) {
  const sp = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const id = sp.get("id");
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const load = useCallback(async (jobId: string, signal?: { alive: boolean }) => {
    try {
      const r = await fetch(`/api/jobs/${jobId}`, { cache: "no-store" });
      const j = await r.json();
      if (signal && !signal.alive) return;
      if (!r.ok) setErr(j.error ?? "Yüklenemedi"); else { setD(j); setErr(null); }
    } catch { if (!signal || signal.alive) setErr("Yüklenemedi"); }
  }, []);

  useEffect(() => {
    if (!id) return;
    const sig = { alive: true };
    setD(null); setErr(null);
    void load(id, sig);
    return () => { sig.alive = false; };
  }, [id, load]);

  // Açık iş bitene kadar 3 sn'de bir tazele
  const open = d && (d.status === "queued" || d.status === "running");
  useEffect(() => {
    if (!open || !id) return;
    const sig = { alive: true };
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(id, sig); }, 3000);
    return () => { sig.alive = false; clearInterval(t); };
  }, [open, id, load]);

  const close = () => {
    const q = new URLSearchParams(sp.toString());
    q.delete("id");
    window.history.replaceState(null, "", `${path}${q.size ? `?${q}` : ""}`);
  };

  const act = (fn: typeof retryJob) => start(async () => {
    const fd = new FormData(); fd.set("id", id!);
    const r = await fn(null, fd);
    if (r?.ok) { toast.success(r.message); await load(id!); router.refresh(); } else toast.error(r?.error ?? "Başarısız");
  });

  const st = d ? JOB_STATUS[d.status] : null;
  const steps = d ? groupTasks(d.tasks) : [];
  const hasFailed = d?.tasks.some((t) => t.status === "failed" || t.status === "canceled");
  const cbUrl = d?.callback_url || d?.pipeline_callback;

  return (
    <Dialog open={!!id} onOpenChange={(o) => !o && close()}>
      <SheetContent title="İş ayrıntısı" description={d?.external_id ? `Dış kimlik: ${d.external_id}` : id ?? undefined}>
        {err && <p className="p-5 text-[13px] text-bad">{err}</p>}
        {!d && !err && <div className="space-y-3 p-5">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton h-16" />)}</div>}
        {d && st && (
          <div className="anim-enter space-y-6 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={st.tone} dot>{st.label}</Badge>
                <Badge>öncelik {d.priority}</Badge>
              </div>
              {canEdit && (
                <div className="flex gap-2">
                  {hasFailed && <Button size="sm" loading={pending} onClick={() => act(retryJob)}><RotateCcw />Tekrar dene</Button>}
                  {(d.status === "queued" || d.status === "running") && <Button size="sm" variant="danger-soft" loading={pending} onClick={() => act(cancelJob)}><Ban />İptal et</Button>}
                </div>
              )}
            </div>

            {d.error && <div className="rounded-xl bg-bad-soft p-3 text-[13px] leading-relaxed text-bad">{d.error}</div>}

            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-[13px]">
              <Item k="Proje" v={d.project_name ?? "—"} />
              <Item k="Hat" v={d.pipeline_name ?? "—"} />
              <Item k="Anahtar" v={d.key_name ?? "—"} />
              <Item k="Oluşturma" v={dateTime(d.created_at)} />
              <Item k="Bitiş" v={d.finished_at ? dateTime(d.finished_at) : "—"} />
              <Item k="Toplam süre" v={d.finished_at ? ms(new Date(d.finished_at).getTime() - new Date(d.created_at).getTime()) : "—"} />
              {cbUrl && <Item k="Webhook" v={<>
                {CB_LABEL[d.callback_status ?? ""] ?? "—"}{d.callback_attempts > 0 ? ` · ${d.callback_attempts} deneme` : ""}
                {d.callback_error ? <span className="block text-xs text-bad">{d.callback_error}</span> : null}
                {canEdit && d.finished_at && d.callback_status !== "pending" && (
                  <button type="button" disabled={pending} onClick={() => act(resendWebhook)}
                    className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-accent-text hover:underline disabled:opacity-50">
                    <Send className="size-3" />Yeniden gönder
                  </button>
                )}
              </>} />}
            </dl>

            <div>
              <h4 className="mb-2 text-[13px] font-semibold">Adımlar</h4>
              <ol className="space-y-2">
                {steps.map((s) => (
                  <li key={s.key} className="rounded-xl border border-border">
                    <div className="flex items-center gap-2 px-3 py-2.5">
                      {s.kind === "translate" ? <Languages className="size-4 text-text-3" /> : <Sparkles className="size-4 text-text-3" />}
                      <span className="text-[13px] font-medium">{s.name}</span>
                      <Mono className="text-[11px]">{s.key}</Mono>
                    </div>
                    <ul className="divide-y divide-border border-t border-border">
                      {s.tasks.map((t) => {
                        const ts = TASK_STATUS[t.status] ?? { label: t.status, tone: "neutral" as const };
                        return (
                          <li key={t.id} className="px-3 py-2 text-xs">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span className="flex items-center gap-2">
                                {t.lang && <span className="w-20 truncate"><span className="font-mono">{t.lang}</span> <span className="text-text-3">{LANG_LABEL[t.lang] ?? ""}</span></span>}
                                <Badge tone={ts.tone}>{ts.label}</Badge>
                                {t.engine && <span className={cn("text-text-3", t.engine.endsWith("(yedek)") && "text-warn")}>{t.engine}</span>}
                              </span>
                              <span className="tabular text-text-3">
                                {t.ms != null ? ms(t.ms) : ""}{t.attempts > 0 ? ` · ${t.attempts}/${t.max_attempts} deneme` : ""}
                                {t.status === "queued" && t.attempts > 0 && new Date(t.run_after) > new Date() ? ` · sonraki ${dateTime(t.run_after)}` : ""}
                              </span>
                            </div>
                            {t.error && <p className={cn("mt-1 leading-relaxed", t.status === "failed" ? "text-bad" : "text-text-3")}>{t.error_code ? <b className="font-medium">{t.error_code}: </b> : null}{t.error}</p>}
                          </li>
                        );
                      })}
                    </ul>
                  </li>
                ))}
              </ol>
            </div>

            {d.result && Object.keys(d.result).length > 0 && <ResultView result={d.result} order={steps.map((x) => x.key)} />}
            <Json title="Girdi" value={d.input} />
          </div>
        )}
      </SheetContent>
    </Dialog>
  );
}

function groupTasks(tasks: Task[]) {
  const out: Array<{ key: string; name: string; kind: string; tasks: Task[] }> = [];
  for (const t of tasks) {
    let g = out.find((x) => x.key === t.step_key);
    if (!g) { g = { key: t.step_key, name: t.step_name ?? t.step_key, kind: t.kind, tasks: [] }; out.push(g); }
    g.tasks.push(t);
  }
  return out;
}

/** Sonucu okunur gösterir: AI alanları kart, çeviriler dil sekmeleri */
function ResultView({ result, order }: { result: Record<string, unknown>; order: string[] }) {
  const rank = (k: string) => { const i = order.indexOf(k); return i < 0 ? 999 : i; };
  const entries = Object.entries(result).sort(([a], [b]) => rank(a) - rank(b));
  const translations = entries.filter(([, v]) => isLangMap(v));
  const ai = entries.filter(([, v]) => !isLangMap(v));
  const [lang, setLang] = useState<string | null>(null);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <h4 className="text-[13px] font-semibold">Sonuç</h4>
        <CopyButton value={JSON.stringify(result, null, 2)} label="JSON kopyala" />
      </div>
      {ai.map(([k, v]) => (
        <div key={k} className="rounded-xl border border-border p-3">
          <p className="mb-2 font-mono text-[11px] text-text-3">{k}</p>
          <dl className="space-y-2 text-[13px]">
            {Object.entries((v ?? {}) as Record<string, unknown>).map(([f, val]) => (
              <div key={f} className="grid grid-cols-[120px_1fr] gap-3">
                <dt className="text-xs text-text-3">{f}</dt>
                <dd className="min-w-0 whitespace-pre-wrap break-words leading-relaxed">
                  {typeof val === "boolean" ? <Badge tone={val ? "good" : "bad"}>{val ? "evet" : "hayır"}</Badge>
                    : typeof val === "number" ? <b className="tabular">{val}</b>
                    : Array.isArray(val) ? val.join(", ") : String(val ?? "—")}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      ))}
      {translations.map(([k, v]) => {
        const map = v as Record<string, Record<string, unknown>>;
        const langs = Object.keys(map);
        const cur = lang && langs.includes(lang) ? lang : langs[0]!;
        const doc = map[cur] ?? {};
        return (
          <div key={k} className="rounded-xl border border-border">
            <div className="flex flex-wrap gap-1 border-b border-border p-2">
              {langs.map((l) => (
                <button key={l} type="button" onClick={() => setLang(l)}
                  className={cn("rounded-lg px-2.5 py-1 text-xs transition-colors", l === cur ? "bg-accent-soft text-accent-text" : "text-text-2 hover:bg-surface-2")}>
                  <span className="font-mono">{l}</span> {LANG_LABEL[l] ?? ""}
                </button>
              ))}
            </div>
            <div className="space-y-3 p-3 text-[13px]" dir={["ar", "fa", "he", "ur"].includes(cur) ? "rtl" : undefined}>
              {Object.entries(doc).filter(([f]) => !f.startsWith("_")).map(([f, val]) => (
                <div key={f}>
                  <p className="mb-0.5 font-mono text-[11px] text-text-3" dir="ltr">{f}</p>
                  <p className="whitespace-pre-wrap break-words leading-relaxed">{String(val ?? "")}</p>
                </div>
              ))}
              {Array.isArray(doc._uyarilar) && doc._uyarilar.length > 0 && (
                <p className="text-xs text-warn" dir="ltr">Uyarı: {(doc._uyarilar as string[]).join(" · ")}</p>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function isLangMap(v: unknown): boolean {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const keys = Object.keys(v);
  return keys.length > 0 && keys.every((k) => /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(k)) && Object.values(v).every((x) => x && typeof x === "object");
}

function Item({ k, v }: { k: string; v: React.ReactNode }) {
  return <div className="min-w-0"><dt className="text-xs text-text-3">{k}</dt><dd className="mt-0.5 break-words">{v}</dd></div>;
}

function Json({ title, value }: { title: string; value: unknown }) {
  if (value == null) return null;
  const text = JSON.stringify(value, null, 2);
  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <h4 className="text-[13px] font-semibold">{title}</h4>
        <CopyButton value={text} />
      </div>
      <pre className="max-h-72 overflow-auto rounded-xl bg-surface-3 p-3 font-mono text-[11.5px] leading-relaxed">{text}</pre>
    </div>
  );
}
