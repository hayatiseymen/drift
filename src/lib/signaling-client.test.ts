import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_CONNECT_TIMEOUT_MS,
  getSignalingUrl,
  SignalingClient,
} from "./signaling-client";

class FakeWebSocket {
  static readonly OPEN = 1;
  static instances: FakeWebSocket[] = [];
  readyState = 0;
  readonly url: string;
  private listeners = new Map<string, Set<(ev: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, cb: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(cb);
  }

  emit(type: string, ev: unknown = {}): void {
    if (type === "open") {
      this.readyState = FakeWebSocket.OPEN;
    }
    const set = this.listeners.get(type);
    if (!set) return;
    for (const cb of [...set]) {
      cb(ev);
    }
  }

  send(): void {}
  close(): void {
    this.readyState = 3;
  }
}

const originalWebSocket = globalThis.WebSocket;
const originalEnv = process.env.NEXT_PUBLIC_SIGNALING_URL;

afterEach(() => {
  vi.useRealTimers();
  globalThis.WebSocket = originalWebSocket;
  FakeWebSocket.instances = [];
  if (originalEnv === undefined) {
    delete process.env.NEXT_PUBLIC_SIGNALING_URL;
  } else {
    process.env.NEXT_PUBLIC_SIGNALING_URL = originalEnv;
  }
});

describe("getSignalingUrl", () => {
  it("NEXT_PUBLIC_SIGNALING_URL tanımlıysa doğrudan onu kullanır", () => {
    process.env.NEXT_PUBLIC_SIGNALING_URL = "wss://drift-signaling.onrender.com";
    expect(getSignalingUrl()).toBe("wss://drift-signaling.onrender.com");
  });

  it("NEXT_PUBLIC_SIGNALING_URL yoksa yerel fallback döner", () => {
    delete process.env.NEXT_PUBLIC_SIGNALING_URL;
    expect(getSignalingUrl()).toBe("ws://localhost:8787");
  });
});

describe("SignalingClient.connect", () => {
  it("varsayılan zaman aşımı Render cold-start için en az 50 saniyedir", () => {
    expect(DEFAULT_CONNECT_TIMEOUT_MS).toBeGreaterThanOrEqual(50_000);
  });

  it("ilk denemeler hata verirse cold-start boyunca yeniden deneyip bağlanır", async () => {
    vi.useFakeTimers();
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;

    const connectPromise = SignalingClient.connect("wss://example.onrender.com", {
      timeoutMs: 10_000,
      retryDelayMs: 2_000,
    });

    // İlk deneme başarısız olur (ör. Render uyanırken 502/503)
    expect(FakeWebSocket.instances).toHaveLength(1);
    FakeWebSocket.instances[0]?.emit("error");

    // 2 sn sonra ikinci deneme başlar ve açılır
    await vi.advanceTimersByTimeAsync(2_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
    FakeWebSocket.instances[1]?.emit("open");

    const client = await connectPromise;
    expect(client).toBeInstanceOf(SignalingClient);
    client.close();
  });

  it("AbortSignal tetiklenince bekleyen yeniden denemeyi iptal eder", async () => {
    vi.useFakeTimers();
    globalThis.WebSocket = FakeWebSocket as unknown as typeof WebSocket;

    const controller = new AbortController();
    const connectPromise = SignalingClient.connect("wss://example.onrender.com", {
      timeoutMs: 60_000,
      retryDelayMs: 2_000,
      signal: controller.signal,
    });

    FakeWebSocket.instances[0]?.emit("error");
    controller.abort();

    await expect(connectPromise).rejects.toMatchObject({ name: "AbortError" });
  });
});
