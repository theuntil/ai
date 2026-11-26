import { loadEnv } from "./env.ts";
import { startGateway } from "./app.ts";
import { log } from "./log.ts";

async function main(): Promise<void> {
  let env;
  try { env = loadEnv(); }
  catch (err) {
    log.error("Ortam değişkenleri geçersiz", { err });
    process.exit(1);
  }

  process.on("unhandledRejection", (reason) => log.error("Yakalanmamış promise reddi (geçit devam ediyor)", { reason: reason as Error }));
  process.on("uncaughtException", (err) => {
    const msg = err?.message ?? String(err);
    if (/heap out of memory|Cannot allocate memory/i.test(msg)) {
      log.error("Kurtarılamaz hata — yeniden başlatılacak", { err });
      process.exit(1);
    }
    log.error("Yakalanmamış istisna (geçit devam ediyor)", { err });
  });

  const gw = await startGateway(env);

  let signals = 0;
  const onSignal = (sig: string) => {
    signals++;
    if (signals > 1) { log.warn("İkinci sinyal — zorla çıkılıyor"); process.exit(1); }
    const force = setTimeout(() => { log.error("Kapanış zaman aşımı"); process.exit(1); }, 50_000);
    force.unref();
    gw.stop(sig).then(() => process.exit(0), () => process.exit(1));
  };
  process.on("SIGTERM", () => onSignal("SIGTERM"));
  process.on("SIGINT", () => onSignal("SIGINT"));
}

main().catch((err) => {
  log.error("Başlatma başarısız", { err });
  process.exit(1);
});
