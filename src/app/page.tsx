"use client";

import { useState, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { DriftLogo } from "@/components/DriftLogo";
import { PrivacyModal } from "@/components/PrivacyModal";
import {
  isValidRoomCode,
  normalizeRoomCode,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
} from "@/lib/room-code";

const ALLOWED_CHARS = new Set(ROOM_CODE_ALPHABET.split(""));

export default function HomePage() {
  const router = useRouter();
  const [codeInput, setCodeInput] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [privacyOpen, setPrivacyOpen] = useState(false);

  const handleCodeChange = (raw: string) => {
    const normalized = raw.toUpperCase();
    let filtered = "";
    let rejectedChar = false;

    for (const ch of normalized) {
      if (ch === " " || ch === "-") continue;
      if (ALLOWED_CHARS.has(ch)) {
        filtered += ch;
      } else {
        rejectedChar = true;
      }
    }

    setCodeInput(filtered.slice(0, ROOM_CODE_LENGTH));
    if (rejectedChar) {
      setCodeError("0, O, 1, I, L karakterleri oda kodlarında kullanılmaz.");
    } else {
      setCodeError(null);
    }
  };

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const code = normalizeRoomCode(codeInput);
    if (!isValidRoomCode(code)) {
      setCodeError("Lütfen 6 karakterli geçerli bir oda kodu girin.");
      return;
    }
    setCodeError(null);
    router.push(`/r/${code}`);
  };

  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col justify-center gap-6 px-4 py-12">
      <header className="space-y-2">
        <div className="flex items-center gap-3">
          <DriftLogo size={32} className="shrink-0" />
          <h1 className="text-3xl font-semibold tracking-tight">Drift</h1>
        </div>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          İki cihaz arasında dosyaları orijinal haliyle (kayıpsız), sunucuya
          uğramadan doğrudan aktarın.
        </p>
      </header>

      <div className="grid gap-4 sm:grid-cols-2">
        <section className="flex flex-col justify-between rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
          <div className="space-y-1.5">
            <h2 className="text-lg font-medium">Dosya Gönder</h2>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              6 karakterli oda kodu ve QR oluşturun, dosyaları seçip doğrudan
              gönderin.
            </p>
          </div>
          <Link
            href="/send"
            className="mt-5 inline-flex items-center justify-center rounded-lg bg-neutral-900 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-neutral-700 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-300"
          >
            Gönderici Başlat
          </Link>
        </section>

        <section className="flex flex-col justify-between rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
          <div className="space-y-1.5">
            <h2 className="text-lg font-medium">Dosya Al</h2>
            <p className="text-sm text-neutral-600 dark:text-neutral-400">
              Göndericinin ekranındaki 6 karakterli kodu yazın veya QR kodu
              kamerayla okutun.
            </p>
          </div>

          <form onSubmit={handleSubmit} className="mt-4 space-y-2.5">
            <input
              type="text"
              inputMode="text"
              autoCapitalize="characters"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              maxLength={ROOM_CODE_LENGTH}
              value={codeInput}
              onChange={(e) => handleCodeChange(e.target.value)}
              placeholder="Örn: A7K9M2"
              aria-label="6 karakterli oda kodu"
              className="w-full rounded-lg border border-neutral-300 bg-transparent px-3 py-2 text-center font-mono text-lg tracking-[0.25em] uppercase outline-none focus:border-neutral-900 dark:border-neutral-700 dark:focus:border-neutral-200"
            />
            {codeError && (
              <p className="text-xs text-red-600 dark:text-red-400">
                {codeError}
              </p>
            )}
            <button
              type="submit"
              disabled={codeInput.length !== ROOM_CODE_LENGTH}
              className="w-full rounded-lg border border-neutral-900 px-4 py-2.5 text-sm font-medium transition hover:bg-neutral-900 hover:text-white disabled:cursor-not-allowed disabled:opacity-40 dark:border-neutral-200 dark:hover:bg-neutral-100 dark:hover:text-neutral-900"
            >
              Odaya Katıl
            </button>
          </form>
        </section>
      </div>

      <p className="text-center text-[11px] tracking-wide text-neutral-400 dark:text-neutral-600">
        Sunucuda saklanmaz · Uçtan uca şifreli · Kayıpsız · Boyut sınırı yok ·
        Hesap gerektirmez
      </p>

      <footer className="flex items-center justify-between gap-3 pt-2 text-xs text-neutral-500 dark:text-neutral-500">
        <button
          type="button"
          onClick={() => setPrivacyOpen(true)}
          className="underline decoration-neutral-400 underline-offset-2 hover:text-neutral-800 dark:hover:text-neutral-300"
        >
          Gizlilik &amp; Nasıl Çalışır?
        </button>
        {process.env.NODE_ENV === "development" && (
          <Link
            href="/dev/loopback"
            className="underline decoration-neutral-400 underline-offset-2 hover:text-neutral-800 dark:hover:text-neutral-300"
          >
            Yerel test
          </Link>
        )}
      </footer>

      {privacyOpen && <PrivacyModal onClose={() => setPrivacyOpen(false)} />}
    </main>
  );
}
