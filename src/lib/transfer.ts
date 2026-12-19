import { chunkFile } from "./chunker";
import { createSha256Hasher, type StreamingHasher } from "./hasher";
import { generateId } from "./id";
import {
  CHUNK_SIZE,
  decodeControlMessage,
  encodeControlMessage,
  HIGH_WATER_MARK,
  LOW_WATER_MARK,
  type ControlMessage,
  type OfferFileMessage,
} from "./protocol";

export interface FileMetadata {
  id: string;
  name: string;
  size: number;
  type: string;
  lastModified: number;
}

export interface FileSink {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

export interface TransferProgress {
  transferredBytes: number;
  totalBytes: number;
  percent: number;
  bytesPerSecond: number;
  etaSeconds: number | null;
}

export type TransferStatus = "verified" | "corrupted" | "rejected" | "cancelled";

export interface SendTransferResult {
  id: string;
  status: TransferStatus;
  sha256: string | null;
  bytesTransferred: number;
  durationMs: number;
  bytesPerSecond: number;
}

export interface ReceiveTransferResult {
  id: string;
  status: TransferStatus;
  metadata: FileMetadata | null;
  expectedSha256: string | null;
  actualSha256: string | null;
  bytesTransferred: number;
  durationMs: number;
  bytesPerSecond: number;
}

export interface DataChannelLike {
  readonly readyState: RTCDataChannelState;
  readonly bufferedAmount: number;
  bufferedAmountLowThreshold: number;
  binaryType: BinaryType;
  send(data: string | ArrayBuffer): void;
  addEventListener(type: "message", listener: (ev: MessageEvent) => void): void;
  addEventListener(type: "bufferedamountlow", listener: () => void): void;
  addEventListener(type: "close", listener: () => void): void;
  addEventListener(type: "error", listener: (ev: Event) => void): void;
  removeEventListener(type: "message", listener: (ev: MessageEvent) => void): void;
  removeEventListener(type: "bufferedamountlow", listener: () => void): void;
  removeEventListener(type: "close", listener: () => void): void;
  removeEventListener(type: "error", listener: (ev: Event) => void): void;
}

const MAX_FILENAME_LENGTH = 255;
const FALLBACK_FILENAME = "dosya";
const PROGRESS_THROTTLE_MS = 100;

export const DEFAULT_ACCEPT_TIMEOUT_MS = 60_000;
export const DEFAULT_RESULT_TIMEOUT_MS = 60_000;
export const DEFAULT_OFFER_DECISION_TIMEOUT_MS = 60_000;
export const DEFAULT_STALL_TIMEOUT_MS = 12_000;

export const STALL_DISCONNECT_ERROR_MESSAGE =
  "Bağlantı kesildi. Karşı cihazdan veri akışı durdu.";

export class TransferStallError extends Error {
  constructor(message = STALL_DISCONNECT_ERROR_MESSAGE) {
    super(message);
    this.name = "TransferStallError";
  }
}

export function sanitizeFileName(rawName: string): string {
  const segments = rawName.split(/[/\\]+/).filter((s) => s.length > 0);
  const baseName = segments.length > 0 ? segments[segments.length - 1]! : "";

  let cleaned = baseName
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[<>:"|?*]/g, "_")
    .trim();

  cleaned = cleaned.replace(/^\.+/, "").replace(/[\s.]+$/, "");

  if (cleaned.length === 0) {
    return FALLBACK_FILENAME;
  }

  if (cleaned.length > MAX_FILENAME_LENGTH) {
    cleaned = cleaned.slice(0, MAX_FILENAME_LENGTH).replace(/[\s.]+$/, "");
    if (cleaned.length === 0) {
      return FALLBACK_FILENAME;
    }
  }

  return cleaned;
}

function toArrayBuffer(chunk: Uint8Array): ArrayBuffer {
  if (
    chunk.buffer instanceof ArrayBuffer &&
    chunk.byteOffset === 0 &&
    chunk.byteLength === chunk.buffer.byteLength
  ) {
    return chunk.buffer;
  }
  const copy = new Uint8Array(chunk.byteLength);
  copy.set(chunk);
  return copy.buffer;
}

export class MemorySink implements FileSink {
  private chunks: Uint8Array[] = [];
  private closed = false;
  private aborted = false;

  async write(chunk: Uint8Array): Promise<void> {
    if (this.closed || this.aborted) {
      throw new Error("MemorySink kapalı veya iptal edilmiş; yazma yapılamaz.");
    }
    const copy = new Uint8Array(chunk.byteLength);
    copy.set(chunk);
    this.chunks.push(copy);
  }

  async close(): Promise<void> {
    if (this.aborted) {
      throw new Error("İptal edilmiş MemorySink kapatılamaz.");
    }
    this.closed = true;
  }

  async abort(): Promise<void> {
    this.aborted = true;
    this.chunks = [];
  }

  get isClosed(): boolean {
    return this.closed;
  }

  get isAborted(): boolean {
    return this.aborted;
  }

  toUint8Array(): Uint8Array {
    let total = 0;
    for (const chunk of this.chunks) {
      total += chunk.byteLength;
    }
    const result = new Uint8Array(total);
    let offset = 0;
    for (const chunk of this.chunks) {
      result.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return result;
  }

  toBlob(type = "application/octet-stream"): Blob {
    const parts: ArrayBuffer[] = this.chunks.map((c) => toArrayBuffer(c));
    const blob = new Blob(parts, { type });
    this.chunks = [];
    return blob;
  }
}

interface FileSystemWritableFileStreamLike {
  write(data: ArrayBuffer): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

interface FileSystemFileHandleLike {
  createWritable(): Promise<FileSystemWritableFileStreamLike>;
}

interface SaveFilePickerOptionsLike {
  suggestedName?: string;
}

interface WindowWithSaveFilePicker {
  showSaveFilePicker?: (
    options?: SaveFilePickerOptionsLike,
  ) => Promise<FileSystemFileHandleLike>;
}

export function isSaveFilePickerSupported(): boolean {
  if (typeof window === "undefined") {
    return false;
  }
  const win = window as unknown as WindowWithSaveFilePicker;
  return typeof win.showSaveFilePicker === "function";
}

export class SaveFilePickerSink implements FileSink {
  private writable: FileSystemWritableFileStreamLike;
  private closed = false;
  private aborted = false;

  private constructor(writable: FileSystemWritableFileStreamLike) {
    this.writable = writable;
  }

  static async create(metadata: Pick<FileMetadata, "name">): Promise<SaveFilePickerSink> {
    if (!isSaveFilePickerSupported()) {
      throw new Error("showSaveFilePicker bu tarayıcıda desteklenmiyor.");
    }
    const win = window as unknown as WindowWithSaveFilePicker;
    const handle = await win.showSaveFilePicker!({
      suggestedName: sanitizeFileName(metadata.name),
    });
    const writable = await handle.createWritable();
    return new SaveFilePickerSink(writable);
  }

  async write(chunk: Uint8Array): Promise<void> {
    if (this.closed || this.aborted) {
      throw new Error("SaveFilePickerSink kapalı veya iptal edilmiş.");
    }
    await this.writable.write(toArrayBuffer(chunk));
  }

  async close(): Promise<void> {
    if (this.closed || this.aborted) {
      return;
    }
    await this.writable.close();
    this.closed = true;
  }

  async abort(): Promise<void> {
    if (this.closed || this.aborted) {
      return;
    }
    this.aborted = true;
    await this.writable.abort();
  }
}

function sendControl(channel: DataChannelLike, message: ControlMessage): void {
  if (channel.readyState !== "open") {
    throw new Error("Veri kanalı açık değil.");
  }
  channel.send(encodeControlMessage(message));
}

function buildProgress(
  transferredBytes: number,
  totalBytes: number,
  startedAtMs: number,
  nowMs: number,
): TransferProgress {
  const elapsedSeconds = Math.max((nowMs - startedAtMs) / 1000, 0.001);
  const bytesPerSecond = transferredBytes / elapsedSeconds;
  const percent =
    totalBytes === 0 ? 100 : Math.min(100, (transferredBytes / totalBytes) * 100);
  const remainingBytes = Math.max(0, totalBytes - transferredBytes);
  const etaSeconds =
    bytesPerSecond > 0 ? remainingBytes / bytesPerSecond : null;

  return {
    transferredBytes,
    totalBytes,
    percent,
    bytesPerSecond,
    etaSeconds,
  };
}

function createProgressReporter(
  onProgress: ((progress: TransferProgress) => void) | undefined,
  totalBytes: number,
  startedAtMs: number,
): (transferredBytes: number, force?: boolean) => void {
  if (!onProgress) {
    return () => undefined;
  }

  let lastEmittedAtMs = -Infinity;

  return (transferredBytes: number, force = false) => {
    const nowMs = performance.now();
    const isComplete = transferredBytes >= totalBytes;
    if (force || isComplete || nowMs - lastEmittedAtMs >= PROGRESS_THROTTLE_MS) {
      lastEmittedAtMs = nowMs;
      onProgress(buildProgress(transferredBytes, totalBytes, startedAtMs, nowMs));
    }
  };
}

function waitForBufferDrain(
  channel: DataChannelLike,
  lowWaterMark: number,
  signal?: AbortSignal,
  stallTimeoutMs = DEFAULT_STALL_TIMEOUT_MS,
): Promise<void> {
  if (channel.bufferedAmount <= lowWaterMark) {
    return Promise.resolve();
  }

  channel.bufferedAmountLowThreshold = lowWaterMark;

  return new Promise<void>((resolve, reject) => {
    let stallTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (stallTimer !== null) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
      channel.removeEventListener("bufferedamountlow", onLow);
      channel.removeEventListener("close", onClose);
      channel.removeEventListener("error", onError);
      signal?.removeEventListener("abort", onAbort);
    };

    const onLow = () => {
      cleanup();
      resolve();
    };
    const onClose = () => {
      cleanup();
      reject(new Error("Veri kanalı aktarım sırasında kapandı."));
    };
    const onError = () => {
      cleanup();
      reject(new Error("Veri kanalı hatası oluştu."));
    };
    const onAbort = () => {
      cleanup();
      reject(new DOMException("Aktarım iptal edildi.", "AbortError"));
    };

    if (stallTimeoutMs > 0 && Number.isFinite(stallTimeoutMs)) {
      stallTimer = setTimeout(() => {
        cleanup();
        reject(new TransferStallError());
      }, stallTimeoutMs);
    }

    channel.addEventListener("bufferedamountlow", onLow);
    channel.addEventListener("close", onClose);
    channel.addEventListener("error", onError);
    signal?.addEventListener("abort", onAbort, { once: true });

    if (channel.bufferedAmount <= lowWaterMark) {
      cleanup();
      resolve();
    }
  });
}

export interface SendFileOptions {
  id?: string;
  name?: string;
  type?: string;
  lastModified?: number;
  chunkSize?: number;
  highWaterMark?: number;
  lowWaterMark?: number;
  acceptTimeoutMs?: number;
  resultTimeoutMs?: number;
  stallTimeoutMs?: number;
  signal?: AbortSignal;
  onProgress?: (progress: TransferProgress) => void;
}

export async function sendFileOverChannel(
  channel: DataChannelLike,
  file: Blob,
  options: SendFileOptions = {},
): Promise<SendTransferResult> {
  if (channel.readyState !== "open") {
    throw new Error("Gönderim başlatılamadı: veri kanalı açık değil.");
  }

  const fileLike = file as Partial<File>;
  const id = options.id ?? generateId();
  const name = options.name ?? fileLike.name ?? "dosya";
  const type = options.type ?? file.type ?? "";
  const lastModified = options.lastModified ?? fileLike.lastModified ?? Date.now();
  const chunkSize = options.chunkSize ?? CHUNK_SIZE;
  const highWaterMark = options.highWaterMark ?? HIGH_WATER_MARK;
  const lowWaterMark = options.lowWaterMark ?? LOW_WATER_MARK;
  const acceptTimeoutMs = options.acceptTimeoutMs ?? DEFAULT_ACCEPT_TIMEOUT_MS;
  const resultTimeoutMs = options.resultTimeoutMs ?? DEFAULT_RESULT_TIMEOUT_MS;
  const stallTimeoutMs = options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;

  let peerCancelled = false;
  let channelClosed = false;
  let waitingResolver: ((msg: ControlMessage) => void) | null = null;
  let waitingRejecter: ((err: Error) => void) | null = null;
  const bufferedMessages: ControlMessage[] = [];

  const onMessage = (event: MessageEvent) => {
    if (typeof event.data !== "string") {
      return;
    }
    let msg: ControlMessage;
    try {
      msg = decodeControlMessage(event.data);
    } catch {
      return;
    }
    if (msg.id !== id) {
      return;
    }
    if (msg.kind === "cancel") {
      peerCancelled = true;
    }
    if (waitingResolver) {
      const resolve = waitingResolver;
      waitingResolver = null;
      waitingRejecter = null;
      resolve(msg);
    } else {
      bufferedMessages.push(msg);
    }
  };

  const onClose = () => {
    channelClosed = true;
    if (waitingRejecter) {
      const reject = waitingRejecter;
      waitingResolver = null;
      waitingRejecter = null;
      reject(new Error("Bağlantı aktarım sırasında koptu."));
    }
  };

  const onError = () => {
    channelClosed = true;
    if (waitingRejecter) {
      const reject = waitingRejecter;
      waitingResolver = null;
      waitingRejecter = null;
      reject(new Error("Veri kanalında hata oluştu."));
    }
  };

  const waitNextControl = (
    timeoutMs: number,
    timeoutMessage: string,
  ): Promise<ControlMessage> => {
    const queued = bufferedMessages.shift();
    if (queued) {
      return Promise.resolve(queued);
    }
    if (channelClosed) {
      return Promise.reject(new Error("Bağlantı aktarım sırasında koptu."));
    }
    if (options.signal?.aborted) {
      return Promise.reject(new DOMException("Aktarım iptal edildi.", "AbortError"));
    }
    return new Promise<ControlMessage>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | null = null;

      const clearWait = () => {
        if (timer !== null) {
          clearTimeout(timer);
          timer = null;
        }
        options.signal?.removeEventListener("abort", onAbort);
        waitingResolver = null;
        waitingRejecter = null;
      };

      const onAbort = () => {
        clearWait();
        reject(new DOMException("Aktarım iptal edildi.", "AbortError"));
      };

      if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
        timer = setTimeout(() => {
          clearWait();
          if (channel.readyState === "open") {
            try {
              sendControl(channel, { kind: "cancel", id });
            } catch {
              // Kanal zaten kapanmış olabilir
            }
          }
          reject(new Error(timeoutMessage));
        }, timeoutMs);
      }

      options.signal?.addEventListener("abort", onAbort, { once: true });
      waitingResolver = (msg) => {
        clearWait();
        resolve(msg);
      };
      waitingRejecter = (err) => {
        clearWait();
        reject(err);
      };
    });
  };

  channel.addEventListener("message", onMessage);
  channel.addEventListener("close", onClose);
  channel.addEventListener("error", onError);

  const startedAtMs = performance.now();
  let transferredBytes = 0;

  try {
    sendControl(channel, {
      kind: "offer-file",
      id,
      name,
      size: file.size,
      type,
      lastModified,
    });

    const decision = await waitNextControl(
      acceptTimeoutMs,
      "Alıcı dosya teklifine zamanında yanıt vermedi.",
    );
    if (decision.kind === "reject") {
      return {
        id,
        status: "rejected",
        sha256: null,
        bytesTransferred: 0,
        durationMs: performance.now() - startedAtMs,
        bytesPerSecond: 0,
      };
    }
    if (decision.kind === "cancel") {
      return {
        id,
        status: "cancelled",
        sha256: null,
        bytesTransferred: 0,
        durationMs: performance.now() - startedAtMs,
        bytesPerSecond: 0,
      };
    }
    if (decision.kind !== "accept") {
      throw new Error(`Beklenmeyen yanıt mesajı: ${decision.kind}`);
    }

    const hasher = await createSha256Hasher();
    const transferStartMs = performance.now();
    const reportProgress = createProgressReporter(
      options.onProgress,
      file.size,
      transferStartMs,
    );
    reportProgress(0, true);

    for await (const chunk of chunkFile(file, {
      chunkSize,
      signal: options.signal,
    })) {
      if (peerCancelled) {
        return {
          id,
          status: "cancelled",
          sha256: null,
          bytesTransferred: transferredBytes,
          durationMs: performance.now() - transferStartMs,
          bytesPerSecond: 0,
        };
      }
      if (channelClosed || channel.readyState !== "open") {
        throw new Error("Bağlantı aktarım sırasında koptu.");
      }

      if (channel.bufferedAmount > highWaterMark) {
        await waitForBufferDrain(
          channel,
          lowWaterMark,
          options.signal,
          stallTimeoutMs,
        );
      }

      hasher.update(chunk);
      channel.send(toArrayBuffer(chunk));
      transferredBytes += chunk.byteLength;

      reportProgress(transferredBytes);
    }

    if (peerCancelled) {
      return {
        id,
        status: "cancelled",
        sha256: null,
        bytesTransferred: transferredBytes,
        durationMs: performance.now() - transferStartMs,
        bytesPerSecond: 0,
      };
    }

    const sha256 = hasher.digestHex();
    sendControl(channel, { kind: "file-end", id, sha256 });

    const finalMsg = await waitNextControl(
      resultTimeoutMs,
      "Alıcı doğrulama sonucunu zamanında göndermedi.",
    );
    const durationMs = Math.max(performance.now() - transferStartMs, 1);
    const bytesPerSecond = transferredBytes / (durationMs / 1000);

    if (finalMsg.kind === "cancel") {
      return {
        id,
        status: "cancelled",
        sha256,
        bytesTransferred: transferredBytes,
        durationMs,
        bytesPerSecond,
      };
    }
    if (finalMsg.kind !== "result") {
      throw new Error(`Beklenmeyen bitiş mesajı: ${finalMsg.kind}`);
    }

    return {
      id,
      status: finalMsg.ok ? "verified" : "corrupted",
      sha256,
      bytesTransferred: transferredBytes,
      durationMs,
      bytesPerSecond,
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      if (channel.readyState === "open") {
        try {
          sendControl(channel, { kind: "cancel", id });
        } catch {
          // Kanal zaten kapanmış olabilir
        }
      }
      return {
        id,
        status: "cancelled",
        sha256: null,
        bytesTransferred: transferredBytes,
        durationMs: performance.now() - startedAtMs,
        bytesPerSecond: 0,
      };
    }
    throw err;
  } finally {
    channel.removeEventListener("message", onMessage);
    channel.removeEventListener("close", onClose);
    channel.removeEventListener("error", onError);
  }
}

export interface ReceiveFileOptions {
  onOffer: (offer: OfferFileMessage) => Promise<FileSink | null>;
  onProgress?: (progress: TransferProgress) => void;
  offerDecisionTimeoutMs?: number;
  stallTimeoutMs?: number;
  signal?: AbortSignal;
}

function awaitOfferWithTimeout(
  onOffer: (offer: OfferFileMessage) => Promise<FileSink | null>,
  offer: OfferFileMessage,
  timeoutMs: number,
): Promise<FileSink | null> {
  if (!(timeoutMs > 0 && Number.isFinite(timeoutMs))) {
    return onOffer(offer);
  }

  return new Promise<FileSink | null>((resolve, reject) => {
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      resolve(null);
    }, timeoutMs);

    onOffer(offer).then(
      (chosenSink) => {
        clearTimeout(timer);
        if (timedOut) {
          void chosenSink?.abort().catch(() => undefined);
          return;
        }
        resolve(chosenSink);
      },
      (err: unknown) => {
        clearTimeout(timer);
        if (timedOut) {
          return;
        }
        reject(err);
      },
    );
  });
}

async function normalizeBinaryPayload(data: unknown): Promise<Uint8Array | null> {
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (typeof Blob !== "undefined" && data instanceof Blob) {
    const buffer = await data.arrayBuffer();
    return new Uint8Array(buffer);
  }
  return null;
}

export function receiveFileOverChannel(
  channel: DataChannelLike,
  options: ReceiveFileOptions,
): Promise<ReceiveTransferResult> {
  channel.binaryType = "arraybuffer";

  return new Promise<ReceiveTransferResult>((resolve, reject) => {
    let settled = false;
    let activeOffer: OfferFileMessage | null = null;
    let sink: FileSink | null = null;
    let hasher: StreamingHasher | null = null;
    let receivedBytes = 0;
    let transferStartMs = performance.now();
    let reportProgress: (transferredBytes: number, force?: boolean) => void = () =>
      undefined;
    let queue: Promise<void> = Promise.resolve();
    let stallTimer: ReturnType<typeof setTimeout> | null = null;
    const stallTimeoutMs = options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;

    const clearStallTimer = () => {
      if (stallTimer !== null) {
        clearTimeout(stallTimer);
        stallTimer = null;
      }
    };

    const armStallTimer = () => {
      clearStallTimer();
      if (!(stallTimeoutMs > 0 && Number.isFinite(stallTimeoutMs))) {
        return;
      }
      stallTimer = setTimeout(() => {
        stallTimer = null;
        if (!settled && activeOffer !== null) {
          finishReject(new TransferStallError());
        }
      }, stallTimeoutMs);
    };

    const cleanup = () => {
      clearStallTimer();
      channel.removeEventListener("message", onMessage);
      channel.removeEventListener("close", onClose);
      channel.removeEventListener("error", onError);
      options.signal?.removeEventListener("abort", onAbort);
    };

    const finishResolve = (result: ReceiveTransferResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const finishReject = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (activeOffer && channel.readyState === "open") {
        try {
          sendControl(channel, { kind: "cancel", id: activeOffer.id });
        } catch {
          // Kanal zaten kapanmış olabilir
        }
      }
      void sink?.abort().catch(() => undefined);
      reject(err);
    };

    const handleMessage = async (data: unknown): Promise<void> => {
      if (settled) return;

      if (typeof data === "string") {
        const msg = decodeControlMessage(data);

        if (msg.kind === "offer-file") {
          if (activeOffer !== null) {
            throw new Error("Zaten etkin bir dosya aktarımı var.");
          }
          const sanitizedOffer: OfferFileMessage = {
            ...msg,
            name: sanitizeFileName(msg.name),
          };
          activeOffer = sanitizedOffer;
          const offerTimeoutMs =
            options.offerDecisionTimeoutMs ?? DEFAULT_OFFER_DECISION_TIMEOUT_MS;
          const chosenSink = await awaitOfferWithTimeout(
            options.onOffer,
            sanitizedOffer,
            offerTimeoutMs,
          );
          if (settled) {
            await chosenSink?.abort();
            return;
          }
          if (chosenSink === null) {
            sendControl(channel, { kind: "reject", id: sanitizedOffer.id });
            finishResolve({
              id: sanitizedOffer.id,
              status: "rejected",
              metadata: {
                id: sanitizedOffer.id,
                name: sanitizedOffer.name,
                size: sanitizedOffer.size,
                type: sanitizedOffer.type,
                lastModified: sanitizedOffer.lastModified,
              },
              expectedSha256: null,
              actualSha256: null,
              bytesTransferred: 0,
              durationMs: 0,
              bytesPerSecond: 0,
            });
            return;
          }

          sink = chosenSink;
          hasher = await createSha256Hasher();
          transferStartMs = performance.now();
          reportProgress = createProgressReporter(
            options.onProgress,
            sanitizedOffer.size,
            transferStartMs,
          );
          sendControl(channel, { kind: "accept", id: sanitizedOffer.id });
          reportProgress(0, true);
          armStallTimer();
          return;
        }

        if (msg.kind === "cancel") {
          if (activeOffer && msg.id === activeOffer.id) {
            await sink?.abort();
            const durationMs = Math.max(performance.now() - transferStartMs, 1);
            finishResolve({
              id: activeOffer.id,
              status: "cancelled",
              metadata: {
                id: activeOffer.id,
                name: activeOffer.name,
                size: activeOffer.size,
                type: activeOffer.type,
                lastModified: activeOffer.lastModified,
              },
              expectedSha256: null,
              actualSha256: null,
              bytesTransferred: receivedBytes,
              durationMs,
              bytesPerSecond: 0,
            });
          }
          return;
        }

        if (msg.kind === "file-end") {
          if (!activeOffer || msg.id !== activeOffer.id || !sink || !hasher) {
            throw new Error("Beklenmeyen file-end mesajı alındı.");
          }

          if (receivedBytes !== activeOffer.size) {
            throw new Error(
              `Alınan dosya boyutu uyuşmuyor (${receivedBytes} / ${activeOffer.size} bayt).`,
            );
          }

          const actualSha256 = hasher.digestHex();
          const ok = actualSha256 === msg.sha256;

          if (ok) {
            await sink.close();
          } else {
            await sink.abort();
          }

          sendControl(channel, { kind: "result", id: activeOffer.id, ok });

          const durationMs = Math.max(performance.now() - transferStartMs, 1);
          const bytesPerSecond = receivedBytes / (durationMs / 1000);

          finishResolve({
            id: activeOffer.id,
            status: ok ? "verified" : "corrupted",
            metadata: {
              id: activeOffer.id,
              name: activeOffer.name,
              size: activeOffer.size,
              type: activeOffer.type,
              lastModified: activeOffer.lastModified,
            },
            expectedSha256: msg.sha256,
            actualSha256,
            bytesTransferred: receivedBytes,
            durationMs,
            bytesPerSecond,
          });
          return;
        }

        return;
      }

      // İkili parça (binary chunk)
      if (!activeOffer || !sink || !hasher) {
        throw new Error("Kabul edilmemiş aktarım için ikili veri alındı.");
      }

      const chunk = await normalizeBinaryPayload(data);
      if (!chunk) {
        throw new Error("Desteklenmeyen veri kanalı mesaj türü.");
      }

      if (receivedBytes + chunk.byteLength > activeOffer.size) {
        throw new Error(
          `Beklenenden fazla veri alındı (${receivedBytes + chunk.byteLength} > ${activeOffer.size} bayt).`,
        );
      }

      hasher.update(chunk);
      await sink.write(chunk);
      receivedBytes += chunk.byteLength;
      armStallTimer();
      reportProgress(receivedBytes);
    };

    const onMessage = (event: MessageEvent) => {
      queue = queue
        .then(() => handleMessage(event.data))
        .catch((err: unknown) => {
          const error =
            err instanceof Error ? err : new Error("Alıcı işleme hatası.");
          finishReject(error);
        });
    };

    const onClose = () => {
      if (!settled) {
        finishReject(new Error("Bağlantı aktarım tamamlanmadan koptu."));
      }
    };

    const onError = () => {
      if (!settled) {
        finishReject(new Error("Veri kanalında hata oluştu."));
      }
    };

    const onAbort = () => {
      if (settled) return;
      if (activeOffer && channel.readyState === "open") {
        try {
          sendControl(channel, { kind: "cancel", id: activeOffer.id });
        } catch {
          // Kanal zaten kapanmış olabilir
        }
      }
      void sink?.abort().catch(() => undefined);
      const durationMs = Math.max(performance.now() - transferStartMs, 1);
      finishResolve({
        id: activeOffer?.id ?? "",
        status: "cancelled",
        metadata: activeOffer
          ? {
              id: activeOffer.id,
              name: activeOffer.name,
              size: activeOffer.size,
              type: activeOffer.type,
              lastModified: activeOffer.lastModified,
            }
          : null,
        expectedSha256: null,
        actualSha256: null,
        bytesTransferred: receivedBytes,
        durationMs,
        bytesPerSecond: 0,
      });
    };

    channel.addEventListener("message", onMessage);
    channel.addEventListener("close", onClose);
    channel.addEventListener("error", onError);
    options.signal?.addEventListener("abort", onAbort, { once: true });

    if (options.signal?.aborted) {
      onAbort();
    }
  });
}


export interface ReceiverOptions {
  onOffer: (offer: OfferFileMessage) => Promise<FileSink | null>;
  onProgress?: (offerId: string, progress: TransferProgress) => void;
  onResult?: (result: ReceiveTransferResult) => void;
  onError?: (error: Error) => void;
  onChannelClose?: (hadActiveTransfer: boolean) => void;
  offerDecisionTimeoutMs?: number;
  stallTimeoutMs?: number;
}

export interface PersistentReceiver {
  cancelCurrent(): void;
  dispose(): void;
}

export function createReceiver(
  channel: DataChannelLike,
  options: ReceiverOptions,
): PersistentReceiver {
  channel.binaryType = "arraybuffer";

  let disposed = false;
  let activeOffer: OfferFileMessage | null = null;
  let sink: FileSink | null = null;
  let hasher: StreamingHasher | null = null;
  let receivedBytes = 0;
  let transferStartMs = performance.now();
  let reportProgress: (transferredBytes: number, force?: boolean) => void = () =>
    undefined;
  let cancelledOfferId: string | null = null;
  let queue: Promise<void> = Promise.resolve();
  let stallTimer: ReturnType<typeof setTimeout> | null = null;
  const stallTimeoutMs = options.stallTimeoutMs ?? DEFAULT_STALL_TIMEOUT_MS;

  const clearStallTimer = () => {
    if (stallTimer !== null) {
      clearTimeout(stallTimer);
      stallTimer = null;
    }
  };

  const resetActive = () => {
    clearStallTimer();
    activeOffer = null;
    sink = null;
    hasher = null;
    receivedBytes = 0;
    reportProgress = () => undefined;
  };

  const armStallTimer = () => {
    clearStallTimer();
    if (!(stallTimeoutMs > 0 && Number.isFinite(stallTimeoutMs))) {
      return;
    }
    stallTimer = setTimeout(() => {
      stallTimer = null;
      if (disposed || !activeOffer) return;
      const offer = activeOffer;
      const currentSink = sink;
      cancelledOfferId = offer.id;
      resetActive();
      if (channel.readyState === "open") {
        try {
          sendControl(channel, { kind: "cancel", id: offer.id });
        } catch {
          // Kanal kapanmış olabilir
        }
      }
      void currentSink?.abort().catch(() => undefined);
      options.onError?.(new TransferStallError());
    }, stallTimeoutMs);
  };

  const buildMeta = (offer: OfferFileMessage): FileMetadata => ({
    id: offer.id,
    name: offer.name,
    size: offer.size,
    type: offer.type,
    lastModified: offer.lastModified,
  });

  const handleMessage = async (data: unknown): Promise<void> => {
    if (disposed) return;

    if (typeof data === "string") {
      const msg = decodeControlMessage(data);

      if (msg.kind === "offer-file") {
        if (activeOffer !== null) {
          throw new Error("Zaten etkin bir dosya aktarımı var.");
        }
        cancelledOfferId = null;
        const sanitizedOffer: OfferFileMessage = {
          ...msg,
          name: sanitizeFileName(msg.name),
        };
        activeOffer = sanitizedOffer;

        const offerTimeoutMs =
          options.offerDecisionTimeoutMs ?? DEFAULT_OFFER_DECISION_TIMEOUT_MS;
        const chosenSink = await awaitOfferWithTimeout(
          options.onOffer,
          sanitizedOffer,
          offerTimeoutMs,
        );

        // Kullanıcı bekleme sırasında iptal ettiyse veya alıcı kapatıldıysa
        if (disposed || activeOffer?.id !== sanitizedOffer.id) {
          await chosenSink?.abort();
          return;
        }

        if (chosenSink === null) {
          if (channel.readyState === "open") {
            sendControl(channel, { kind: "reject", id: sanitizedOffer.id });
          }
          const metadata = buildMeta(sanitizedOffer);
          resetActive();
          options.onResult?.({
            id: sanitizedOffer.id,
            status: "rejected",
            metadata,
            expectedSha256: null,
            actualSha256: null,
            bytesTransferred: 0,
            durationMs: 0,
            bytesPerSecond: 0,
          });
          return;
        }

        sink = chosenSink;
        hasher = await createSha256Hasher();
        transferStartMs = performance.now();
        reportProgress = createProgressReporter(
          options.onProgress
            ? (progress) => options.onProgress?.(sanitizedOffer.id, progress)
            : undefined,
          sanitizedOffer.size,
          transferStartMs,
        );
        sendControl(channel, { kind: "accept", id: sanitizedOffer.id });
        reportProgress(0, true);
        armStallTimer();
        return;
      }

      if (msg.kind === "cancel") {
        if (activeOffer && msg.id === activeOffer.id) {
          const offer = activeOffer;
          const currentSink = sink;
          const bytes = receivedBytes;
          const durationMs = Math.max(performance.now() - transferStartMs, 1);
          resetActive();
          await currentSink?.abort();
          options.onResult?.({
            id: offer.id,
            status: "cancelled",
            metadata: buildMeta(offer),
            expectedSha256: null,
            actualSha256: null,
            bytesTransferred: bytes,
            durationMs,
            bytesPerSecond: 0,
          });
        }
        return;
      }

      if (msg.kind === "file-end") {
        if (cancelledOfferId === msg.id) {
          return;
        }
        if (!activeOffer || msg.id !== activeOffer.id || !sink || !hasher) {
          throw new Error("Beklenmeyen file-end mesajı alındı.");
        }

        if (receivedBytes !== activeOffer.size) {
          throw new Error(
            `Alınan dosya boyutu uyuşmuyor (${receivedBytes} / ${activeOffer.size} bayt).`,
          );
        }

        const offer = activeOffer;
        const currentSink = sink;
        const actualSha256 = hasher.digestHex();
        const ok = actualSha256 === msg.sha256;
        const bytes = receivedBytes;
        const durationMs = Math.max(performance.now() - transferStartMs, 1);
        const bytesPerSecond = bytes / (durationMs / 1000);

        if (ok) {
          await currentSink.close();
        } else {
          await currentSink.abort();
        }

        sendControl(channel, { kind: "result", id: offer.id, ok });
        resetActive();

        options.onResult?.({
          id: offer.id,
          status: ok ? "verified" : "corrupted",
          metadata: buildMeta(offer),
          expectedSha256: msg.sha256,
          actualSha256,
          bytesTransferred: bytes,
          durationMs,
          bytesPerSecond,
        });
        return;
      }

      return;
    }

    // Yerel iptal sonrası yolda kalmış ikili parçaları yok say
    if (cancelledOfferId !== null && activeOffer === null) {
      return;
    }

    if (!activeOffer || !sink || !hasher) {
      throw new Error("Kabul edilmemiş aktarım için ikili veri alındı.");
    }

    const chunk = await normalizeBinaryPayload(data);
    if (!chunk) {
      throw new Error("Desteklenmeyen veri kanalı mesaj türü.");
    }

    if (receivedBytes + chunk.byteLength > activeOffer.size) {
      throw new Error(
        `Beklenenden fazla veri alındı (${receivedBytes + chunk.byteLength} > ${activeOffer.size} bayt).`,
      );
    }

    hasher.update(chunk);
    await sink.write(chunk);
    receivedBytes += chunk.byteLength;
    armStallTimer();
    reportProgress(receivedBytes);
  };

  const onMessage = (event: MessageEvent) => {
    queue = queue
      .then(() => handleMessage(event.data))
      .catch((err: unknown) => {
        if (disposed) return;
        const error =
          err instanceof Error ? err : new Error("Alıcı işleme hatası.");
        if (activeOffer && channel.readyState === "open") {
          try {
            sendControl(channel, { kind: "cancel", id: activeOffer.id });
          } catch {
            // Kanal kapanmış olabilir
          }
        }
        const currentSink = sink;
        resetActive();
        void currentSink?.abort().catch(() => undefined);
        options.onError?.(error);
      });
  };

  const cleanupListeners = () => {
    channel.removeEventListener("message", onMessage);
    channel.removeEventListener("close", onClose);
    channel.removeEventListener("error", onError);
  };

  const onClose = () => {
    if (disposed) return;
    const hadActive = activeOffer !== null;
    const currentSink = sink;
    resetActive();
    disposed = true;
    cleanupListeners();
    void currentSink?.abort().catch(() => undefined);
    if (hadActive) {
      options.onError?.(new Error("Bağlantı aktarım tamamlanmadan koptu."));
    }
    options.onChannelClose?.(hadActive);
  };

  const onError = () => {
    if (disposed) return;
    const currentSink = sink;
    resetActive();
    void currentSink?.abort().catch(() => undefined);
    options.onError?.(new Error("Veri kanalında hata oluştu."));
  };

  channel.addEventListener("message", onMessage);
  channel.addEventListener("close", onClose);
  channel.addEventListener("error", onError);

  return {
    cancelCurrent() {
      if (disposed || !activeOffer) return;
      const offer = activeOffer;
      const currentSink = sink;
      const bytes = receivedBytes;
      const durationMs = Math.max(performance.now() - transferStartMs, 1);
      cancelledOfferId = offer.id;
      resetActive();
      if (channel.readyState === "open") {
        try {
          sendControl(channel, { kind: "cancel", id: offer.id });
        } catch {
          // Kanal kapanmış olabilir
        }
      }
      void currentSink?.abort().catch(() => undefined);
      options.onResult?.({
        id: offer.id,
        status: "cancelled",
        metadata: buildMeta(offer),
        expectedSha256: null,
        actualSha256: null,
        bytesTransferred: bytes,
        durationMs,
        bytesPerSecond: 0,
      });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      cleanupListeners();
      const currentSink = sink;
      resetActive();
      void currentSink?.abort().catch(() => undefined);
    },
  };
}
