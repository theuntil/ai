"use client";
import { createContext, startTransition, useCallback, useContext, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { toast } from "sonner";
import type { ActionState } from "@/lib/action-state";

type Action = (prev: ActionState, fd: FormData) => Promise<ActionState>;

/** Form gönderiliyor mu? (Gönder düğmesi yükleniyor göstersin) */
const PendingCtx = createContext(false);
export function useFormPending(): boolean { return useContext(PendingCtx); }
export const PendingProvider = PendingCtx.Provider;

/**
 * React 19 form eylemleri tamamlanınca formu SIFIRLAR. Doğrulama hatası
 * alan kullanıcı yazdıklarını kaybederdi. Bu yüzden gönderimi kendimiz
 * yapıyoruz: form verisi alınır, eylem çağrılır, alanlar olduğu gibi kalır.
 */
export function useKeepValuesSubmit(formAction: (fd: FormData) => void) {
  return (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    startTransition(() => formAction(fd));
  };
}

/**
 * Sunucu işlemini çağırır ve sonucu doğrudan işler.
 *
 * Neden useActionState değil: işlem sayfayı yeniden doğruladığında (revalidatePath)
 * Next.js yönlendiricisi yanıtı bazen kendi geçişiyle birleştirip eylem durumunu
 * düşürebiliyor; kullanıcı "Kaydet"e bastığı halde bildirim görmüyordu.
 * Burada sonuç await ile alınır ve bildirim / onSuccess aynı kapanışta çalışır,
 * bileşen yeniden çizilse bile kaybolmaz.
 */
function useServerAction(action: Action, opts: { silent?: boolean; onSuccess?: (s: Extract<ActionState, { ok: true }>) => void } = {}) {
  const [state, setState] = useState<ActionState>(null);
  const [pending, startPending] = useTransition();
  const prev = useRef<ActionState>(null);
  const optsRef = useRef(opts);
  optsRef.current = opts;
  const run = useCallback((fd: FormData) => {
    startPending(async () => {
      let r: ActionState;
      try {
        r = await action(prev.current, fd);
      } catch {
        r = { ok: false, error: "Sunucuya ulaşılamadı. Bağlantını kontrol edip tekrar dene.", at: Date.now() };
      }
      prev.current = r;
      if (r?.ok) {
        if (!optsRef.current.silent) toast.success(r.message);
        optsRef.current.onSuccess?.(r);
      } else if (r) {
        toast.error(r.error);
      }
      startTransition(() => setState(r));
    });
  }, [action]);
  return { state, run, pending };
}

/**
 * Sunucu işlemi çalıştıran form.
 * Sonuç bildirim (toast) olarak gösterilir; başarılıysa onSuccess
 * çağrılır (ör. pencereyi kapat). Alan hataları children'a iletilir.
 * Alanlar gönderimden sonra sıfırlanmaz (doğrulama hatasında yazılanlar kaybolmasın).
 */
export function ActionForm({
  action, children, onSuccess, className, silent, id,
}: {
  action: Action;
  children: ReactNode | ((s: { errors: Record<string, string>; state: ActionState; pending: boolean }) => ReactNode);
  onSuccess?: (state: Extract<ActionState, { ok: true }>) => void;
  className?: string;
  silent?: boolean;
  id?: string;
}) {
  const { state, run, pending } = useServerAction(action, { silent, onSuccess });
  const errors = state && !state.ok ? state.fieldErrors ?? {} : {};
  const onSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (pending) return; // çift tıklamada iki kez gönderme
    run(new FormData(e.currentTarget));
  };
  return (
    <PendingCtx.Provider value={pending}>
      <form id={id} onSubmit={onSubmit} className={className} noValidate>
        {typeof children === "function" ? children({ errors, state, pending }) : children}
      </form>
    </PendingCtx.Provider>
  );
}

/** Tek tıkla çalışan işlem (aç/kapa, sil…) */
export function useQuickAction(action: Action) {
  const { state, run, pending } = useServerAction(action);
  return { state, formAction: run, pending };
}
