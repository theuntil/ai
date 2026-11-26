import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** Konteyner sağlık kontrolü: süreç ayakta mı */
export function GET() {
  return NextResponse.json({ ok: true });
}
