"use client";
import { useActionState } from "react";
import { PendingProvider, useKeepValuesSubmit } from "@/components/ui/action-form";
import { AlertCircle } from "lucide-react";
import { loginAction } from "@/lib/server/actions/auth";
import { Field, Input } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/button";

export function LoginForm() {
  const [state, action, pending] = useActionState(loginAction, null);
  const onSubmit = useKeepValuesSubmit(action);
  return (
    <PendingProvider value={pending}>
    <form onSubmit={onSubmit} className="space-y-4">
      <Field label="E-posta" htmlFor="email">
        <Input id="email" name="email" type="email" autoComplete="username" required autoFocus placeholder="ornek@alanadi.com" />
      </Field>
      <Field label="Parola" htmlFor="password">
        <Input id="password" name="password" type="password" autoComplete="current-password" required />
      </Field>
      {state && !state.ok && (
        <div key={state.at} className="anim-enter flex items-start gap-2 rounded-xl bg-bad-soft px-3 py-2.5 text-[13px] text-bad">
          <AlertCircle className="mt-0.5 size-4 shrink-0" />
          {state.error}
        </div>
      )}
      <SubmitButton className="w-full">Giriş yap</SubmitButton>
    </form>
    </PendingProvider>
  );
}
