import { describe, expect, it } from "vitest";
import { getClientIp } from "./client-ip";
import { SlidingWindowRateLimiter } from "./rate-limit";
import { RoomManager, type SignalingClientLike } from "./rooms";
import { signalingErrorToTurkish } from "../src/lib/signaling-client";

class MockClient implements SignalingClientLike {
  readonly sent: string[] = [];
  send(data: string): void {
    this.sent.push(data);
  }
  lastJson(): Record<string, unknown> {
    const raw = this.sent[this.sent.length - 1];
    if (!raw) throw new Error("Hiç mesaj alınmadı.");
    return JSON.parse(raw) as Record<string, unknown>;
  }
}

const CODES = ["AAAAAA", "BBBBBB", "CCCCCC", "DDDDDD", "EEEEEE", "FFFFFF", "GGGGGG"];

describe("SlidingWindowRateLimiter", () => {
  it("pencere içinde limiti aşan istekleri engeller, pencere kayınca tekrar izin verir", () => {
    let t = 0;
    const limiter = new SlidingWindowRateLimiter(3, 1000, () => t);
    expect(limiter.hit("ip").allowed).toBe(true);
    t = 100;
    expect(limiter.hit("ip").allowed).toBe(true);
    t = 200;
    expect(limiter.hit("ip").allowed).toBe(true);
    t = 300;
    const blocked = limiter.hit("ip");
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterMs).toBe(700);
    expect(limiter.hit("başka-ip").allowed).toBe(true);
    t = 1001;
    expect(limiter.hit("ip").allowed).toBe(true);
  });

  it("prune süresi dolan anahtarları bellekten siler", () => {
    let t = 0;
    const limiter = new SlidingWindowRateLimiter(1, 1000, () => t);
    limiter.hit("a");
    expect(limiter.trackedKeys).toBe(1);
    t = 2000;
    limiter.prune();
    expect(limiter.trackedKeys).toBe(0);
  });
});

describe("RoomManager hız sınırı (RATE_LIMITED)", () => {
  it("IP başına dakikada 10'dan fazla create isteğini RATE_LIMITED ile reddeder", () => {
    const manager = new RoomManager({ now: () => 0 });
    const client = new MockClient();
    for (let i = 0; i < 10; i++) {
      manager.handleMessage(
        new MockClient(),
        JSON.stringify({ type: "join", code: CODES[i % CODES.length], create: true }),
        "1.1.1.1",
      );
    }
    manager.handleMessage(
      client,
      JSON.stringify({ type: "join", code: "HHHHHH", create: true }),
      "1.1.1.1",
    );
    expect(client.lastJson()).toMatchObject({ type: "error", reason: "RATE_LIMITED" });
  });

  it("IP başına dakikada 20'den fazla join isteğini engeller; başka IP etkilenmez", () => {
    const manager = new RoomManager({ now: () => 0 });
    const client = new MockClient();
    for (let i = 0; i < 20; i++) {
      manager.handleMessage(client, JSON.stringify({ type: "join", code: "AAAAAA" }), "2.2.2.2");
      expect(client.lastJson()).toMatchObject({ reason: "not-found" });
    }
    manager.handleMessage(client, JSON.stringify({ type: "join", code: "AAAAAA" }), "2.2.2.2");
    expect(client.lastJson()).toMatchObject({ reason: "RATE_LIMITED" });
    expect(typeof client.lastJson().retryAfterSec).toBe("number");

    const other = new MockClient();
    manager.handleMessage(other, JSON.stringify({ type: "join", code: "AAAAAA" }), "3.3.3.3");
    expect(other.lastJson()).toMatchObject({ reason: "not-found" });
  });

  it("pencere geçince tekrar izin verir", () => {
    let t = 0;
    const manager = new RoomManager({ now: () => t, joinLimit: 1 });
    const client = new MockClient();
    manager.handleMessage(client, JSON.stringify({ type: "join", code: "AAAAAA" }), "4.4.4.4");
    manager.handleMessage(client, JSON.stringify({ type: "join", code: "AAAAAA" }), "4.4.4.4");
    expect(client.lastJson()).toMatchObject({ reason: "RATE_LIMITED" });
    t = 61_000;
    manager.handleMessage(client, JSON.stringify({ type: "join", code: "AAAAAA" }), "4.4.4.4");
    expect(client.lastJson()).toMatchObject({ reason: "not-found" });
  });

  it("IP verilmezse (birim testleri) hız sınırı uygulanmaz", () => {
    const manager = new RoomManager({ joinLimit: 1 });
    const client = new MockClient();
    for (let i = 0; i < 5; i++) {
      manager.handleMessage(client, JSON.stringify({ type: "join", code: "AAAAAA" }));
    }
    expect(client.lastJson()).toMatchObject({ reason: "not-found" });
  });

  it("istemci RATE_LIMITED için anlaşılır Türkçe mesaj üretir", () => {
    expect(signalingErrorToTurkish("RATE_LIMITED")).toContain("Çok fazla deneme");
  });
});

describe("getClientIp", () => {
  it("x-forwarded-for varsa proxy'nin eklediği son girdiyi kullanır", () => {
    const req = {
      headers: { "x-forwarded-for": "9.9.9.9, 10.0.0.1, 203.0.113.7" },
      socket: { remoteAddress: "127.0.0.1" },
    };
    expect(getClientIp(req)).toBe("203.0.113.7");
  });

  it("başlık yoksa veya proxy güvenilmezse soket adresine döner", () => {
    const socket = { remoteAddress: "::ffff:192.168.1.5" };
    expect(getClientIp({ headers: {}, socket })).toBe("192.168.1.5");
    expect(
      getClientIp({ headers: { "x-forwarded-for": "1.2.3.4" }, socket }, false),
    ).toBe("192.168.1.5");
  });
});
