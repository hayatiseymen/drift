import { afterEach, describe, expect, it, vi } from "vitest";
import { CHUNK_SIZE, encodeControlMessage } from "./protocol";
import {
  createReceiver,
  MemorySink,
  receiveFileOverChannel,
  sanitizeFileName,
  SaveFilePickerSink,
  sendFileOverChannel,
  type DataChannelLike,
  type FileSink,
  type ReceiveTransferResult,
  type TransferProgress,
} from "./transfer";

class MockDataChannel implements DataChannelLike {
  readyState: RTCDataChannelState = "open";
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  binaryType: BinaryType = "arraybuffer";
  peer: MockDataChannel | null = null;
  corruptNextBinary = false;
  simulateBackpressure = false;
  backpressureHits = 0;

  private messageListeners = new Set<(ev: MessageEvent) => void>();
  private lowListeners = new Set<() => void>();
  private closeListeners = new Set<() => void>();
  private errorListeners = new Set<(ev: Event) => void>();

  send(data: string | ArrayBuffer): void {
    if (this.readyState !== "open") {
      throw new Error("Channel not open");
    }

    let payload: string | ArrayBuffer = data;
    if (payload instanceof ArrayBuffer) {
      const copy = new Uint8Array(payload.byteLength);
      copy.set(new Uint8Array(payload));
      if (this.corruptNextBinary && copy.byteLength > 0) {
        copy[0] = (copy[0]! + 1) % 256;
        this.corruptNextBinary = false;
      }
      payload = copy.buffer;

      if (this.simulateBackpressure) {
        this.bufferedAmount += copy.byteLength;
        queueMicrotask(() => {
          this.bufferedAmount = Math.max(0, this.bufferedAmount - copy.byteLength);
          if (this.bufferedAmount <= this.bufferedAmountLowThreshold) {
            this.backpressureHits++;
            for (const listener of this.lowListeners) {
              listener();
            }
          }
        });
      }
    }

    const peer = this.peer;
    if (!peer || peer.readyState !== "open") {
      return;
    }

    queueMicrotask(() => {
      if (peer.readyState !== "open") return;
      const event = { data: payload } as MessageEvent;
      for (const listener of peer.messageListeners) {
        listener(event);
      }
    });
  }

  close(): void {
    if (this.readyState === "closed") return;
    this.readyState = "closed";
    for (const listener of this.closeListeners) {
      listener();
    }
    if (this.peer && this.peer.readyState !== "closed") {
      this.peer.close();
    }
  }

  addEventListener(type: "message", listener: (ev: MessageEvent) => void): void;
  addEventListener(type: "bufferedamountlow", listener: () => void): void;
  addEventListener(type: "close", listener: () => void): void;
  addEventListener(type: "error", listener: (ev: Event) => void): void;
  addEventListener(
    type: string,
    listener: ((ev: MessageEvent) => void) | (() => void) | ((ev: Event) => void),
  ): void {
    if (type === "message") {
      this.messageListeners.add(listener as (ev: MessageEvent) => void);
    } else if (type === "bufferedamountlow") {
      this.lowListeners.add(listener as () => void);
    } else if (type === "close") {
      this.closeListeners.add(listener as () => void);
    } else if (type === "error") {
      this.errorListeners.add(listener as (ev: Event) => void);
    }
  }

  removeEventListener(type: "message", listener: (ev: MessageEvent) => void): void;
  removeEventListener(type: "bufferedamountlow", listener: () => void): void;
  removeEventListener(type: "close", listener: () => void): void;
  removeEventListener(type: "error", listener: (ev: Event) => void): void;
  removeEventListener(
    type: string,
    listener: ((ev: MessageEvent) => void) | (() => void) | ((ev: Event) => void),
  ): void {
    if (type === "message") {
      this.messageListeners.delete(listener as (ev: MessageEvent) => void);
    } else if (type === "bufferedamountlow") {
      this.lowListeners.delete(listener as () => void);
    } else if (type === "close") {
      this.closeListeners.delete(listener as () => void);
    } else if (type === "error") {
      this.errorListeners.delete(listener as (ev: Event) => void);
    }
  }
}

function createConnectedChannels(): [MockDataChannel, MockDataChannel] {
  const a = new MockDataChannel();
  const b = new MockDataChannel();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

describe("transfer", () => {
  it("transfers a file end-to-end and verifies identical SHA-256", async () => {
    const [senderCh, receiverCh] = createConnectedChannels();
    const size = CHUNK_SIZE * 4 + 1234;
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i++) {
      bytes[i] = (i * 31) % 256;
    }
    const file = new Blob([bytes], { type: "application/octet-stream" });
    const sink = new MemorySink();
    const progressUpdates: TransferProgress[] = [];

    const receivePromise = receiveFileOverChannel(receiverCh, {
      onOffer: async () => sink,
    });
    const sendPromise = sendFileOverChannel(senderCh, file, {
      name: "test.bin",
      onProgress: (p) => progressUpdates.push(p),
    });

    const [sendResult, receiveResult] = await Promise.all([
      sendPromise,
      receivePromise,
    ]);

    expect(sendResult.status).toBe("verified");
    expect(receiveResult.status).toBe("verified");
    expect(sendResult.sha256).toBeTruthy();
    expect(receiveResult.actualSha256).toBe(sendResult.sha256);
    expect(receiveResult.expectedSha256).toBe(sendResult.sha256);
    expect(sink.isClosed).toBe(true);
    expect(sink.toUint8Array()).toEqual(bytes);
    expect(progressUpdates.length).toBeGreaterThan(1);
    expect(progressUpdates[progressUpdates.length - 1]?.percent).toBe(100);
  });

  it("handles receiver rejection cleanly", async () => {
    const [senderCh, receiverCh] = createConnectedChannels();
    const file = new Blob([new Uint8Array([1, 2, 3, 4])]);

    const receivePromise = receiveFileOverChannel(receiverCh, {
      onOffer: async () => null,
    });
    const sendPromise = sendFileOverChannel(senderCh, file, { name: "reject.bin" });

    const [sendResult, receiveResult] = await Promise.all([
      sendPromise,
      receivePromise,
    ]);

    expect(sendResult.status).toBe("rejected");
    expect(receiveResult.status).toBe("rejected");
    expect(sendResult.bytesTransferred).toBe(0);
  });

  it("detects corruption when a byte is altered in transit", async () => {
    const [senderCh, receiverCh] = createConnectedChannels();
    senderCh.corruptNextBinary = true;

    const bytes = new Uint8Array(CHUNK_SIZE + 100);
    bytes.fill(42);
    const file = new Blob([bytes]);
    const sink = new MemorySink();

    const receivePromise = receiveFileOverChannel(receiverCh, {
      onOffer: async () => sink,
    });
    const sendPromise = sendFileOverChannel(senderCh, file, { name: "corrupt.bin" });

    const [sendResult, receiveResult] = await Promise.all([
      sendPromise,
      receivePromise,
    ]);

    expect(sendResult.status).toBe("corrupted");
    expect(receiveResult.status).toBe("corrupted");
    expect(receiveResult.actualSha256).not.toBe(receiveResult.expectedSha256);
    expect(sink.isAborted).toBe(true);
  });

  it("pauses and resumes via backpressure when bufferedAmount exceeds highWaterMark", async () => {
    const [senderCh, receiverCh] = createConnectedChannels();
    senderCh.simulateBackpressure = true;

    const bytes = new Uint8Array(CHUNK_SIZE * 6);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = i % 256;
    }
    const file = new Blob([bytes]);
    const sink = new MemorySink();

    const receivePromise = receiveFileOverChannel(receiverCh, {
      onOffer: async () => sink,
    });
    const sendPromise = sendFileOverChannel(senderCh, file, {
      name: "backpressure.bin",
      highWaterMark: CHUNK_SIZE,
      lowWaterMark: CHUNK_SIZE / 2,
    });

    const [sendResult, receiveResult] = await Promise.all([
      sendPromise,
      receivePromise,
    ]);

    expect(sendResult.status).toBe("verified");
    expect(receiveResult.status).toBe("verified");
    expect(senderCh.backpressureHits).toBeGreaterThan(0);
    expect(sink.toUint8Array()).toEqual(bytes);
  });

  it("handles empty (0-byte) files", async () => {
    const [senderCh, receiverCh] = createConnectedChannels();
    const file = new Blob([]);
    const sink = new MemorySink();

    const receivePromise = receiveFileOverChannel(receiverCh, {
      onOffer: async () => sink,
    });
    const sendPromise = sendFileOverChannel(senderCh, file, { name: "empty.txt" });

    const [sendResult, receiveResult] = await Promise.all([
      sendPromise,
      receivePromise,
    ]);

    expect(sendResult.status).toBe("verified");
    expect(receiveResult.status).toBe("verified");
    expect(sendResult.sha256).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
    expect(sink.toUint8Array().byteLength).toBe(0);
  });

  it("rejects with a clear error when channel closes mid-transfer", async () => {
    const [senderCh, receiverCh] = createConnectedChannels();
    const receivePromise = receiveFileOverChannel(receiverCh, {
      onOffer: async () => new MemorySink(),
    });

    senderCh.send(
      encodeControlMessage({
        kind: "offer-file",
        id: "drop-1",
        name: "drop.bin",
        size: 1000,
        type: "",
        lastModified: 0,
      }),
    );

    await new Promise((r) => setTimeout(r, 10));
    senderCh.close();

    await expect(receivePromise).rejects.toThrow(/koptu/i);
  });

  it("sends cancel to sender when receiver fails so sender does not hang", async () => {
    const [senderCh, receiverCh] = createConnectedChannels();
    const failingSink: FileSink = {
      write: async () => {
        throw new Error("Disk dolu");
      },
      close: async () => undefined,
      abort: async () => undefined,
    };

    const bytes = new Uint8Array(CHUNK_SIZE * 2);
    bytes.fill(7);
    const file = new Blob([bytes]);

    const receivePromise = receiveFileOverChannel(receiverCh, {
      onOffer: async () => failingSink,
    });
    const sendPromise = sendFileOverChannel(senderCh, file, { name: "fail.bin" });

    const [sendResult] = await Promise.all([
      sendPromise,
      expect(receivePromise).rejects.toThrow(/Disk dolu/),
    ]);

    expect(sendResult.status).toBe("cancelled");
  });

  it("sends cancel to sender when onOffer throws", async () => {
    const [senderCh, receiverCh] = createConnectedChannels();
    const file = new Blob([new Uint8Array([1, 2, 3])]);

    const receivePromise = receiveFileOverChannel(receiverCh, {
      onOffer: async () => {
        throw new Error("SecurityError: picker blocked");
      },
    });
    const sendPromise = sendFileOverChannel(senderCh, file, { name: "blocked.bin" });

    const [sendResult] = await Promise.all([
      sendPromise,
      expect(receivePromise).rejects.toThrow(/SecurityError/),
    ]);

    expect(sendResult.status).toBe("cancelled");
  });

  it("aborts transfer when received bytes exceed offer.size", async () => {
    const [senderCh, receiverCh] = createConnectedChannels();
    const sink = new MemorySink();
    const receivedControls: string[] = [];

    senderCh.addEventListener("message", (ev) => {
      if (typeof ev.data === "string") {
        receivedControls.push(ev.data);
      }
    });

    const receivePromise = receiveFileOverChannel(receiverCh, {
      onOffer: async () => sink,
    });

    senderCh.send(
      encodeControlMessage({
        kind: "offer-file",
        id: "oversize-1",
        name: "small.bin",
        size: 10,
        type: "",
        lastModified: 0,
      }),
    );

    await new Promise((r) => setTimeout(r, 10));
    senderCh.send(new Uint8Array(16).buffer);

    await expect(receivePromise).rejects.toThrow(/fazla veri/i);
    expect(sink.isAborted).toBe(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(receivedControls.some((m) => m.includes('"kind":"cancel"'))).toBe(true);
  });

  it("aborts transfer when file-end arrives with fewer bytes than offer.size", async () => {
    const [senderCh, receiverCh] = createConnectedChannels();
    const sink = new MemorySink();
    const receivedControls: string[] = [];

    senderCh.addEventListener("message", (ev) => {
      if (typeof ev.data === "string") {
        receivedControls.push(ev.data);
      }
    });

    const receivePromise = receiveFileOverChannel(receiverCh, {
      onOffer: async () => sink,
    });

    senderCh.send(
      encodeControlMessage({
        kind: "offer-file",
        id: "undersize-1",
        name: "short.bin",
        size: 100,
        type: "",
        lastModified: 0,
      }),
    );

    await new Promise((r) => setTimeout(r, 10));
    senderCh.send(new Uint8Array(20).buffer);
    senderCh.send(
      encodeControlMessage({
        kind: "file-end",
        id: "undersize-1",
        sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
      }),
    );

    await expect(receivePromise).rejects.toThrow(/boyutu uyuşmuyor/i);
    expect(sink.isAborted).toBe(true);
    await new Promise((r) => setTimeout(r, 10));
    expect(receivedControls.some((m) => m.includes('"kind":"cancel"'))).toBe(true);
  });

  it("sanitizes unsafe file names in sanitizeFileName and onOffer", async () => {
    expect(sanitizeFileName("../../etc/passwd")).toBe("passwd");
    expect(sanitizeFileName("C:\\Users\\test\\rapor:2026*?.pdf")).toBe(
      "rapor_2026__.pdf",
    );
    expect(sanitizeFileName("foo\u0000bar.txt")).toBe("foobar.txt");
    expect(sanitizeFileName("///..///")).toBe("dosya");
    expect(sanitizeFileName("   ...   ")).toBe("dosya");
    expect(sanitizeFileName("türkçe fotoğraf (1).heic")).toBe(
      "türkçe fotoğraf (1).heic",
    );

    const [senderCh, receiverCh] = createConnectedChannels();
    const file = new Blob([new Uint8Array([9, 8, 7])]);
    const sink = new MemorySink();
    let offeredName = "";

    const receivePromise = receiveFileOverChannel(receiverCh, {
      onOffer: async (offer) => {
        offeredName = offer.name;
        return sink;
      },
    });
    const sendPromise = sendFileOverChannel(senderCh, file, {
      name: "../../gizli/dosya:adi?.bin",
    });

    const [, receiveResult] = await Promise.all([sendPromise, receivePromise]);

    expect(offeredName).toBe("dosya_adi_.bin");
    expect(receiveResult.metadata?.name).toBe("dosya_adi_.bin");
  });

  it("allows abort() to run on SaveFilePickerSink when close() fails", async () => {
    const abortMock = vi.fn(async () => undefined);
    const closeMock = vi.fn(async () => {
      throw new Error("Disk yazma hatası");
    });
    const writeMock = vi.fn(async () => undefined);

    const originalWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      value: {
        showSaveFilePicker: async () => ({
          createWritable: async () => ({
            write: writeMock,
            close: closeMock,
            abort: abortMock,
          }),
        }),
      },
      configurable: true,
    });

    try {
      const sink = await SaveFilePickerSink.create({ name: "test.bin" });
      await sink.write(new Uint8Array([1, 2, 3]));
      await expect(sink.close()).rejects.toThrow(/Disk yazma hatası/);
      await sink.abort();
      expect(abortMock).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
      });
    }
  });

  it("clears internal chunks after MemorySink.toBlob()", async () => {
    const sink = new MemorySink();
    await sink.write(new Uint8Array([10, 20, 30]));
    await sink.write(new Uint8Array([40, 50]));
    await sink.close();

    const blob = sink.toBlob("application/octet-stream");
    expect(blob.size).toBe(5);
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(
      new Uint8Array([10, 20, 30, 40, 50]),
    );
    expect(sink.toUint8Array().byteLength).toBe(0);
  });

  it("throttles onProgress callbacks to at most once every 100 ms", async () => {
    const [senderCh, receiverCh] = createConnectedChannels();
    const bytes = new Uint8Array(CHUNK_SIZE * 20);
    bytes.fill(1);
    const file = new Blob([bytes]);
    const sink = new MemorySink();

    let fakeNow = 1000;
    const nowSpy = vi.spyOn(performance, "now").mockImplementation(() => {
      fakeNow += 10; // Her çağrıda sadece 10 ms ilerlesin
      return fakeNow;
    });

    const senderProgress: TransferProgress[] = [];
    const receiverProgress: TransferProgress[] = [];

    try {
      const receivePromise = receiveFileOverChannel(receiverCh, {
        onOffer: async () => sink,
        onProgress: (p) => receiverProgress.push(p),
      });
      const sendPromise = sendFileOverChannel(senderCh, file, {
        name: "throttle.bin",
        onProgress: (p) => senderProgress.push(p),
      });

      const [sendResult, receiveResult] = await Promise.all([
        sendPromise,
        receivePromise,
      ]);

      expect(sendResult.status).toBe("verified");
      expect(receiveResult.status).toBe("verified");
      // 20 parça için 21 yerine throttle nedeniyle çok daha az bildirim gelmeli
      expect(senderProgress.length).toBeLessThan(10);
      expect(receiverProgress.length).toBeLessThan(10);
      expect(senderProgress[0]?.transferredBytes).toBe(0);
      expect(senderProgress[senderProgress.length - 1]?.percent).toBe(100);
      expect(receiverProgress[0]?.transferredBytes).toBe(0);
      expect(receiverProgress[receiverProgress.length - 1]?.percent).toBe(100);
    } finally {
      nowSpy.mockRestore();
    }
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function makeBytes(length: number, seed = 17): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    bytes[i] = (i * seed + 7) % 256;
  }
  return bytes;
}

describe("createReceiver ve zaman aşımları", () => {
  it("ardışık iki dosyayı kalıcı dinleyici ile alır ve doğrular", async () => {
    const [senderCh, receiverCh] = createConnectedChannels();
    const sinks = new Map<string, MemorySink>();
    const results: ReceiveTransferResult[] = [];

    const receiver = createReceiver(receiverCh, {
      onOffer: async (offer) => {
        const sink = new MemorySink();
        sinks.set(offer.id, sink);
        return sink;
      },
      onResult: (res) => {
        results.push(res);
      },
    });

    const data1 = makeBytes(CHUNK_SIZE * 2 + 17, 3);
    const data2 = makeBytes(CHUNK_SIZE + 9, 19);

    const send1 = await sendFileOverChannel(senderCh, new Blob([data1]), {
      id: "multi-1",
      name: "birinci.bin",
    });
    const send2 = await sendFileOverChannel(senderCh, new Blob([data2]), {
      id: "multi-2",
      name: "ikinci.bin",
    });

    receiver.dispose();

    expect(send1.status).toBe("verified");
    expect(send2.status).toBe("verified");
    expect(results).toHaveLength(2);
    expect(results[0]?.status).toBe("verified");
    expect(results[1]?.status).toBe("verified");
    expect(sinks.get("multi-1")?.toUint8Array()).toEqual(data1);
    expect(sinks.get("multi-2")?.toUint8Array()).toEqual(data2);
  });

  it("ilk dosya reddedilse bile sıradaki dosyayı alır ve doğrular", async () => {
    const [senderCh, receiverCh] = createConnectedChannels();
    const sinks = new Map<string, MemorySink>();
    const results: ReceiveTransferResult[] = [];

    const receiver = createReceiver(receiverCh, {
      onOffer: async (offer) => {
        if (offer.id === "rej-1") {
          return null;
        }
        const sink = new MemorySink();
        sinks.set(offer.id, sink);
        return sink;
      },
      onResult: (res) => {
        results.push(res);
      },
    });

    const data1 = makeBytes(128, 1);
    const data2 = makeBytes(CHUNK_SIZE + 5, 7);

    const send1 = await sendFileOverChannel(senderCh, new Blob([data1]), {
      id: "rej-1",
      name: "istemiyorum.bin",
    });
    const send2 = await sendFileOverChannel(senderCh, new Blob([data2]), {
      id: "acc-2",
      name: "istiyorum.bin",
    });

    receiver.dispose();

    expect(send1.status).toBe("rejected");
    expect(send2.status).toBe("verified");
    expect(results.map((r) => r.status)).toEqual(["rejected", "verified"]);
    expect(sinks.get("acc-2")?.toUint8Array()).toEqual(data2);
  });

  it("alıcı teklife yanıt vermezse gönderen acceptTimeoutMs ile zaman aşımına uğrar", async () => {
    vi.useFakeTimers();
    const [senderCh] = createConnectedChannels();

    const sendPromise = sendFileOverChannel(senderCh, new Blob([makeBytes(32)]), {
      id: "timeout-accept",
      name: "bekle.bin",
      acceptTimeoutMs: 500,
    });
    const assertion = expect(sendPromise).rejects.toThrow("zamanında yanıt vermedi");

    await vi.advanceTimersByTimeAsync(500);
    await assertion;
  });

  it("alıcı result göndermezse gönderen resultTimeoutMs ile zaman aşımına uğrar", async () => {
    vi.useFakeTimers();
    const [senderCh, receiverCh] = createConnectedChannels();

    // Sadece accept gönderen, result göndermeyen sahte alıcı
    receiverCh.addEventListener("message", (ev) => {
      if (typeof ev.data === "string" && ev.data.includes("offer-file")) {
        receiverCh.send(
          encodeControlMessage({ kind: "accept", id: "timeout-result" }),
        );
      }
    });

    const sendPromise = sendFileOverChannel(senderCh, new Blob([makeBytes(64)]), {
      id: "timeout-result",
      name: "sonuc-yok.bin",
      resultTimeoutMs: 500,
    });
    const assertion = expect(sendPromise).rejects.toThrow("doğrulama sonucunu");

    await vi.advanceTimersByTimeAsync(500);
    await assertion;
  });

  it("alıcı onOffer zaman aşımına uğrayınca otomatik reject gönderir", async () => {
    vi.useFakeTimers();
    const [senderCh, receiverCh] = createConnectedChannels();
    const results: ReceiveTransferResult[] = [];

    const receiver = createReceiver(receiverCh, {
      offerDecisionTimeoutMs: 400,
      onOffer: () => new Promise<FileSink | null>(() => undefined),
      onResult: (res) => results.push(res),
    });

    const sendPromise = sendFileOverChannel(senderCh, new Blob([makeBytes(64)]), {
      id: "offer-timeout",
      name: "kararsiz.bin",
      acceptTimeoutMs: 5000,
    });

    await vi.advanceTimersByTimeAsync(400);
    const sendResult = await sendPromise;
    receiver.dispose();

    expect(sendResult.status).toBe("rejected");
    expect(results[0]?.status).toBe("rejected");
  });
});
