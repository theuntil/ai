import { redirect } from "next/navigation";
import { currentUser } from "@/lib/server/auth";
import { Logo } from "@/components/logo";
import { PasswordForm } from "@/components/password-form";

export const dynamic = "force-dynamic";
export const metadata = { title: "Parolanı belirle" };

export default async function ForcePasswordPage() {
  const u = await currentUser();
  if (!u) redirect("/giris");
  if (!u.must_change_password) redirect("/");
  return (
    <main className="flex min-h-dvh items-center justify-center px-4">
      <div className="anim-enter w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <Logo />
          <h1 className="mt-5 text-xl font-semibold tracking-tight">Kendi parolanı belirle</h1>
          <p className="mt-1 text-sm leading-relaxed text-text-2">
            Güvenlik için ilk girişte kurulumdaki geçici parolayı değiştirmen gerekiyor.
          </p>
        </div>
        <div className="rounded-2xl border border-border bg-surface p-6 shadow-[var(--shadow)]">
          <PasswordForm redirectTo="/" />
        </div>
      </div>
    </main>
  );
}
