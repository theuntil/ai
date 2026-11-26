import { NextResponse, type NextRequest } from "next/server";

/**
 * Hızlı ön kontrol: oturum çerezi yoksa giriş sayfasına gönder.
 * Asıl doğrulama (oturum geçerli mi, kullanıcı aktif mi) sunucuda,
 * her sayfada veritabanından yapılır.
 */
const PUBLIC = ["/giris", "/api/health"];

export function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  if (PUBLIC.some((p) => pathname === p || pathname.startsWith(p + "/"))) return NextResponse.next();
  if (!req.cookies.get("aip_session")?.value) {
    if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Yetkisiz" }, { status: 401 });
    const url = req.nextUrl.clone();
    url.pathname = "/giris";
    url.search = "";
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/|favicon.ico|robots.txt|.*\\.(?:png|svg|ico|webp|jpg|woff2?)$).*)"],
};
