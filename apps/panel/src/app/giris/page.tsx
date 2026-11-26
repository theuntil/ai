import { redirect } from "next/navigation";
import { currentUser } from "@/lib/server/auth";
import { env } from "@/lib/server/env";
import { LoginForm } from "./login-form";
import { Logo } from "@/components/logo";

export const dynamic = "force-dynamic";
export const metadata = { title: "Giriş" };

export default async function LoginPage() {
  const u = await currentUser();
  if (u) redirect(u.must_change_password ? "/sifre" : "/");
  return (
    <main className="relative flex min-h-dvh items-center justify-center overflow-hidden px-4">
      <div aria-hidden className="pointer-events-none absolute inset-0 [background:radial-gradient(60rem_30rem_at_50%_-10%,var(--accent-soft),transparent_70%)]" />
      <div className="anim-enter relative w-full max-w-sm">
        <div className="mb-8 flex flex-col items-center text-center">
          <Logo />
          <h1 className="mt-5 text-xl font-semibold tracking-tight">{env.appName}</h1>
          <p className="mt-1 text-sm text-text-2">Devam etmek için giriş yap</p>
        </div>
        <div className="rounded-2xl border border-border bg-surface p-6 shadow-[var(--shadow)]">
          <LoginForm />
        </div>
      </div>
    </main>
  );
}
