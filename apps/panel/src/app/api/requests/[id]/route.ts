import { NextResponse } from "next/server";
import { currentUser } from "@/lib/server/auth";
import { db } from "@/lib/server/db";

export const dynamic = "force-dynamic";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const u = await currentUser();
  if (!u) return NextResponse.json({ error: "Yetkisiz" }, { status: 401 });
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return NextResponse.json({ error: "Geçersiz kimlik" }, { status: 400 });
  const [r] = await db()`
    select r.*, p.name as project_name, k.name as key_name, k.prefix as key_prefix, b.request as body_request, b.response as body_response
    from requests r
    left join projects p on p.id = r.project_id
    left join api_keys k on k.id = r.api_key_id
    left join request_bodies b on b.request_id = r.id
    where r.id = ${id}`;
  if (!r) return NextResponse.json({ error: "Kayıt bulunamadı (saklama süresi dolmuş olabilir)" }, { status: 404 });
  return NextResponse.json(r, { headers: { "cache-control": "no-store" } });
}
