import { describe, expect, it, vi } from "vitest";
import {
  getFileKind,
  MEMORY_SINK_WARNING_TEXT,
  MEMORY_WARNING_BYTES,
  shouldWarnMemoryMode,
} from "./format";
import { encodeControlMessage } from "./protocol";
import { createReceiver, MemorySink, type DataChannelLike, type FileSink } from "./transfer";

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
