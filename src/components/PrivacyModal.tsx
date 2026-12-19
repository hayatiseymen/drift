"use client";

import { useEffect } from "react";

const POINTS = [
  {
    title: "Veriler sunucudan geçmez",
    text: "Dosyalar iki cihaz arasında doğrudan WebRTC ile akar. Eşleşme sunucusu yalnızca bağlantı kurulumu için kısa mesajlar iletir; dosya içeriğini görmez ve saklamaz.",
  },
  {
    title: "Uçtan uca şifreli",
    text: "Veri kanalı WebRTC'nin zorunlu DTLS şifrelemesiyle korunur; trafik ağ üzerinde okunamaz.",
  },
  {
    title: "SHA-256 ile doğrulama",
    text: "Gönderen dosyanın SHA-256 özetini hesaplar, alıcı aldığı veriyle karşılaştırır. Tek bir bayt bile farklıysa dosya bozuk sayılır.",
  },
  {
    title: "Eşlerin IP adresleri görünür",
    text: "Doğrudan (P2P) bağlantı gereği eşleşen iki cihaz birbirinin IP adresini görebilir. Tanımadığınız kişilerle oda kodu paylaşmayın.",
  },
];

export function PrivacyModal({ onClose }: { onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="privacy-title"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] w-full max-w-md overflow-y-auto rounded-2xl border border-neutral-200 bg-white p-6 shadow-xl dark:border-neutral-800 dark:bg-neutral-950"
      >
        <div className="flex items-start justify-between gap-4">
          <h2 id="privacy-title" className="text-lg font-semibold tracking-tight">
            Gizlilik &amp; Nasıl Çalışır?
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Kapat"
            className="rounded-md px-2 py-0.5 text-neutral-500 hover:bg-neutral-100 dark:hover:bg-neutral-800"
          >
            ✕
          </button>
        </div>
        <ol className="mt-4 space-y-4">
          {POINTS.map((p, i) => (
            <li key={p.title} className="flex gap-3">
              <span className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-neutral-300 text-[11px] text-neutral-500 dark:border-neutral-700">
                {i + 1}
              </span>
              <div>
                <p className="text-sm font-medium">{p.title}</p>
                <p className="mt-0.5 text-xs leading-relaxed text-neutral-600 dark:text-neutral-400">
                  {p.text}
                </p>
              </div>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}
