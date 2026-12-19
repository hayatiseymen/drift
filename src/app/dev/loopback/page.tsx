"use client";

import { useEffect, useRef, useState } from "react";
import {
  isSaveFilePickerSupported,
  MemorySink,
  receiveFileOverChannel,
  SaveFilePickerSink,
  sendFileOverChannel,
  type FileSink,
  type ReceiveTransferResult,
  type SendTransferResult,
  type TransferProgress,
} from "@/lib/transfer";

const LARGE_FILE_WARNING_BYTES = 100 * 1024 * 1024; // 100 MiB

interface LoopbackPair {
  senderPc: RTCPeerConnection;
  receiverPc: RTCPeerConnection;
  senderChannel: RTCDataChannel;
  receiverChannel: RTCDataChannel;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GiB`;
}

function formatSpeedMb(bytesPerSecond: number): string {
  return `${(bytesPerSecond / (1024 * 1024)).toFixed(2)} MB/s`;
}

function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "—";
  if (seconds < 1) return "< 1 sn";
  const rounded = Math.ceil(seconds);
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return mins > 0 ? `${mins} dk ${secs} sn` : `${secs} sn`;
}

async function createLoopbackPair(): Promise<LoopbackPair> {
  const senderPc = new RTCPeerConnection();
  const receiverPc = new RTCPeerConnection();

  senderPc.onicecandidate = (ev) => {
    if (ev.candidate) {
      void receiverPc.addIceCandidate(ev.candidate);
    }
  };
  receiverPc.onicecandidate = (ev) => {
    if (ev.candidate) {
      void senderPc.addIceCandidate(ev.candidate);
    }
  };

  const receiverChannelPromise = new Promise<RTCDataChannel>((resolve) => {
    receiverPc.ondatachannel = (ev) => resolve(ev.channel);
  });

  const senderChannel = senderPc.createDataChannel("drift-loopback", {
    ordered: true,
  });

  const senderOpenPromise = new Promise<void>((resolve, reject) => {
    if (senderChannel.readyState === "open") {
      resolve();
      return;
    }
    senderChannel.addEventListener("open", () => resolve(), { once: true });
    senderChannel.addEventListener(
      "error",
      () => reject(new Error("Gönderen veri kanalı açılamadı.")),
      { once: true },
    );
  });

  const offer = await senderPc.createOffer();
  await senderPc.setLocalDescription(offer);
  await receiverPc.setRemoteDescription(offer);

  const answer = await receiverPc.createAnswer();
  await receiverPc.setLocalDescription(answer);
  await senderPc.setRemoteDescription(answer);

  const receiverChannel = await receiverChannelPromise;
  const receiverOpenPromise = new Promise<void>((resolve, reject) => {
    if (receiverChannel.readyState === "open") {
      resolve();
      return;
    }
    receiverChannel.addEventListener("open", () => resolve(), { once: true });
    receiverChannel.addEventListener(
      "error",
      () => reject(new Error("Alıcı veri kanalı açılamadı.")),
      { once: true },
    );
  });

  await Promise.all([senderOpenPromise, receiverOpenPromise]);

  return { senderPc, receiverPc, senderChannel, receiverChannel };
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export default function LoopbackPage() {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [pickerSupported, setPickerSupported] = useState(false);
  const [useDiskSink, setUseDiskSink] = useState(true);
  const [isTransferring, setIsTransferring] = useState(false);
  const [progress, setProgress] = useState<TransferProgress | null>(null);
  const [sendResult, setSendResult] = useState<SendTransferResult | null>(null);
  const [receiveResult, setReceiveResult] =
    useState<ReceiveTransferResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  const pairRef = useRef<LoopbackPair | null>(null);

  useEffect(() => {
    const supported = isSaveFilePickerSupported();
    setPickerSupported(supported);
    setUseDiskSink(supported);

    return () => {
      abortRef.current?.abort();
      pairRef.current?.senderPc.close();
      pairRef.current?.receiverPc.close();
    };
  }, []);

  const closeActivePair = () => {
    if (pairRef.current) {
      pairRef.current.senderChannel.close();
      pairRef.current.receiverChannel.close();
      pairRef.current.senderPc.close();
      pairRef.current.receiverPc.close();
      pairRef.current = null;
    }
  };

  const handleSend = async () => {
    if (!selectedFile || isTransferring) return;

    setErrorMessage(null);
    setSendResult(null);
    setReceiveResult(null);
    setProgress(null);

    let sink: FileSink;
    let memorySink: MemorySink | null = null;

    // showSaveFilePicker kullanıcı etkileşimi (click) içinde çağrılmalı
    if (pickerSupported && useDiskSink) {
      try {
        sink = await SaveFilePickerSink.create({ name: selectedFile.name });
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          setErrorMessage("Kaydetme penceresi iptal edildi.");
          return;
        }
        setErrorMessage(
          err instanceof Error ? err.message : "Dosya kaydetme açılamadı.",
        );
        return;
      }
    } else {
      memorySink = new MemorySink();
      sink = memorySink;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setIsTransferring(true);

    try {
      const pair = await createLoopbackPair();
      pairRef.current = pair;

      const receivePromise = receiveFileOverChannel(pair.receiverChannel, {
        onOffer: async () => sink,
        onProgress: (p) => setProgress(p),
        signal: controller.signal,
      });

      const sendPromise = sendFileOverChannel(pair.senderChannel, selectedFile, {
        name: selectedFile.name,
        type: selectedFile.type,
        lastModified: selectedFile.lastModified,
        signal: controller.signal,
      });

      const [sRes, rRes] = await Promise.all([sendPromise, receivePromise]);
      setSendResult(sRes);
      setReceiveResult(rRes);

      if (rRes.status === "verified" && memorySink) {
        triggerBlobDownload(
          memorySink.toBlob(selectedFile.type || "application/octet-stream"),
          selectedFile.name,
        );
      }
    } catch (err) {
      await sink.abort().catch(() => undefined);
      setErrorMessage(
        err instanceof Error ? err.message : "Aktarım sırasında hata oluştu.",
      );
    } finally {
      closeActivePair();
      abortRef.current = null;
      setIsTransferring(false);
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
  };

  const showLargeFileWarning =
    selectedFile !== null &&
    selectedFile.size > LARGE_FILE_WARNING_BYTES &&
    (!pickerSupported || !useDiskSink);

  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col gap-6 px-4 py-8">
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wider text-neutral-500">
          Geliştirici Testi
        </p>
        <h1 className="text-2xl font-semibold tracking-tight">
          Yerel WebRTC Aktarımı (/dev/loopback)
        </h1>
        <p className="text-sm text-neutral-600 dark:text-neutral-400">
          Aynı sayfada iki RTCPeerConnection arasında sunucusuz dosya aktarımı
          ve SHA-256 doğrulaması.
        </p>
      </header>

      <section className="space-y-4 rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
        <div className="space-y-2">
          <label
            htmlFor="file-input"
            className="block text-sm font-medium text-neutral-800 dark:text-neutral-200"
          >
            Gönderilecek dosya
          </label>
          <input
            id="file-input"
            type="file"
            disabled={isTransferring}
            onChange={(e) => {
              const file = e.target.files?.[0] ?? null;
              setSelectedFile(file);
              setSendResult(null);
              setReceiveResult(null);
              setProgress(null);
              setErrorMessage(null);
            }}
            className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-neutral-900 file:px-3.5 file:py-2 file:text-sm file:font-medium file:text-white hover:file:bg-neutral-700 disabled:opacity-50 dark:file:bg-neutral-100 dark:file:text-neutral-900 dark:hover:file:bg-neutral-300"
          />
          {selectedFile && (
            <p className="text-xs text-neutral-600 dark:text-neutral-400">
              Seçili: <span className="font-medium">{selectedFile.name}</span> (
              {formatBytes(selectedFile.size)})
            </p>
          )}
        </div>

        <div className="space-y-1.5 text-sm">
          <div className="flex items-center gap-2">
            <input
              id="disk-sink"
              type="checkbox"
              disabled={!pickerSupported || isTransferring}
              checked={pickerSupported && useDiskSink}
              onChange={(e) => setUseDiskSink(e.target.checked)}
              className="h-4 w-4 rounded border-neutral-300"
            />
            <label htmlFor="disk-sink" className="text-neutral-700 dark:text-neutral-300">
              Doğrudan diske akıt (showSaveFilePicker)
            </label>
          </div>
          {!pickerSupported && (
            <p className="text-xs text-neutral-500">
              Bu tarayıcı showSaveFilePicker desteklemiyor; dosya bellekte
              toplanıp indirme olarak başlatılacak.
            </p>
          )}
        </div>

        {showLargeFileWarning && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
            Bu tarayıcıda büyük dosya riskli, Chrome/Edge masaüstü önerilir.
          </div>
        )}

        <div className="flex gap-3">
          <button
            type="button"
            disabled={!selectedFile || isTransferring}
            onClick={() => void handleSend()}
            className="flex-1 rounded-lg bg-neutral-900 px-4 py-2.5 text-sm font-medium text-white transition hover:bg-neutral-700 disabled:cursor-not-allowed disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-900 dark:hover:bg-neutral-300"
          >
            {isTransferring ? "Aktarılıyor..." : "Gönder"}
          </button>
          {isTransferring && (
            <button
              type="button"
              onClick={handleCancel}
              className="rounded-lg border border-neutral-300 px-4 py-2.5 text-sm font-medium text-neutral-800 transition hover:bg-neutral-100 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800"
            >
              İptal
            </button>
          )}
        </div>
      </section>

      {progress && (
        <section className="space-y-3 rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
          <div className="flex items-center justify-between text-sm">
            <span className="font-medium">İlerleme</span>
            <span className="tabular-nums">{progress.percent.toFixed(1)}%</span>
          </div>
          <div className="h-2.5 w-full overflow-hidden rounded-full bg-neutral-200 dark:bg-neutral-800">
            <div
              className="h-full bg-neutral-900 transition-all dark:bg-neutral-100"
              style={{ width: `${progress.percent}%` }}
            />
          </div>
          <div className="grid grid-cols-3 gap-2 text-xs text-neutral-600 dark:text-neutral-400">
            <div>
              <span className="block text-neutral-400">Aktarılan</span>
              <span className="font-medium text-neutral-900 dark:text-neutral-100">
                {formatBytes(progress.transferredBytes)}
              </span>
            </div>
            <div>
              <span className="block text-neutral-400">Hız</span>
              <span className="font-medium text-neutral-900 dark:text-neutral-100">
                {formatSpeedMb(progress.bytesPerSecond)}
              </span>
            </div>
            <div>
              <span className="block text-neutral-400">Kalan süre</span>
              <span className="font-medium text-neutral-900 dark:text-neutral-100">
                {formatEta(progress.etaSeconds)}
              </span>
            </div>
          </div>
        </section>
      )}

      {errorMessage && (
        <section className="rounded-xl border border-red-300 bg-red-50 p-4 text-sm text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
          {errorMessage}
        </section>
      )}

      {receiveResult && sendResult && (
        <section className="space-y-3 rounded-xl border border-neutral-200 p-5 dark:border-neutral-800">
          {receiveResult.status === "verified" && (
            <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-sm font-medium text-emerald-900 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200">
              Orijinal ile birebir aynı
            </div>
          )}
          {receiveResult.status === "corrupted" && (
            <div className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm font-medium text-red-900 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200">
              Bozulma tespit edildi
            </div>
          )}
          {receiveResult.status === "cancelled" && (
            <div className="rounded-lg border border-neutral-300 bg-neutral-100 p-3 text-sm font-medium text-neutral-800 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200">
              Aktarım iptal edildi
            </div>
          )}

          <dl className="space-y-2 text-xs">
            <div className="flex justify-between gap-4">
              <dt className="text-neutral-500">Ortalama Hız</dt>
              <dd className="font-medium tabular-nums">
                {formatSpeedMb(receiveResult.bytesPerSecond)}
              </dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-neutral-500">Süre</dt>
              <dd className="font-medium tabular-nums">
                {(receiveResult.durationMs / 1000).toFixed(2)} sn
              </dd>
            </div>
            <div className="space-y-1">
              <dt className="text-neutral-500">Gönderen SHA-256</dt>
              <dd className="break-all rounded bg-neutral-100 p-2 font-mono text-[11px] dark:bg-neutral-900">
                {sendResult.sha256 ?? "—"}
              </dd>
            </div>
            <div className="space-y-1">
              <dt className="text-neutral-500">Alıcı SHA-256</dt>
              <dd className="break-all rounded bg-neutral-100 p-2 font-mono text-[11px] dark:bg-neutral-900">
                {receiveResult.actualSha256 ?? "—"}
              </dd>
            </div>
          </dl>
        </section>
      )}
    </main>
  );
}
