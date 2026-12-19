import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getFileKind,
  MEMORY_SINK_WARNING_TEXT,
  MEMORY_WARNING_BYTES,
  shouldWarnMemoryMode,
} from "./format";
import { encodeControlMessage } from "./protocol";
import {
  createReceiver,
  DEFAULT_STALL_TIMEOUT_MS,
  MemorySink,
  receiveFileOverChannel,
  STALL_DISCONNECT_ERROR_MESSAGE,
  TransferStallError,
  type DataChannelLike,
  type FileSink,
} from "./transfer";

afterEach(() => {
  vi.useRealTimers();
});

class FakeChannel implements DataChannelLike {
  readyState: RTCDataChannelState = "open";
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  binaryType: BinaryType = "arraybuffer";
  readonly sent: string[] = [];
  private message = new Set<(ev: MessageEvent) => void>();
  private close_ = new Set<() => void>();
  private error_ = new Set<(ev: Event) => void>();

  send(data: string | ArrayBuffer): void {
    if (typeof data === "string") this.sent.push(data);
  }
  addEventListener(type: string, listener: unknown): void {
    if (type === "message") this.message.add(listener as (ev: MessageEvent) => void);
    else if (type === "close") this.close_.add(listener as () => void);
    else if (type === "error") this.error_.add(listener as (ev: Event) => void);
  }
  removeEventListener(type: string, listener: unknown): void {
    if (type === "message") this.message.delete(listener as (ev: MessageEvent) => void);
    else if (type === "close") this.close_.delete(listener as () => void);
    else if (type === "error") this.error_.delete(listener as (ev: Event) => void);
  }
  deliver(data: string | ArrayBuffer): void {
    for (const l of this.message) l({ data } as MessageEvent);
  }
  drop(): void {
    this.readyState = "closed";
    for (const l of this.close_) l();
  }
}

const tick = () => new Promise((r) => setTimeout(r, 10));

function offerMsg(id: string, size: number): string {
  return encodeControlMessage({
    kind: "offer-file",
    id,
    name: "a.bin",
    size,
    type: "",
    lastModified: 0,
  });
}

class SpySink implements FileSink {
  aborted = 0;
  closed = 0;
  async write(): Promise<void> {}
  async close(): Promise<void> {
    this.closed++;
  }
  async abort(): Promise<void> {
    this.aborted++;
  }
}

describe("büyük dosya bellek uyarısı", () => {
  it("MemorySink modunda 200 MiB üzeri teklifte uyarı verir", () => {
    expect(shouldWarnMemoryMode(MEMORY_WARNING_BYTES + 1, true)).toBe(true);
    expect(shouldWarnMemoryMode(MEMORY_WARNING_BYTES, true)).toBe(false);
    expect(shouldWarnMemoryMode(1024, true)).toBe(false);
  });

  it("diske akış (SaveFilePicker) modunda uyarı vermez", () => {
    expect(shouldWarnMemoryMode(5 * 1024 ** 3, false)).toBe(false);
  });

  it("uyarı metni kullanıcıya sekme kapanma riskini söyler", () => {
    expect(MEMORY_SINK_WARNING_TEXT).toContain("bellekte tutar");
    expect(MEMORY_SINK_WARNING_TEXT).toContain("sekme kapanabilir");
  });
});

describe("dosya türü ikonları", () => {
  it("uzantıya göre tür belirler", () => {
    expect(getFileKind("foto.HEIC")).toBe("image");
    expect(getFileKind("a.mp4")).toBe("video");
    expect(getFileKind("a.flac")).toBe("audio");
    expect(getFileKind("a.pdf")).toBe("document");
    expect(getFileKind("a.tar.gz")).toBe("archive");
    expect(getFileKind("uzantisiz")).toBe("generic");
    expect(getFileKind("a.xyz")).toBe("generic");
  });
});

describe("yarım kalan aktarım temizliği", () => {
  async function startTransfer(sink: FileSink) {
    const channel = new FakeChannel();
    const onError = vi.fn();
    const onChannelClose = vi.fn();
    const receiver = createReceiver(channel, {
      onOffer: async () => sink,
      onError,
      onChannelClose,
    });
    channel.deliver(offerMsg("t1", 100));
    await tick();
    channel.deliver(new Uint8Array(10).buffer);
    await tick();
    return { channel, receiver, onError, onChannelClose };
  }

  it("aktarım ortasında bağlantı koparsa sink abort edilir", async () => {
    const sink = new SpySink();
    const { channel, onError, onChannelClose } = await startTransfer(sink);
    channel.drop();
    await tick();
    expect(sink.aborted).toBe(1);
    expect(sink.closed).toBe(0);
    expect(onError).toHaveBeenCalledOnce();
    expect(onChannelClose).toHaveBeenCalledWith(true);
  });

  it("alıcı iptal ederse sink abort edilir", async () => {
    const sink = new SpySink();
    const { receiver, channel } = await startTransfer(sink);
    receiver.cancelCurrent();
    await tick();
    expect(sink.aborted).toBe(1);
    expect(channel.sent.some((m) => m.includes("cancel"))).toBe(true);
  });

  it("alıcı dispose edilirse (sayfadan çıkış) sink abort edilir", async () => {
    const sink = new SpySink();
    const { receiver } = await startTransfer(sink);
    receiver.dispose();
    await tick();
    expect(sink.aborted).toBe(1);
  });

  it("MemorySink abort sonrası bellek tamponlarını boşaltır ve yazmayı reddeder", async () => {
    const sink = new MemorySink();
    await sink.write(new Uint8Array(1024));
    await sink.abort();
    expect(sink.isAborted).toBe(true);
    expect(sink.toUint8Array().byteLength).toBe(0);
    await expect(sink.write(new Uint8Array(1))).rejects.toThrow();
  });
});

describe("aktarım duraksama zaman aşımı (stall timeout)", () => {
  it("aktif aktarımda 12 sn yeni veri gelmezse sink abort edilir ve Bağlantı kesildi hatası verilir", async () => {
    vi.useFakeTimers();
    const channel = new FakeChannel();
    const sink = new SpySink();
    const onError = vi.fn();

    const receiver = createReceiver(channel, {
      onOffer: async () => sink,
      onError,
    });

    channel.deliver(offerMsg("stall-1", 1024));
    await vi.advanceTimersByTimeAsync(0);
    channel.deliver(new Uint8Array(64).buffer);
    await vi.advanceTimersByTimeAsync(0);

    // 11.9 sn boyunca hata verilmemeli
    await vi.advanceTimersByTimeAsync(DEFAULT_STALL_TIMEOUT_MS - 100);
    expect(onError).not.toHaveBeenCalled();
    expect(sink.aborted).toBe(0);

    // 12 sn dolunca duraksama tetiklenmeli
    await vi.advanceTimersByTimeAsync(100);
    expect(sink.aborted).toBe(1);
    expect(sink.closed).toBe(0);
    expect(onError).toHaveBeenCalledOnce();
    const err = onError.mock.calls[0]?.[0];
    expect(err).toBeInstanceOf(TransferStallError);
    expect((err as Error).message).toBe(STALL_DISCONNECT_ERROR_MESSAGE);
    expect((err as Error).message).toContain("Bağlantı kesildi");
    expect(channel.sent.some((m) => m.includes('"kind":"cancel"'))).toBe(true);

    receiver.dispose();
  });

  it("yeni veri parçası geldikçe duraksama sayacı sıfırlanır", async () => {
    vi.useFakeTimers();
    const channel = new FakeChannel();
    const sink = new MemorySink();
    const onError = vi.fn();

    const receiver = createReceiver(channel, {
      stallTimeoutMs: 5_000,
      onOffer: async () => sink,
      onError,
    });

    channel.deliver(offerMsg("stall-reset", 100));
    await vi.advanceTimersByTimeAsync(0);

    // Her 4 sn'de bir parça gelsin -> zaman aşımı olmamalı
    await vi.advanceTimersByTimeAsync(4_000);
    channel.deliver(new Uint8Array(25).buffer);
    await vi.advanceTimersByTimeAsync(4_000);
    channel.deliver(new Uint8Array(25).buffer);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(onError).not.toHaveBeenCalled();
    expect(sink.isAborted).toBe(false);

    // Sonrasında 5 sn boyunca veri gelmezse duraksama tetiklenip MemorySink temizlenmeli
    await vi.advanceTimersByTimeAsync(1_000);
    expect(onError).toHaveBeenCalledOnce();
    expect(sink.isAborted).toBe(true);
    expect(sink.toUint8Array().byteLength).toBe(0);

    receiver.dispose();
  });

  it("receiveFileOverChannel duraksama zaman aşımında sink'i abort eder ve reddeder", async () => {
    vi.useFakeTimers();
    const channel = new FakeChannel();
    const sink = new MemorySink();

    const promise = receiveFileOverChannel(channel, {
      stallTimeoutMs: 3_000,
      onOffer: async () => sink,
    });
    const assertion = expect(promise).rejects.toThrow(TransferStallError);

    channel.deliver(offerMsg("oneshot-stall", 512));
    await vi.advanceTimersByTimeAsync(0);
    channel.deliver(new Uint8Array(32).buffer);
    await vi.advanceTimersByTimeAsync(3_000);

    await assertion;
    expect(sink.isAborted).toBe(true);
    expect(sink.toUint8Array().byteLength).toBe(0);
  });
});
