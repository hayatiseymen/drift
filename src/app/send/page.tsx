"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import QRCode from "qrcode";
import { DriftLogo } from "@/components/DriftLogo";
import { FileIcon } from "@/components/FileIcon";
import {
  formatBytes,
  formatEta,
  formatRoomCodeDisplay,
  formatSpeed,
} from "@/lib/format";
import { generateId } from "@/lib/id";
import {
  establishPeerConnection,
  PEER_DISCONNECTED_ERROR_MESSAGE,
  watchPeerDisconnect,
  type EstablishedPeer,
} from "@/lib/peer";
import { generateRoomCode } from "@/lib/room-code";
import { SignalingClient } from "@/lib/signaling-client";
import {
  sendFileOverChannel,
  TransferStallError,
  type TransferProgress,
  type TransferStatus,
} from "@/lib/transfer";

interface WakeLockSentinelLike {
  release(): Promise<void>;
}

interface NavigatorWithWakeLock {
  wakeLock?: {
    request(type: "screen"): Promise<WakeLockSentinelLike>;
  };
}

type ConnectionPhase =
  | "connecting-signaling"
  | "waiting-peer"
  | "negotiating"
  | "connected"
  | "disconnected"
  | "error";

interface QueueItem {
  id: string;
  file: File;
  state: "queued" | "sending" | TransferStatus | "error";
  progress: TransferProgress | null;
  errorMessage: string | null;
  bytesPerSecond: number;
}

export default function SendPage() {
  const [sessionNonce, setSessionNonce] = useState(0);
  const [roomCode, setRoomCode] = useState<string>("");
  const [shareUrl, setShareUrl] = useState<string>("");
  const [phase, setPhase] = useState<ConnectionPhase>("connecting-signaling");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<"link" | "code" | null>(null);

  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [isSending, setIsSending] = useState(false);
  const [dragOver, setDragOver] = useState(false);

  const qrCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const peerRef = useRef<EstablishedPeer | null>(null);
  const activeAbortRef = useRef<AbortController | null>(null);
  const queueRef = useRef<QueueItem[]>([]);
  const sendingRef = useRef(false);

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  // Oda kurulumu ve WebRTC eşleşmesi
  useEffect(() => {
    const abortController = new AbortController();
    let signaling: SignalingClient | null = null;
    let established: EstablishedPeer | null = null;
    let stopWatchDisconnect: (() => void) | null = null;
    let disposed = false;
    let disconnected = false;

    const code = generateRoomCode();
    const url = `${window.location.origin}/r/${code}`;
    setRoomCode(code);
    setShareUrl(url);
    setPhase("connecting-signaling");
    setErrorMessage(null);
    setQueue([]);
    peerRef.current = null;

    const handleDisconnect = () => {
      if (disposed || disconnected) return;
      disconnected = true;
      stopWatchDisconnect?.();
      stopWatchDisconnect = null;
      activeAbortRef.current?.abort();
      established?.close();
      peerRef.current = null;
      setPhase("disconnected");
      setErrorMessage(PEER_DISCONNECTED_ERROR_MESSAGE);
    };

    // React Strict Mode çift mount'unda ilk mount'un hemen WebSocket açıp kapatmasını önle
    const startTimer = setTimeout(() => {
      if (disposed) return;
      void (async () => {
        try {
          signaling = await SignalingClient.connect(undefined, {
            signal: abortController.signal,
          });
          if (disposed) {
            signaling.close();
            return;
          }
          await signaling.join(code, true);
          if (disposed) {
            signaling.close();
            return;
          }
          setPhase("waiting-peer");

          established = await establishPeerConnection({
            signaling,
            code,
            role: "host",
            signal: abortController.signal,
            onPhaseChange: (p) => {
              if (!disposed) {
                setPhase(p);
              }
            },
          });

          if (disposed) {
            established.close();
            return;
          }

          peerRef.current = established;
          established.channel.addEventListener("close", handleDisconnect);
          stopWatchDisconnect = watchPeerDisconnect(
            established.pc,
            handleDisconnect,
          );
          setPhase("connected");
        } catch (err) {
          if (disposed) return;
          if (err instanceof DOMException && err.name === "AbortError") {
            return;
          }
          setPhase("error");
          setErrorMessage(
            err instanceof Error ? err.message : "Eşleşme sırasında hata oluştu.",
          );
        }
      })();
    }, 0);

    return () => {
      disposed = true;
      clearTimeout(startTimer);
      abortController.abort();
      activeAbortRef.current?.abort();
      stopWatchDisconnect?.();
      if (established) {
        established.channel.removeEventListener("close", handleDisconnect);
        established.close();
      }
      signaling?.close();
      peerRef.current = null;
    };
  }, [sessionNonce]);

  const isTransferActive = phase === "connected" && isSending;

  // Aktif aktarım sırasında ekranı uyanık tut (Screen Wake Lock API)
  useEffect(() => {
    if (!isTransferActive) return;
    const nav = navigator as unknown as NavigatorWithWakeLock;
    if (!nav.wakeLock) return;

    let released = false;
    let sentinel: WakeLockSentinelLike | null = null;

    const requestLock = async () => {
      if (released || !nav.wakeLock) return;
      try {
        const lock = await nav.wakeLock.request("screen");
        if (released) {
          void lock.release().catch(() => undefined);
          return;
        }
        sentinel = lock;
      } catch {
        // Desteklenmeyen veya izin verilmeyen ortamlarda sessizce atla
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible" && sentinel === null) {
        void requestLock();
      } else if (document.visibilityState === "hidden") {
        sentinel = null;
      }
    };

    void requestLock();
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      released = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      const current = sentinel;
      sentinel = null;
      if (current) {
        void current.release().catch(() => undefined);
      }
    };
  }, [isTransferActive]);

  // Aktif aktarım sürerken yanlışlıkla sekmeyi kapatmayı/yenilemeyi önle
  useEffect(() => {
    if (!isTransferActive) return;
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [isTransferActive]);

  // QR kod çizimi
  useEffect(() => {
    if (!shareUrl || !qrCanvasRef.current) return;
    void QRCode.toCanvas(qrCanvasRef.current, shareUrl, {
      width: 220,
      margin: 2,
      color: {
        dark: "#171717",
        light: "#ffffff",
      },
    }).catch(() => undefined);
  }, [shareUrl, phase]);

  const processQueue = useCallback(async () => {
    if (sendingRef.current) return;
    const peer = peerRef.current;
    if (!peer || peer.channel.readyState !== "open") return;

    sendingRef.current = true;
    setIsSending(true);

    try {
      while (true) {
        const nextItem = queueRef.current.find((item) => item.state === "queued");
        if (!nextItem) break;
        if (!peerRef.current || peerRef.current.channel.readyState !== "open") {
          break;
        }

        const itemAbort = new AbortController();
        activeAbortRef.current = itemAbort;

        setQueue((prev) =>
          prev.map((it) =>
            it.id === nextItem.id
              ? { ...it, state: "sending", errorMessage: null }
              : it,
          ),
        );

        try {
          const result = await sendFileOverChannel(
            peerRef.current.channel,
            nextItem.file,
            {
              id: nextItem.id,
              name: nextItem.file.name,
              type: nextItem.file.type,
              lastModified: nextItem.file.lastModified,
              signal: itemAbort.signal,
              onProgress: (progress) => {
                setQueue((prev) =>
                  prev.map((it) =>
                    it.id === nextItem.id ? { ...it, progress } : it,
                  ),
                );
              },
            },
          );

          setQueue((prev) =>
            prev.map((it) =>
              it.id === nextItem.id
                ? {
                    ...it,
                    state: result.status,
                    bytesPerSecond: result.bytesPerSecond,
                  }
                : it,
            ),
          );
        } catch (err) {
          const msg =
            err instanceof Error ? err.message : "Aktarım başarısız oldu.";
          setQueue((prev) =>
            prev.map((it) =>
              it.id === nextItem.id
                ? { ...it, state: "error", errorMessage: msg }
                : it,
            ),
          );
          if (err instanceof TransferStallError) {
            peerRef.current?.close();
            peerRef.current = null;
            setPhase("disconnected");
            setErrorMessage(err.message);
            break;
          }
          if (peerRef.current?.channel.readyState !== "open") {
            break;
          }
        } finally {
          activeAbortRef.current = null;
        }
      }
    } finally {
      sendingRef.current = false;
      setIsSending(false);
    }
  }, []);

  const handleFilesSelected = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const added: QueueItem[] = Array.from(files).map((file) => ({
      id: generateId(),
      file,
      state: "queued",
      progress: null,
      errorMessage: null,
      bytesPerSecond: 0,
    }));
    const updated = [...queueRef.current, ...added];
    queueRef.current = updated;
    setQueue(updated);
    void processQueue();
  };

  const handleCopy = async (text: string, field: "link" | "code") => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      setTimeout(() => setCopiedField(null), 2000);
    } catch {
      // Pano izni reddedilmiş olabilir
    }
  };

  const handleRestart = () => {
    activeAbortRef.current?.abort();
    setSessionNonce((n) => n + 1);
  };

  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col gap-6 px-4 py-8">
      <header className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link
            href="/"
            aria-label="Drift ana sayfasına dön"
            className="shrink-0 rounded-lg transition hover:opacity-80"
          >
            <DriftLogo size={30} />
          </Link>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Dosya Gönder</h1>
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              Doğrudan cihazdan cihaza kayıpsız aktarım
            </p>
          </div>
        </div>
        <Link
          href="/"
          className="shrink-0 rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
        >
          Ana Sayfa
        </Link>
      </header>

      {phase !== "connected" && (
        <section className="rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
          {phase === "error" || phase === "disconnected" ? (
            <div className="space-y-4">
              <p className="text-sm font-medium text-red-600 dark:text-red-400">
                {errorMessage ?? "Bağlantı kurulamadı."}
              </p>
              <button
                type="button"
                onClick={handleRestart}
                className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-300"
              >
                Yeni Oda Oluştur
              </button>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-5 text-center">
              <div className="space-y-1">
                <p className="text-xs font-medium tracking-wide text-neutral-500 uppercase">
                  Oda Kodu
                </p>
                <p className="font-mono text-4xl font-semibold tracking-[0.2em]">
                  {formatRoomCodeDisplay(roomCode)}
                </p>
              </div>

              <div className="rounded-xl bg-white p-3 shadow-sm ring-1 ring-neutral-200">
                <canvas
                  ref={qrCanvasRef}
                  aria-label="Oda QR kodu"
                  className="block"
                />
              </div>

              <div className="flex w-full flex-col gap-2 sm:flex-row">
                <button
                  type="button"
                  onClick={() => void handleCopy(shareUrl, "link")}
                  className="flex-1 rounded-lg bg-neutral-900 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-neutral-700 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-300"
                >
                  {copiedField === "link" ? "Link Kopyalandı" : "Linki Kopyala"}
                </button>
                <button
                  type="button"
                  onClick={() => void handleCopy(roomCode, "code")}
                  className="rounded-lg border border-neutral-300 px-4 py-2.5 text-sm font-medium transition hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
                >
                  {copiedField === "code" ? "Kopyalandı" : "Kodu Kopyala"}
                </button>
              </div>

              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                {phase === "connecting-signaling" &&
                  "Sunucuya bağlanılıyor..."}
                {phase === "waiting-peer" &&
                  "Alıcının QR kodu okutması veya kodu girmesi bekleniyor (10 dk geçerli)."}
                {phase === "negotiating" &&
                  "Alıcı katıldı, doğrudan WebRTC bağlantısı kuruluyor..."}
              </p>
            </div>
          )}
        </section>
      )}

      {phase === "connected" && (
        <section className="space-y-4 rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-500" />
              <span className="text-sm font-medium">
                Alıcı bağlandı ({formatRoomCodeDisplay(roomCode)})
              </span>
            </div>
            <button
              type="button"
              onClick={handleRestart}
              className="text-xs text-neutral-500 underline hover:text-neutral-800 dark:hover:text-neutral-300"
            >
              Bağlantıyı Kapat
            </button>
          </div>

          <label
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              handleFilesSelected(e.dataTransfer.files);
            }}
            className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-8 text-center transition ${
              dragOver
                ? "border-neutral-900 bg-neutral-100 dark:border-neutral-100 dark:bg-neutral-900"
                : "border-neutral-300 hover:border-neutral-500 dark:border-neutral-700 dark:hover:border-neutral-500"
            }`}
          >
            <span className="text-sm font-medium">
              {dragOver ? "Bırakarak gönderin" : "Gönderilecek dosyaları seçin veya buraya sürükleyin"}
            </span>
            <span className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
              Birden fazla dosya seçebilirsiniz; dosyalar sırayla gönderilir.
            </span>
            <input
              type="file"
              multiple
              className="sr-only"
              onChange={(e) => {
                handleFilesSelected(e.target.files);
                e.target.value = "";
              }}
            />
          </label>

          {queue.length > 0 && (
            <ul className="space-y-3">
              {queue.map((item) => (
                <li
                  key={item.id}
                  className="rounded-lg border border-neutral-200 p-3.5 text-sm dark:border-neutral-800"
                >
                  <div className="flex items-start justify-between gap-3">
                    <FileIcon name={item.file.name} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{item.file.name}</p>
                      <p className="text-xs text-neutral-500 dark:text-neutral-400">
                        {formatBytes(item.file.size)}
                      </p>
                    </div>

                    {item.state === "sending" && (
                      <button
                        type="button"
                        onClick={() => activeAbortRef.current?.abort()}
                        className="shrink-0 rounded-md border border-red-300 px-2.5 py-1 text-xs font-medium text-red-600 hover:bg-red-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950"
                      >
                        İptal
                      </button>
                    )}
                  </div>

                  {item.state === "queued" && (
                    <p className="mt-2 text-xs text-neutral-500">
                      Sırada bekliyor...
                    </p>
                  )}

                  {item.state === "sending" && (
                    <div className="mt-2.5 space-y-1.5">
                      {item.progress ? (
                        <>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800">
                            <div
                              className="h-full bg-neutral-900 transition-all dark:bg-neutral-100"
                              style={{ width: `${item.progress.percent.toFixed(1)}%` }}
                            />
                          </div>
                          <div className="text-xs text-neutral-500 dark:text-neutral-400">
                            %{item.progress.percent.toFixed(1)} ·{" "}
                            {formatSpeed(item.progress.bytesPerSecond)} · Kalan:{" "}
                            {formatEta(item.progress.etaSeconds)}
                          </div>
                        </>
                      ) : (
                        <p className="text-xs text-neutral-500">
                          Alıcının kabul etmesi bekleniyor...
                        </p>
                      )}
                    </div>
                  )}

                  {item.state === "verified" && (
                    <p className="mt-2 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                      Orijinal ile birebir aynı ·{" "}
                      {formatSpeed(item.bytesPerSecond)}
                    </p>
                  )}

                  {item.state === "corrupted" && (
                    <p className="mt-2 text-xs font-medium text-red-600 dark:text-red-400">
                      Bozulma tespit edildi
                    </p>
                  )}

                  {item.state === "rejected" && (
                    <p className="mt-2 text-xs text-amber-600 dark:text-amber-400">
                      Alıcı dosyayı reddetti
                    </p>
                  )}

                  {item.state === "cancelled" && (
                    <p className="mt-2 text-xs text-neutral-500">
                      Aktarım iptal edildi
                    </p>
                  )}

                  {item.state === "error" && (
                    <p className="mt-2 text-xs text-red-600 dark:text-red-400">
                      {item.errorMessage ?? "Hata oluştu"}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}

          {isSending && (
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              Aktarım bitene kadar bu sekmeyi açık tutun.
            </p>
          )}
        </section>
      )}
    </main>
  );
}
