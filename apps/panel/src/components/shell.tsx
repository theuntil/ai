"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { DropdownMenu as DM } from "radix-ui";
import {
  Activity, Boxes, ChevronsUpDown, FolderKanban, LayoutDashboard, LogOut, Menu, Monitor, Moon,
  ScrollText, Settings, Sun, Users, ListChecks, Workflow,
} from "lucide-react";
import { Dialog, SheetContent } from "@/components/ui/dialog";
import { Logo } from "@/components/logo";
import { cn, ROLE_LABEL } from "@/lib/format";
import { logoutAction } from "@/lib/server/actions/auth";

interface NavItem { href: string; label: string; icon: ReactNode; minRole?: "admin" }
const NAV: NavItem[] = [
  { href: "/", label: "Genel bakış", icon: <LayoutDashboard /> },
  { href: "/projeler", label: "Projeler", icon: <FolderKanban /> },
  { href: "/modeller", label: "Modeller", icon: <Boxes /> },
  { href: "/hatlar", label: "İşlem hatları", icon: <Workflow /> },
  { href: "/isler", label: "İşler", icon: <ListChecks /> },
  { href: "/kuyruk", label: "Kuyruk", icon: <Activity /> },
  { href: "/kayitlar", label: "Kayıtlar", icon: <ScrollText /> },
  { href: "/kullanicilar", label: "Kullanıcılar", icon: <Users />, minRole: "admin" },
  { href: "/ayarlar", label: "Ayarlar", icon: <Settings /> },
];

interface ShellUser { name: string; email: string; role: string }

function isActive(path: string, href: string) {
  return href === "/" ? path === "/" : path === href || path.startsWith(href + "/");
}

function NavLinks({ user, onNavigate }: { user: ShellUser; onNavigate?: () => void }) {
  const path = usePathname();
  return (
    <nav className="space-y-0.5">
      {NAV.filter((n) => !n.minRole || user.role !== "viewer").map((n) => {
        const active = isActive(path, n.href);
        return (
          <Link
            key={n.href}
            href={n.href}
            onClick={onNavigate}
            className={cn(
              "group relative flex h-9 items-center gap-3 rounded-xl px-3 text-[13.5px] transition-colors duration-150 [&_svg]:size-[17px]",
              active ? "bg-surface text-text shadow-[var(--shadow-sm)] ring-1 ring-border" : "text-text-2 hover:bg-surface-3/70 hover:text-text",
            )}
          >
            <span className={cn("transition-colors", active ? "text-accent" : "text-text-3 group-hover:text-text-2")}>{n.icon}</span>
            <span className="font-medium">{n.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}

type Theme = "light" | "dark" | "system";
function applyTheme(t: Theme) {
  try { localStorage.setItem("aip-theme", t); } catch { /* gizli sekme */ }
  const dark = t === "dark" || (t === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

function UserMenu({ user }: { user: ShellUser }) {
  const [theme, setTheme] = useState<Theme>("system");
  useEffect(() => {
    try { setTheme((localStorage.getItem("aip-theme") as Theme) || "system"); } catch { /* yok say */ }
  }, []);
  const initials = user.name.split(/\s+/).map((s) => s[0]).join("").slice(0, 2).toUpperCase() || "?";
  const item = "flex h-9 w-full cursor-pointer select-none items-center gap-2.5 rounded-lg px-2.5 text-[13px] text-text-2 outline-none transition-colors data-[highlighted]:bg-surface-3 data-[highlighted]:text-text [&_svg]:size-4";

  return (
    <DM.Root>
      <DM.Trigger className="flex w-full items-center gap-3 rounded-xl p-2 text-left transition-colors hover:bg-surface-3/70 data-[state=open]:bg-surface-3/70">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-accent-soft text-xs font-semibold text-accent-text">{initials}</span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13px] font-medium">{user.name}</span>
          <span className="block truncate text-xs text-text-3">{ROLE_LABEL[user.role] ?? user.role}</span>
        </span>
        <ChevronsUpDown className="size-4 text-text-3" />
      </DM.Trigger>
      <DM.Portal>
        <DM.Content side="top" align="start" sideOffset={6} className="menu z-50 w-60 rounded-xl border border-border bg-surface p-1.5 shadow-[var(--shadow-lg)]">
          <div className="px-2.5 py-2">
            <p className="truncate text-[13px] font-medium">{user.name}</p>
            <p className="truncate text-xs text-text-3">{user.email}</p>
          </div>
          <DM.Separator className="my-1 h-px bg-border" />
          <DM.Label className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-text-3">Tema</DM.Label>
          <DM.RadioGroup value={theme} onValueChange={(v) => { setTheme(v as Theme); applyTheme(v as Theme); }}>
            {([["light", "Açık", <Sun key="s" />], ["dark", "Koyu", <Moon key="m" />], ["system", "Sistem", <Monitor key="c" />]] as const).map(([v, l, ic]) => (
              <DM.RadioItem key={v} value={v} className={cn(item, "justify-between")} onSelect={(e) => e.preventDefault()}>
                <span className="flex items-center gap-2.5">{ic}{l}</span>
                <DM.ItemIndicator><span className="size-1.5 rounded-full bg-accent block" /></DM.ItemIndicator>
              </DM.RadioItem>
            ))}
          </DM.RadioGroup>
          <DM.Separator className="my-1 h-px bg-border" />
          <DM.Item asChild className={item}>
            <Link href="/ayarlar#profil"><Settings />Profil ve parola</Link>
          </DM.Item>
          <DM.Item className={cn(item, "data-[highlighted]:text-bad")} onSelect={() => { void logoutAction(); }}>
            <LogOut />Çıkış yap
          </DM.Item>
        </DM.Content>
      </DM.Portal>
    </DM.Root>
  );
}

function Brand({ appName, gatewayOn }: { appName: string; gatewayOn: boolean }) {
  return (
    <Link href="/" className="flex items-center gap-3 px-2">
      <Logo size={32} />
      <span className="min-w-0">
        <span className="block truncate text-sm font-semibold tracking-tight">{appName}</span>
        <span className="flex items-center gap-1.5 text-[11px] text-text-3">
          <span className={cn("size-1.5 rounded-full", gatewayOn ? "live-dot bg-good" : "bg-bad")} />
          {gatewayOn ? "Geçit çalışıyor" : "Geçit kapalı"}
        </span>
      </span>
    </Link>
  );
}

export function Shell({ user, appName, gatewayOn, children }: { user: ShellUser; appName: string; gatewayOn: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const path = usePathname();

  return (
    <div className="min-h-dvh lg:pl-64">
      {/* Masaüstü yan menü */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 flex-col border-r border-border bg-bg px-3 py-5 lg:flex">
        <Brand appName={appName} gatewayOn={gatewayOn} />
        <div className="mt-7 flex-1 overflow-y-auto"><NavLinks user={user} /></div>
        <div className="border-t border-border pt-3"><UserMenu user={user} /></div>
      </aside>

      {/* Mobil üst çubuk */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-border bg-bg/85 px-4 backdrop-blur-md lg:hidden">
        <Brand appName={appName} gatewayOn={gatewayOn} />
        <Dialog open={open} onOpenChange={setOpen}>
          <button onClick={() => setOpen(true)} className="rounded-xl p-2 text-text-2 transition-colors hover:bg-surface-3" aria-label="Menü">
            <Menu className="size-5" />
          </button>
          <SheetContent title="Menü" side="left" className="w-[82vw] max-w-72">
            <div className="flex h-full flex-col p-3">
              <div className="flex-1"><NavLinks user={user} onNavigate={() => setOpen(false)} /></div>
              <div className="border-t border-border pt-3"><UserMenu user={user} /></div>
            </div>
          </SheetContent>
        </Dialog>
      </header>

      <main key={path} className="anim-enter mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-8 lg:px-10 lg:py-10">
        {children}
      </main>
    </div>
  );
}
