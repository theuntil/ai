import { requireUser } from "@/lib/server/auth";
import { PageHeader } from "@/components/ui/bits";
import { LiveQueue } from "./live";

export const metadata = { title: "Kuyruk" };

export default async function QueuePage() {
  await requireUser();
  return (
    <>
      <PageHeader title="Kuyruk" description="Şu anda işlenen ve sırada bekleyen istekler. Kendi sunucundaki model meşgulken istekler burada sıraya girer; süre dolarsa yedek modele geçilir." />
      <LiveQueue />
    </>
  );
}
