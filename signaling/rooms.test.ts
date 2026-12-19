import { describe, expect, it } from "vitest";
import {
  MAX_MESSAGE_BYTES,
  ROOM_TTL_MS,
  RoomManager,
  type SignalingClientLike,
} from "./rooms";

class MockClient implements SignalingClientLike {
  readonly sent: string[] = [];

  send(data: string): void {
    this.sent.push(data);
  }

  lastJson(): Record<string, unknown> {
    const raw = this.sent[this.sent.length - 1];
    if (!raw) {
      throw new Error("Hiç mesaj alınmadı.");
    }
    return JSON.parse(raw) as Record<string, unknown>;
  }
}

describe("RoomManager", () => {
  it("host oda oluşturur, guest katılır ve mesajlar yorumlanmadan iletilir", () => {
    const manager = new RoomManager();
    const host = new MockClient();
    const guest = new MockClient();

    manager.handleMessage(host, JSON.stringify({ type: "join", code: "ABCDEF", create: true }));
    expect(host.lastJson()).toEqual({
      type: "joined",
      code: "ABCDEF",
      role: "host",
      peers: 1,
    });

    manager.handleMessage(guest, JSON.stringify({ type: "join", code: "abcdef" }));
    expect(guest.lastJson()).toEqual({
      type: "joined",
      code: "ABCDEF",
      role: "guest",
      peers: 2,
    });
    expect(host.lastJson()).toEqual({ type: "peer-joined", code: "ABCDEF" });

    const rawOffer = JSON.stringify({
      type: "offer",
      code: "ABCDEF",
      payload: { sdp: "v=0...", custom: { nested: [1, 2, 3] } },
    });
    manager.handleMessage(host, rawOffer);
    expect(guest.sent[guest.sent.length - 1]).toBe(rawOffer);

    const rawAnswer = JSON.stringify({
      type: "answer",
      code: "ABCDEF",
      payload: { sdp: "v=0-answer" },
    });
    manager.handleMessage(guest, rawAnswer);
    expect(host.sent[host.sent.length - 1]).toBe(rawAnswer);

    const rawIce = JSON.stringify({
      type: "ice",
      code: "ABCDEF",
      payload: { candidate: "candidate:1 1 UDP 2122252543" },
    });
    manager.handleMessage(host, rawIce);
    expect(guest.sent[guest.sent.length - 1]).toBe(rawIce);
  });

  it("üçüncü kişiyi room-full hatasıyla reddeder", () => {
    const manager = new RoomManager();
    const host = new MockClient();
    const guest = new MockClient();
    const third = new MockClient();

    manager.handleMessage(host, JSON.stringify({ type: "join", code: "ABCDEF", create: true }));
    manager.handleMessage(guest, JSON.stringify({ type: "join", code: "ABCDEF" }));
    manager.handleMessage(third, JSON.stringify({ type: "join", code: "ABCDEF" }));

    expect(third.lastJson()).toEqual({
      type: "error",
      code: "ABCDEF",
      reason: "room-full",
    });
  });

  it("bilinmeyen kodda not-found, geçersiz kodda invalid-code döner", () => {
    const manager = new RoomManager();
    const guest = new MockClient();

    manager.handleMessage(guest, JSON.stringify({ type: "join", code: "ABCDEF" }));
    expect(guest.lastJson()).toEqual({
      type: "error",
      code: "ABCDEF",
      reason: "not-found",
    });

    // 0 ve O yasak karakterler
    manager.handleMessage(guest, JSON.stringify({ type: "join", code: "000000" }));
    expect(guest.lastJson()).toEqual({
      type: "error",
      code: "000000",
      reason: "invalid-code",
    });
  });

  it("10 dakika sonra oda süresi dolar ve expired hatası döner", () => {
    let currentTime = 1_000_000;
    const manager = new RoomManager({ now: () => currentTime });
    const host = new MockClient();
    const guest = new MockClient();

    manager.handleMessage(host, JSON.stringify({ type: "join", code: "ABCDEF", create: true }));
    expect(manager.roomCount).toBe(1);

    currentTime += ROOM_TTL_MS + 1;
    manager.handleMessage(guest, JSON.stringify({ type: "join", code: "ABCDEF" }));

    expect(host.lastJson()).toEqual({
      type: "error",
      code: "ABCDEF",
      reason: "expired",
    });
    expect(guest.lastJson()).toEqual({
      type: "error",
      code: "ABCDEF",
      reason: "expired",
    });
    expect(manager.roomCount).toBe(0);
  });

  it("eşleşme sonrası leave gelince oda kapanır ve kod yeniden kullanılamaz", () => {
    const manager = new RoomManager();
    const host = new MockClient();
    const guest = new MockClient();
    const lateGuest = new MockClient();

    manager.handleMessage(host, JSON.stringify({ type: "join", code: "ABCDEF", create: true }));
    manager.handleMessage(guest, JSON.stringify({ type: "join", code: "ABCDEF" }));
    manager.handleMessage(host, JSON.stringify({ type: "leave", code: "ABCDEF" }));

    expect(guest.lastJson()).toEqual({ type: "peer-left", code: "ABCDEF" });
    expect(manager.roomCount).toBe(0);

    manager.handleMessage(lateGuest, JSON.stringify({ type: "join", code: "ABCDEF" }));
    expect(lateGuest.lastJson()).toEqual({
      type: "error",
      code: "ABCDEF",
      reason: "expired",
    });
  });

  it("64 KiB'tan büyük mesajları reddeder", () => {
    const manager = new RoomManager();
    const client = new MockClient();
    const huge = JSON.stringify({
      type: "offer",
      code: "ABCDEF",
      payload: "x".repeat(MAX_MESSAGE_BYTES + 100),
    });

    manager.handleMessage(client, huge);
    expect(client.lastJson()).toEqual({
      type: "error",
      reason: "message-too-large",
    });
  });
});
