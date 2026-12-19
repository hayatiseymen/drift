import { afterEach, describe, expect, it, vi } from "vitest";
import {
  establishPeerConnection,
  ICE_DISCONNECT_GRACE_MS,
  ICE_SERVERS,
  ICE_TIMEOUT_ERROR_MESSAGE,
  watchPeerDisconnect,
  type DataChannelEventLike,
  type IceCandidateEventLike,
  type PeerConnectionLike,
} from "./peer";
import type {
  SignalingIncomingMessage,
  SignalingTransport,
} from "./signaling-client";
import type { DataChannelLike } from "./transfer";

class MockSignalingPair {
  readonly host: MockSignalingEndpoint;
  readonly guest: MockSignalingEndpoint;

  constructor() {
    this.host = new MockSignalingEndpoint();
    this.guest = new MockSignalingEndpoint();
    this.host.peer = this.guest;
    this.guest.peer = this.host;
  }
}

class MockSignalingEndpoint implements SignalingTransport {
  peer: MockSignalingEndpoint | null = null;
  readonly sent: Record<string, unknown>[] = [];
  closed = false;
  private msgListeners = new Set<(msg: SignalingIncomingMessage) => void>();
  private closeListeners = new Set<(reason?: string) => void>();

  send(message: Record<string, unknown>): void {
    this.sent.push(message);
    if (message.type === "offer" || message.type === "answer" || message.type === "ice") {
      const target = this.peer;
      if (target && !target.closed) {
        queueMicrotask(() => {
          target.emit(message as unknown as SignalingIncomingMessage);
        });
      }
    }
  }

  emit(msg: SignalingIncomingMessage): void {
    for (const listener of this.msgListeners) {
      listener(msg);
    }
  }

  onMessage(listener: (msg: SignalingIncomingMessage) => void): () => void {
    this.msgListeners.add(listener);
    return () => this.msgListeners.delete(listener);
  }

  onClose(listener: (reason?: string) => void): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const listener of this.closeListeners) {
      listener();
    }
  }
}

class FakeChannel implements DataChannelLike {
  readyState: RTCDataChannelState = "connecting";
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  binaryType: BinaryType = "arraybuffer";
  private openListeners = new Set<() => void>();

  open(): void {
    this.readyState = "open";
    for (const cb of this.openListeners) {
      cb();
    }
  }

  send(): void {}
  addEventListener(type: "message", listener: (ev: MessageEvent) => void): void;
  addEventListener(type: "bufferedamountlow", listener: () => void): void;
  addEventListener(type: "close", listener: () => void): void;
  addEventListener(type: "error", listener: (ev: Event) => void): void;
  addEventListener(
    type: string,
    listener: ((ev: MessageEvent) => void) | (() => void) | ((ev: Event) => void),
  ): void {
    if (type === "open") {
      this.openListeners.add(listener as () => void);
    }
  }
  removeEventListener(): void {}
}

class FakePeerConnection implements PeerConnectionLike {
  connectionState: RTCPeerConnectionState = "new";
  iceConnectionState: RTCIceConnectionState = "new";
  onicecandidate: ((event: IceCandidateEventLike) => void) | null = null;
  ondatachannel: ((event: DataChannelEventLike) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  oniceconnectionstatechange: (() => void) | null = null;

  remoteDesc: RTCSessionDescriptionInit | null = null;
  addedCandidates: RTCIceCandidateInit[] = [];
  closed = false;
  createdChannel: FakeChannel | null = null;

  createDataChannel(): DataChannelLike {
    this.createdChannel = new FakeChannel();
    return this.createdChannel;
  }

  async createOffer(): Promise<RTCSessionDescriptionInit> {
    return { type: "offer", sdp: "fake-offer-sdp" };
  }

  async createAnswer(): Promise<RTCSessionDescriptionInit> {
    return { type: "answer", sdp: "fake-answer-sdp" };
  }

  async setLocalDescription(): Promise<void> {}

  async setRemoteDescription(desc: RTCSessionDescriptionInit): Promise<void> {
    this.remoteDesc = desc;
  }

  async addIceCandidate(candidate: RTCIceCandidateInit): Promise<void> {
    if (!this.remoteDesc) {
      throw new Error("Remote description ayarlanmadan ICE adayı eklenemez.");
    }
    this.addedCandidates.push(candidate);
  }

  markConnected(): void {
    this.connectionState = "connected";
    this.iceConnectionState = "connected";
    this.onconnectionstatechange?.();
  }

  close(): void {
    this.closed = true;
  }
}

afterEach(() => {
  vi.useRealTimers();
});

describe("ICE_SERVERS", () => {
  it("uzaktan eşleşme için Google ve Cloudflare STUN sunucularını içerir", () => {
    const urls = ICE_SERVERS.flatMap((s) =>
      Array.isArray(s.urls) ? s.urls : [s.urls],
    );
    expect(urls).toContain("stun:stun.l.google.com:19302");
    expect(urls).toContain("stun:stun1.l.google.com:19302");
    expect(urls).toContain("stun:stun.cloudflare.com:3478");
  });
});

describe("establishPeerConnection", () => {
  it("offer/answer/ICE akışını tamamlar, erken ICE adaylarını kuyruğa alır ve bağlanınca leave gönderir", async () => {
    const pair = new MockSignalingPair();
    const hostPc = new FakePeerConnection();
    const guestPc = new FakePeerConnection();

    const hostPromise = establishPeerConnection({
      signaling: pair.host,
      code: "ABCDEF",
      role: "host",
      createPeerConnection: () => hostPc,
    });

    const guestPromise = establishPeerConnection({
      signaling: pair.guest,
      code: "ABCDEF",
      role: "guest",
      createPeerConnection: () => guestPc,
    });

    // Offer gelmeden önce guest'e erken ICE adayı yolla -> kuyruğa alınmalı
    pair.guest.emit({
      type: "ice",
      code: "ABCDEF",
      payload: { candidate: "early-candidate" },
    });
    expect(guestPc.addedCandidates).toHaveLength(0);

    // Host'a peer-joined bildir -> offer üretilir
    pair.host.emit({ type: "peer-joined", code: "ABCDEF" });

    // Mikro görevlerin (offer/answer) bitmesini bekle
    await new Promise((r) => setTimeout(r, 10));

    expect(guestPc.remoteDesc?.type).toBe("offer");
    expect(hostPc.remoteDesc?.type).toBe("answer");
    expect(guestPc.addedCandidates).toEqual([{ candidate: "early-candidate" }]);

    // DataChannel açılır ve bağlantı connected olur
    const guestChannel = new FakeChannel();
    guestPc.ondatachannel?.({ channel: guestChannel });
    hostPc.createdChannel?.open();
    guestChannel.open();
    hostPc.markConnected();
    guestPc.markConnected();

    const [hostRes, guestRes] = await Promise.all([hostPromise, guestPromise]);
    expect(hostRes.channel.readyState).toBe("open");
    expect(guestRes.channel.readyState).toBe("open");
    expect(pair.host.sent.some((m) => m.type === "leave")).toBe(true);
    expect(pair.guest.sent.some((m) => m.type === "leave")).toBe(true);
    expect(pair.host.closed).toBe(true);
    expect(pair.guest.closed).toBe(true);
  });

  it("15 saniye içinde connected olmazsa SPEC hata mesajıyla reddeder", async () => {
    vi.useFakeTimers();
    const pair = new MockSignalingPair();
    const guestPc = new FakePeerConnection();

    const promise = establishPeerConnection({
      signaling: pair.guest,
      code: "ABCDEF",
      role: "guest",
      iceTimeoutMs: 15_000,
      createPeerConnection: () => guestPc,
    });

    const assertion = expect(promise).rejects.toThrow(ICE_TIMEOUT_ERROR_MESSAGE);
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
    expect(guestPc.closed).toBe(true);
  });

  it("SDP değişimi tamamlandıktan sonra gelen peer-left ve sinyalizasyon kapanışı WebRTC bağlantısını iptal etmez", async () => {
    const pair = new MockSignalingPair();
    const hostPc = new FakePeerConnection();
    const guestPc = new FakePeerConnection();

    const hostPromise = establishPeerConnection({
      signaling: pair.host,
      code: "ABCDEF",
      role: "host",
      createPeerConnection: () => hostPc,
    });

    const guestPromise = establishPeerConnection({
      signaling: pair.guest,
      code: "ABCDEF",
      role: "guest",
      createPeerConnection: () => guestPc,
    });

    pair.host.emit({ type: "peer-joined", code: "ABCDEF" });
    await new Promise((r) => setTimeout(r, 10));

    // Host önce bağlanır ve leave gönderir -> guest'e peer-left ve signaling close gider
    hostPc.createdChannel?.open();
    hostPc.markConnected();
    const hostRes = await hostPromise;
    expect(hostRes.channel.readyState).toBe("open");

    pair.guest.emit({ type: "peer-left", code: "ABCDEF" });
    pair.guest.close();

    // Guest WebRTC tarafında birkaç ms sonra tamamlanır ve hata vermeden bağlanır
    const guestChannel = new FakeChannel();
    guestPc.ondatachannel?.({ channel: guestChannel });
    guestChannel.open();
    guestPc.markConnected();

    const guestRes = await guestPromise;
    expect(guestRes.channel.readyState).toBe("open");
    expect(guestPc.closed).toBe(false);
  });

  it("SDP değişimi tamamlanmadan önce peer-left gelirse eşleşme hemen iptal edilir", async () => {
    const pair = new MockSignalingPair();
    const guestPc = new FakePeerConnection();

    const promise = establishPeerConnection({
      signaling: pair.guest,
      code: "ABCDEF",
      role: "guest",
      createPeerConnection: () => guestPc,
    });

    pair.guest.emit({ type: "peer-left", code: "ABCDEF" });

    await expect(promise).rejects.toThrow("Diğer cihaz eşleşme tamamlanmadan ayrıldı.");
    expect(guestPc.closed).toBe(true);
  });
});

describe("watchPeerDisconnect", () => {
  it("iceConnectionState failed olunca hemen onDisconnect çağırır", () => {
    const pc = new FakePeerConnection();
    pc.connectionState = "connected";
    pc.iceConnectionState = "connected";
    const onDisconnect = vi.fn();

    const stop = watchPeerDisconnect(pc, onDisconnect);
    pc.iceConnectionState = "failed";
    pc.oniceconnectionstatechange?.();

    expect(onDisconnect).toHaveBeenCalledOnce();
    stop();
  });

  it("iceConnectionState disconnected olup toparlanmazsa süre sonunda onDisconnect çağırır", async () => {
    vi.useFakeTimers();
    const pc = new FakePeerConnection();
    pc.connectionState = "connected";
    pc.iceConnectionState = "connected";
    const onDisconnect = vi.fn();

    const stop = watchPeerDisconnect(pc, onDisconnect, ICE_DISCONNECT_GRACE_MS);
    pc.iceConnectionState = "disconnected";
    pc.oniceconnectionstatechange?.();

    await vi.advanceTimersByTimeAsync(ICE_DISCONNECT_GRACE_MS - 100);
    expect(onDisconnect).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(100);
    expect(onDisconnect).toHaveBeenCalledOnce();
    stop();
  });

  it("disconnected sonrası süre dolmadan connected olursa kopma tetiklenmez", async () => {
    vi.useFakeTimers();
    const pc = new FakePeerConnection();
    pc.connectionState = "connected";
    pc.iceConnectionState = "connected";
    const onDisconnect = vi.fn();

    const stop = watchPeerDisconnect(pc, onDisconnect, 5_000);
    pc.iceConnectionState = "disconnected";
    pc.oniceconnectionstatechange?.();

    await vi.advanceTimersByTimeAsync(2_000);
    pc.iceConnectionState = "connected";
    pc.oniceconnectionstatechange?.();

    await vi.advanceTimersByTimeAsync(10_000);
    expect(onDisconnect).not.toHaveBeenCalled();
    stop();
  });
});
