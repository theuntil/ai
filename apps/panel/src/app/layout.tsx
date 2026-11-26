import type { Metadata, Viewport } from "next";
import { GeistSans } from "geist/font/sans";
import { GeistMono } from "geist/font/mono";
import { Toaster } from "sonner";
import "./globals.css";

export const metadata: Metadata = {
  title: { default: process.env.APP_NAME || "AI Panel", template: `%s · ${process.env.APP_NAME || "AI Panel"}` },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f6f6f4" },
    { media: "(prefers-color-scheme: dark)", color: "#111112" },
  ],
};

/** Sayfa çizilmeden önce temayı uygula: açılışta beyaz parlama olmasın */
const themeScript = `(function(){try{var t=localStorage.getItem('aip-theme')||'system';var d=t==='dark'||(t==='system'&&matchMedia('(prefers-color-scheme: dark)').matches);document.documentElement.dataset.theme=d?'dark':'light';}catch(e){document.documentElement.dataset.theme='light'}requestAnimationFrame(function(){requestAnimationFrame(function(){document.documentElement.classList.add('theme-ready')})})})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="tr" className={`${GeistSans.variable} ${GeistMono.variable}`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="min-h-dvh">
        {children}
        <Toaster
          position="bottom-right"
          toastOptions={{
            classNames: {
              toast: "!rounded-xl !border !border-border !bg-surface !text-text !shadow-[var(--shadow-lg)] !text-[13px]",
              description: "!text-text-2",
            },
          }}
        />
      </body>
    </html>
  );
}
