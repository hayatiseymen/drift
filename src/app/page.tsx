import Link from "next/link";

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-6 px-4 py-12">
      <header className="space-y-2">
        <h1 className="text-3xl font-semibold tracking-tight">Drift</h1>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          İki cihaz arasında dosyaları orijinal haliyle, sunucuya uğramadan
          doğrudan aktarın.
        </p>
      </header>

      <section className="rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
        <h2 className="text-base font-medium">Geliştirme Aşaması</h2>
        <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
          Görev 1 kapsamında yerel WebRTC veri kanalı aktarımı ve SHA-256
          doğrulama test sayfası hazır.
        </p>
        <div className="mt-4">
          <Link
            href="/dev/loopback"
            className="inline-flex items-center justify-center rounded-lg bg-neutral-900 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-neutral-700 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-300"
          >
            Yerel Aktarım Testini Aç (/dev/loopback)
          </Link>
        </div>
      </section>
    </main>
  );
}
