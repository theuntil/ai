"use client";
import { useRouter } from "next/navigation";
import { changePasswordAction } from "@/lib/server/actions/auth";
import { ActionForm } from "@/components/ui/action-form";
import { Field, Input } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/button";

export function PasswordForm({ redirectTo }: { redirectTo?: string }) {
  const router = useRouter();
  return (
    <ActionForm
      action={changePasswordAction}
      onSuccess={() => {
        if (redirectTo) router.replace(redirectTo);
        else (document.getElementById("pw-form") as HTMLFormElement | null)?.reset();
      }}
      id="pw-form"
      className="space-y-4"
    >
      {({ errors }) => (
        <>
          <Field label="Mevcut parola" error={errors.current}>
            <Input name="current" type="password" autoComplete="current-password" aria-invalid={!!errors.current} />
          </Field>
          <Field label="Yeni parola" hint="En az 10 karakter" error={errors.next}>
            <Input name="next" type="password" autoComplete="new-password" aria-invalid={!!errors.next} />
          </Field>
          <Field label="Yeni parola (tekrar)" error={errors.confirm}>
            <Input name="confirm" type="password" autoComplete="new-password" aria-invalid={!!errors.confirm} />
          </Field>
          <SubmitButton className="w-full">Parolayı değiştir</SubmitButton>
        </>
      )}
    </ActionForm>
  );
}
