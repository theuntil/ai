import { requireUser } from "@/lib/server/auth";
import { db } from "@/lib/server/db";
import { env } from "@/lib/server/env";
import { Shell } from "@/components/shell";

export const dynamic = "force-dynamic";

export default async function PanelLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const [s] = await db()`select gateway_enabled from settings limit 1`;
  return (
    <Shell user={{ name: user.name, email: user.email, role: user.role }} appName={env.appName} gatewayOn={!!s?.gateway_enabled}>
      {children}
    </Shell>
  );
}
