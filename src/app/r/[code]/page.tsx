"use client";

import { use, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { DriftLogo } from "@/components/DriftLogo";
import { FileIcon } from "@/components/FileIcon";
import {
  formatBytes,
  formatEta,
  formatRoomCodeDisplay,
  formatSpeed,
  MEMORY_SINK_WARNING_TEXT,
  shouldWarnMemoryMode,
} from "@/lib/format";
import {
  establishPeerConnection,
  PEER_DISCONNECTED_ERROR_MESSAGE,
  watchPeerDisconnect,
  type EstablishedPeer,
} from "@/lib/peer";
import type { OfferFileMessage } from "@/lib/protocol";
import { isValidRoomCode, normalizeRoomCode } from "@/lib/room-code";
import { SignalingClient } from "@/lib/signaling-client";
import {
  createReceiver,
  isSaveFilePickerSupported,
  MemorySink,
  SaveFilePickerSink,
  TransferStallError,
  type FileSink,
  type PersistentReceiver,
  type ReceiveTransferResult,
  type TransferProgress,
} from "@/lib/transfer";

interface WakeLockSentinelLike {
  release(): Promise<void>;
}

interface NavigatorWithWakeLock {
  wakeLock?: {
    request(type: "screen"): Promise<WakeLockSentinelLike>;
  };
}

type ReceiverPhase =
  | "invalid-code"
  | "connecting-signaling"
  | "negotiating"
  | "connected"
  | "disconnected"
  | "error";

interface PendingOfferState {
  offer: OfferFileMessage;
  resolve: (sink: FileSink | null) => void;
}

interface ActiveTransferState {
  id: string;
  name: string;
  size: number;
  progress: TransferProgress | null;
}

interface ActiveSinkRef {
  id: string;
  sink: FileSink;
  isMemory: boolean;
}

/** Açık kalan FileSystemWritableFileStream'i abort eder, bellek tamponlarını bırakır. */
function releaseActiveSink(ref: { current: ActiveSinkRef | null }): void {
  const current = ref.current;
  ref.current = null;
  if (current) {
    void current.sink.abort().catch(() => undefined);
  }
}

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export default function ReceiveRoomPage({
  params,
}: {
  params: Promise<{ code: string }>;
}) {
  const { code: rawCode } = use(params);
  const code = normalizeRoomCode(rawCode);
  const codeIsValid = isValidRoomCode(code);

  const [phase, setPhase] = useState<ReceiverPhase>(
    codeIsValid ? "connecting-signaling" : "invalid-code",
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(
    codeIsValid
      ? null
      : "Geçersiz oda kodu. 6 karakterli geçerli bir kodla tekrar deneyin.",
  );
  const [savePickerSupported, setSavePickerSupported] = useState(false);

  const [pendingOffer, setPendingOffer] = useState<OfferFileMessage | null>(
    null,
  );
  const [activeTransfer, setActiveTransfer] =
    useState<ActiveTransferState | null>(null);
  const [completedResults, setCompletedResults] = useState<
    ReceiveTransferResult[]
  >([]);

  const pendingOfferRef = useRef<PendingOfferState | null>(null);
  const activeSinkRef = useRef<ActiveSinkRef | null>(null);
  const receiverRef = useRef<PersistentReceiver | null>(null);

  useEffect(() => {
    setSavePickerSupported(isSaveFilePickerSupported());
  }, []);

  useEffect(() => {
    if (!codeIsValid) return;

    const abortController = new AbortController();
    let signaling: SignalingClient | null = null;
    let established: EstablishedPeer | null = null;
    let receiver: PersistentReceiver | null = null;
    let stopWatchDisconnect: (() => void) | null = null;
    let disposed = false;
    let disconnected = false;

    const handleDisconnect = (message: string) => {
      if (disposed || disconnected) return;
      disconnected = true;
      stopWatchDisconnect?.();
      stopWatchDisconnect = null;
      if (pendingOfferRef.current) {
        pendingOfferRef.current.resolve(null);
        pendingOfferRef.current = null;
        setPendingOffer(null);
      }
      receiver?.dispose();
      receiverRef.current = null;
      releaseActiveSink(activeSinkRef);
      setActiveTransfer(null);
      established?.close();
      setPhase("disconnected");
      setErrorMessage(message);
    };

    setPhase("connecting-signaling");
    setErrorMessage(null);

    // React Strict Mode çift mount'unda ilk mount'un odaya katılıp hemen ayrılmasını önle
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

          await signaling.join(code, false);
          if (disposed) {
            signaling.close();
            return;
          }
          setPhase("negotiating");

          established = await establishPeerConnection({
            signaling,
            code,
            role: "guest",
            signal: abortController.signal,
            onPhaseChange: (p) => {
              if (!disposed && p === "negotiating") {
                setPhase("negotiating");
              }
            },
          });

          if (disposed) {
            established.close();
            return;
          }

          receiver = createReceiver(established.channel, {
            onOffer: (offer) =>
              new Promise<FileSink | null>((resolve) => {
                if (disposed) {
                  resolve(null);
                  return;
                }
                pendingOfferRef.current = { offer, resolve };
                setPendingOffer(offer);
              }),
            onProgress: (offerId, progress) => {
              if (disposed) return;
              setActiveTransfer((prev) =>
                prev && prev.id === offerId ? { ...prev, progress } : prev,
              );
            },
            onResult: (result) => {
              if (disposed) return;

              if (pendingOfferRef.current?.offer.id === result.id) {
                pendingOfferRef.current = null;
                setPendingOffer(null);
              }

              const currentSink = activeSinkRef.current;
              if (
                result.status === "verified" &&
                currentSink &&
                currentSink.id === result.id &&
                currentSink.isMemory &&
                currentSink.sink instanceof MemorySink
              ) {
                const blob = currentSink.sink.toBlob(
                  result.metadata?.type || "application/octet-stream",
                );
                triggerBlobDownload(blob, result.metadata?.name ?? "dosya");
              }

              if (currentSink?.id === result.id) {
                activeSinkRef.current = null;
              }

              setActiveTransfer((prev) => (prev?.id === result.id ? null : prev));
              setCompletedResults((prev) => [result, ...prev]);
            },
            onError: (err) => {
              if (disposed) return;
              if (err instanceof TransferStallError) {
                handleDisconnect(err.message);
                return;
              }
              releaseActiveSink(activeSinkRef);
              setActiveTransfer(null);
              setErrorMessage(err.message);
            },
            onChannelClose: (hadActive) => {
              handleDisconnect(
                hadActive
                  ? "Bağlantı kesildi. Aktarım tamamlanamadı."
                  : "Gönderici bağlantıyı kapattı.",
              );
            },
          });

          receiverRef.current = receiver;
          stopWatchDisconnect = watchPeerDisconnect(established.pc, () => {
            const hadActive = activeSinkRef.current !== null;
            handleDisconnect(
              hadActive
                ? "Bağlantı kesildi. Aktarım tamamlanamadı."
                : PEER_DISCONNECTED_ERROR_MESSAGE,
            );
          });
          setPhase("connected");
        } catch (err) {
          if (disposed) return;
          if (err instanceof DOMException && err.name === "AbortError") {
            return;
          }
          setPhase("error");
          setErrorMessage(
            err instanceof Error ? err.message : "Odaya bağlanılamadı.",
          );
        }
      })();
    }, 0);

    return () => {
      disposed = true;
      clearTimeout(startTimer);
      abortController.abort();
      stopWatchDisconnect?.();
      if (pendingOfferRef.current) {
        pendingOfferRef.current.resolve(null);
        pendingOfferRef.current = null;
      }
      receiver?.dispose();
      receiverRef.current = null;
      releaseActiveSink(activeSinkRef);
      established?.close();
      signaling?.close();
    };
  }, [code, codeIsValid]);

  const isTransferActive = phase === "connected" && activeTransfer !== null;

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

  // Kritik: showSaveFilePicker doğrudan tıklama işleyicisinde, öncesinde await olmadan açılır.
  const handleAccept = () => {
    const pending = pendingOfferRef.current;
    if (!pending) return;

    pendingOfferRef.current = null;
    setPendingOffer(null);
    setErrorMessage(null);

    if (isSaveFilePickerSupported()) {
      void SaveFilePickerSink.create({ name: pending.offer.name })
        .then((sink) => {
          activeSinkRef.current = {
            id: pending.offer.id,
            sink,
            isMemory: false,
          };
          setActiveTransfer({
            id: pending.offer.id,
            name: pending.offer.name,
            size: pending.offer.size,
            progress: null,
          });
          pending.resolve(sink);
        })
        .catch((err: unknown) => {
          if (err instanceof DOMException && err.name === "AbortError") {
            pending.resolve(null);
            return;
          }
          setErrorMessage("Kaydetme konumu açılamadı; dosya reddedildi.");
          pending.resolve(null);
        });
    } else {
      const sink = new MemorySink();
      activeSinkRef.current = {
        id: pending.offer.id,
        sink,
        isMemory: true,
      };
      setActiveTransfer({
        id: pending.offer.id,
        name: pending.offer.name,
        size: pending.offer.size,
        progress: null,
      });
      pending.resolve(sink);
    }
  };

  const handleReject = () => {
    const pending = pendingOfferRef.current;
    if (!pending) return;
    pendingOfferRef.current = null;
    setPendingOffer(null);
    pending.resolve(null);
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
            <h1 className="text-2xl font-semibold tracking-tight">Dosya Al</h1>
            <p className="font-mono text-xs text-neutral-500 dark:text-neutral-400">
              Oda: {formatRoomCodeDisplay(code)}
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

      {(phase === "invalid-code" ||
        phase === "error" ||
        phase === "disconnected") && (
        <section className="space-y-4 rounded-xl border border-red-200 bg-red-50/50 p-5 dark:border-red-900 dark:bg-red-950/30">
          <p className="text-sm font-medium text-red-700 dark:text-red-300">
            {errorMessage ?? "Bağlantı kurulamadı."}
          </p>
          <Link
            href="/"
            className="inline-flex rounded-lg bg-neutral-900 px-4 py-2 text-sm font-medium text-white hover:bg-neutral-700 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-300"
          >
            Ana Sayfaya Dön
          </Link>
        </section>
      )}

      {(phase === "connecting-signaling" || phase === "negotiating") && (
        <section className="rounded-xl border border-neutral-200 p-5 text-center dark:border-neutral-800">
          <p className="text-sm font-medium">
            {phase === "connecting-signaling"
              ? "Sunucuya bağlanılıyor..."
              : "Gönderici ile doğrudan WebRTC bağlantısı kuruluyor..."}
          </p>
          <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
            İki cihazın aynı ağda olduğundan emin olun.
          </p>
        </section>
      )}

      {phase === "connected" && (
        <section className="space-y-4 rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <span className="inline-block h-2.5 w-2.5 rounded-full bg-emerald-500" />
              <span className="text-sm font-medium">
                Göndericiye doğrudan bağlandı
              </span>
            </div>
            <span className="text-xs text-neutral-500 dark:text-neutral-400">
              {savePickerSupported ? "Doğrudan diske akış" : "Tarayıcı indirme"}
            </span>
          </div>

          {errorMessage && (
            <p className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
              {errorMessage}
            </p>
          )}

          {pendingOffer && (
            <div className="space-y-3 rounded-xl border border-neutral-300 bg-neutral-50 p-4 dark:border-neutral-700 dark:bg-neutral-900">
              <div className="space-y-1">
                <p className="text-xs font-medium tracking-wide text-neutral-500 uppercase">
                  Gelen Dosya Teklifi
                </p>
                <div className="flex items-start gap-3">
                  <FileIcon name={pendingOffer.name} className="mt-0.5 h-6 w-6 shrink-0 text-neutral-500" />
                  <div className="min-w-0">
                    <p className="break-all text-base font-semibold">
                      {pendingOffer.name}
                    </p>
                    <p className="text-xs text-neutral-600 dark:text-neutral-400">
                      Boyut: {formatBytes(pendingOffer.size)}
                    </p>
                  </div>
                </div>
              </div>

              {shouldWarnMemoryMode(pendingOffer.size, !savePickerSupported) && (
                <p
                  role="alert"
                  className="rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300"
                >
                  {MEMORY_SINK_WARNING_TEXT}
                </p>
              )}

              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleAccept}
                  className="flex-1 rounded-lg bg-neutral-900 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-neutral-700 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-300"
                >
                  Kabul Et
                </button>
                <button
                  type="button"
                  onClick={handleReject}
                  className="flex-1 rounded-lg border border-neutral-300 px-4 py-2.5 text-sm font-medium transition hover:bg-neutral-100 dark:border-neutral-700 dark:hover:bg-neutral-800"
                >
                  Reddet
                </button>
              </div>
            </div>
          )}

          {activeTransfer && (
            <div className="space-y-2.5 rounded-xl border border-neutral-200 p-4 dark:border-neutral-800">
              <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-start gap-2.5">
                  <FileIcon name={activeTransfer.name} />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">
                      {activeTransfer.name}
                    </p>
                    <p className="text-xs text-neutral-500 dark:text-neutral-400">
                      {formatBytes(activeTransfer.size)}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => receiverRef.current?.cancelCurrent()}
                  className="shrink-0 rounded-md border border-red-300 px-2.5 py-1 text-xs font-medium text-red-600 hover:bg-red-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950"
                >
                  İptal
                </button>
              </div>

              {activeTransfer.progress ? (
                <>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800">
                    <div
                      className="h-full bg-neutral-900 transition-all dark:bg-neutral-100"
                      style={{
                        width: `${activeTransfer.progress.percent.toFixed(1)}%`,
                      }}
                    />
                  </div>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    %{activeTransfer.progress.percent.toFixed(1)} ·{" "}
                    {formatSpeed(activeTransfer.progress.bytesPerSecond)} · Kalan:{" "}
                    {formatEta(activeTransfer.progress.etaSeconds)}
                  </p>
                </>
              ) : (
                <p className="text-xs text-neutral-500">Aktarım başlıyor...</p>
              )}
            </div>
          )}

          {activeTransfer && (
            <p className="text-xs text-neutral-500 dark:text-neutral-400">
              Aktarım bitene kadar bu sekmeyi açık tutun.
            </p>
          )}

          {!pendingOffer && !activeTransfer && (
            <p className="py-4 text-center text-sm text-neutral-500 dark:text-neutral-400">
              Göndericiden dosya bekleniyor...
            </p>
          )}
        </section>
      )}

      {completedResults.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-medium text-neutral-600 dark:text-neutral-400">
            Alınan Dosyalar
          </h2>
          <ul className="space-y-2.5">
            {completedResults.map((res, idx) => (
              <li
                key={`${res.id}-${idx}`}
                className="rounded-lg border border-neutral-200 p-3.5 text-sm dark:border-neutral-800"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2 font-medium">
                    <FileIcon name={res.metadata?.name ?? ""} />
                    <span className="truncate">{res.metadata?.name ?? "Dosya"}</span>
                  </span>
                  <span className="shrink-0 text-xs text-neutral-500">
                    {res.metadata ? formatBytes(res.metadata.size) : ""}
                  </span>
                </div>

                {res.status === "verified" && (
                  <p className="mt-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400">
                    Orijinal ile birebir aynı ·{" "}
                    {formatSpeed(res.bytesPerSecond)}
                  </p>
                )}
                {res.status === "corrupted" && (
                  <p className="mt-1.5 text-xs font-medium text-red-600 dark:text-red-400">
                    Bozulma tespit edildi
                  </p>
                )}
                {res.status === "rejected" && (
                  <p className="mt-1.5 text-xs text-amber-600 dark:text-amber-400">
                    Reddedildi
                  </p>
                )}
                {res.status === "cancelled" && (
                  <p className="mt-1.5 text-xs text-neutral-500">
                    İptal edildi
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
