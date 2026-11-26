"use client";
import { useState, useTransition } from "react";
import { KeyRound, Pencil, Trash2, UserPlus } from "lucide-react";
import { toast } from "sonner";
import { createUser, deleteUser, resetUserPassword, updateUser } from "@/lib/server/actions/users";
import { ActionForm } from "@/components/ui/action-form";
import { Button, SubmitButton } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger } from "@/components/ui/dialog";
import { Field, Input, Select } from "@/components/ui/field";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/bits";
import { ConfirmButton, CopyButton } from "@/components/ui/controls";
import { ago, ROLE_LABEL } from "@/lib/format";

export interface UserRow { id: string; name: string; email: string; role: string; is_active: boolean; must_change_password: boolean; last_login_at: string | null; created_at: string }

const ROLE_HELP: Record<string, string> = {
  owner: "Her şeyi yönetir, diğer sahipler dahil",
  admin: "Projeleri, modelleri, anahtarları ve izleyicileri yönetir",
  viewer: "Yalnızca görür; hiçbir şeyi değiştiremez",
};

function roleOptions(actorRole: string): string[] {
  return actorRole === "owner" ? ["owner", "admin", "viewer"] : ["viewer"];
}

function PasswordReveal({ email, password }: { email: string; password: string }) {
  return (
    <div className="anim-enter space-y-4">
      <div className="rounded-xl border border-border bg-surface-2 p-4 text-[13px]">
        <p className="text-text-3">E-posta</p>
        <p className="font-medium">{email}</p>
        <p className="mt-3 text-text-3">Geçici parola</p>
        <p className="font-mono text-[15px] tracking-wide">{password}</p>
      </div>
      <CopyButton value={`E-posta: ${email}\nGeçici parola: ${password}`} label="Bilgileri kopyala" className="w-full" />
      <p className="text-xs leading-relaxed text-text-3">Bu parola yalnızca şimdi gösterilir. Kullanıcı ilk girişte kendi parolasını belirlemek zorunda kalacak.</p>
    </div>
  );
}

export function NewUserDialog({ actorRole }: { actorRole: string }) {
  const [open, setOpen] = useState(false);
  const [created, setCreated] = useState<{ email: string; password: string } | null>(null);
  const opts = roleOptions(actorRole);
  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) setTimeout(() => setCreated(null), 200); }}>
      <DialogTrigger asChild><Button variant="primary"><UserPlus />Kullanıcı ekle</Button></DialogTrigger>
      {created ? (
        <DialogContent title="Kullanıcı eklendi" description="Giriş bilgilerini güvenli bir yoldan ilet.">
          <PasswordReveal {...created} />
          <DialogFooter><DialogClose asChild><Button variant="primary">Tamam</Button></DialogClose></DialogFooter>
        </DialogContent>
      ) : (
        <DialogContent title="Kullanıcı ekle" description="Geçici bir parola üretilir; kullanıcı ilk girişte değiştirir.">
          <ActionForm action={createUser} silent onSuccess={(s) => setCreated(s.data as { email: string; password: string })} className="space-y-4">
            {({ errors }) => (
              <>
                <Field label="Ad soyad" error={errors.name}><Input name="name" autoFocus aria-invalid={!!errors.name} /></Field>
                <Field label="E-posta" error={errors.email}><Input name="email" type="email" aria-invalid={!!errors.email} /></Field>
                <Field label="Rol" error={errors.role}>
                  <Select name="role" defaultValue={opts.includes("admin") ? "admin" : "viewer"}>
                    {opts.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]} — {ROLE_HELP[r]}</option>)}
                  </Select>
                </Field>
                <DialogFooter>
                  <DialogClose asChild><Button type="button">Vazgeç</Button></DialogClose>
                  <SubmitButton>Ekle</SubmitButton>
                </DialogFooter>
              </>
            )}
          </ActionForm>
        </DialogContent>
      )}
    </Dialog>
  );
}

export function UserActions({ u, actorRole, actorId }: { u: UserRow; actorRole: string; actorId: string }) {
  const self = u.id === actorId;
  const manageable = !self && (actorRole === "owner" || u.role === "viewer");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(u.is_active);
  const [reset, setReset] = useState<{ email: string; password: string } | null>(null);
  const [pending, start] = useTransition();
  const opts = roleOptions(actorRole);

  return (
    <div className="flex items-center gap-1">
      <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (o) setActive(u.is_active); }}>
        <DialogTrigger asChild><Button size="icon" variant="ghost" disabled={!manageable && !self} aria-label="Düzenle"><Pencil /></Button></DialogTrigger>
        <DialogContent title="Kullanıcıyı düzenle" description={u.email}>
          <ActionForm action={updateUser} onSuccess={() => setOpen(false)} className="space-y-4">
            {({ errors }) => (
              <>
                <input type="hidden" name="id" value={u.id} />
                <input type="hidden" name="is_active" value={active ? "1" : "0"} />
                <Field label="Ad soyad" error={errors.name}><Input name="name" defaultValue={u.name} /></Field>
                <Field label="Rol" hint={self ? "Kendi rolünü değiştiremezsin" : undefined}>
                  {self ? <><input type="hidden" name="role" value={u.role} /><Input value={ROLE_LABEL[u.role]} disabled /></> : (
                    <Select name="role" defaultValue={u.role}>
                      {Array.from(new Set([...opts, u.role])).map((r) => <option key={r} value={r}>{ROLE_LABEL[r]} — {ROLE_HELP[r]}</option>)}
                    </Select>
                  )}
                </Field>
                {!self && (
                  <label className="flex items-center justify-between gap-4 rounded-xl border border-border p-4">
                    <span>
                      <span className="block text-[13px] font-medium">Hesap aktif</span>
                      <span className="block text-xs text-text-3">Pasif hesap giriş yapamaz, açık oturumları kapanır</span>
                    </span>
                    <Switch checked={active} onCheckedChange={setActive} />
                  </label>
                )}
                <DialogFooter>
                  <DialogClose asChild><Button type="button">Vazgeç</Button></DialogClose>
                  <SubmitButton>Kaydet</SubmitButton>
                </DialogFooter>
              </>
            )}
          </ActionForm>
        </DialogContent>
      </Dialog>

      <Button size="icon" variant="ghost" disabled={!manageable} loading={pending} aria-label="Parolayı sıfırla" title="Parolayı sıfırla"
        onClick={() => start(async () => {
          const fd = new FormData(); fd.set("id", u.id);
          const r = await resetUserPassword(null, fd);
          if (r?.ok) setReset(r.data as { email: string; password: string });
          else toast.error(r?.error ?? "İşlem başarısız");
        })}>
        {!pending && <KeyRound />}
      </Button>
      <Dialog open={!!reset} onOpenChange={(o) => !o && setReset(null)}>
        <DialogContent title="Yeni geçici parola" description="Kullanıcının tüm açık oturumları kapatıldı.">
          {reset && <PasswordReveal {...reset} />}
          <DialogFooter><DialogClose asChild><Button variant="primary">Tamam</Button></DialogClose></DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmButton action={deleteUser} fields={{ id: u.id }} disabled={!manageable} size="icon" variant="ghost"
        title={`${u.name} silinsin mi?`} description="Kullanıcı hemen sistemden çıkarılır. Denetim kaydındaki geçmişi korunur.">
        <Trash2 />
      </ConfirmButton>
    </div>
  );
}

export function RoleBadge({ role }: { role: string }) {
  return <Badge tone={role === "owner" ? "accent" : role === "admin" ? "good" : "neutral"}>{ROLE_LABEL[role] ?? role}</Badge>;
}

export function LastLogin({ at }: { at: string | null }) {
  return <span className="text-xs text-text-3">{at ? `Son giriş ${ago(at)}` : "Hiç giriş yapmadı"}</span>;
}
