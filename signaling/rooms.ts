import { SlidingWindowRateLimiter } from "./rate-limit";
import { isValidRoomCode, normalizeRoomCode } from "./room-code";

export const ROOM_TTL_MS = 10 * 60 * 1000; // 10 dakika
export const MAX_ROOM_SIZE = 2;
export const MAX_MESSAGE_BYTES = 64 * 1024; // 64 KiB
export const RATE_LIMIT_WINDOW_MS = 60 * 1000;
export const JOIN_LIMIT_PER_WINDOW = 20;
export const CREATE_LIMIT_PER_WINDOW = 10;

export type SignalingErrorReason =
  | "invalid-message"
  | "message-too-large"
  | "invalid-code"
  | "not-found"
  | "room-full"
  | "expired"
  | "not-in-room"
  | "RATE_LIMITED";

export type RoomRole = "host" | "guest";

export interface SignalingClientLike {
  send(data: string): void;
}

export interface RoomManagerOptions {
  ttlMs?: number;
  now?: () => number;
  joinLimit?: number;
  createLimit?: number;
  rateLimitWindowMs?: number;
}

interface RoomState {
  code: string;
  host: SignalingClientLike | null;
  guest: SignalingClientLike | null;
  matched: boolean;
  createdAt: number;
  expiresAt: number;
}

function sendJson(client: SignalingClientLike, payload: Record<string, unknown>): void {
  try {
    client.send(JSON.stringify(payload));
  } catch {
    // İstemci bağlantısı kapanmış olabilir
  }
}

function sendError(
  client: SignalingClientLike,
  reason: SignalingErrorReason,
  code?: string,
  extra: Record<string, unknown> = {},
): void {
  sendJson(
    client,
    code ? { type: "error", code, reason, ...extra } : { type: "error", reason, ...extra },
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class RoomManager {
  private readonly rooms = new Map<string, RoomState>();
  private readonly clientRoom = new Map<SignalingClientLike, string>();
  private readonly expiredCodes = new Map<string, number>();
  private readonly ttlMs: number;
  private readonly now: () => number;
  private readonly joinLimiter: SlidingWindowRateLimiter;
  private readonly createLimiter: SlidingWindowRateLimiter;

  constructor(options: RoomManagerOptions = {}) {
    this.ttlMs = options.ttlMs ?? ROOM_TTL_MS;
    this.now = options.now ?? (() => Date.now());
    const windowMs = options.rateLimitWindowMs ?? RATE_LIMIT_WINDOW_MS;
    this.joinLimiter = new SlidingWindowRateLimiter(
      options.joinLimit ?? JOIN_LIMIT_PER_WINDOW,
      windowMs,
      this.now,
    );
    this.createLimiter = new SlidingWindowRateLimiter(
      options.createLimit ?? CREATE_LIMIT_PER_WINDOW,
      windowMs,
      this.now,
    );
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  pruneExpired(): void {
    const current = this.now();
    this.joinLimiter.prune();
    this.createLimiter.prune();
    for (const [code, room] of this.rooms.entries()) {
      if (room.expiresAt <= current) {
        if (room.host) {
          sendError(room.host, "expired", code);
          this.clientRoom.delete(room.host);
        }
        if (room.guest) {
          sendError(room.guest, "expired", code);
          this.clientRoom.delete(room.guest);
        }
        this.rooms.delete(code);
        this.expiredCodes.set(code, current + this.ttlMs);
      }
    }

    for (const [code, forgetAt] of this.expiredCodes.entries()) {
      if (forgetAt <= current) {
        this.expiredCodes.delete(code);
      }
    }
  }

  /**
   * `clientIp` verilirse `join` / `create` istekleri IP başına hız sınırına tabi olur.
   */
  handleMessage(client: SignalingClientLike, rawMessage: string, clientIp?: string): void {
    const byteLength = Buffer.byteLength(rawMessage, "utf8");
    if (byteLength > MAX_MESSAGE_BYTES) {
      sendError(client, "message-too-large");
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawMessage);
    } catch {
      sendError(client, "invalid-message");
      return;
    }

    if (!isRecord(parsed) || typeof parsed.type !== "string") {
      sendError(client, "invalid-message");
      return;
    }

    const type = parsed.type;
    const rawCode = typeof parsed.code === "string" ? normalizeRoomCode(parsed.code) : "";

    if (!isValidRoomCode(rawCode)) {
      sendError(client, "invalid-code", rawCode || undefined);
      return;
    }

    this.pruneExpired();

    switch (type) {
      case "join": {
        if (clientIp !== undefined && !this.checkRateLimit(client, clientIp, rawCode, parsed.create === true)) {
          return;
        }
        this.handleJoin(client, rawCode, parsed.create === true);
        return;
      }
      case "leave":
        this.handleLeave(client, rawCode);
        return;
      case "offer":
      case "answer":
      case "ice":
        this.handleRelay(client, rawCode, rawMessage);
        return;
      default:
        sendError(client, "invalid-message", rawCode);
    }
  }

  handleDisconnect(client: SignalingClientLike): void {
    const code = this.clientRoom.get(client);
    if (!code) {
      return;
    }
    this.removeClientFromRoom(client, code);
  }

  private checkRateLimit(
    client: SignalingClientLike,
    clientIp: string,
    code: string,
    create: boolean,
  ): boolean {
    // Oda oluşturma hem `create` hem de `join` sayılır; böylece join limiti de aşılamaz.
    const results = [this.joinLimiter.hit(clientIp)];
    if (create) {
      results.push(this.createLimiter.hit(clientIp));
    }
    const blocked = results.find((r) => !r.allowed);
    if (!blocked) {
      return true;
    }
    sendError(client, "RATE_LIMITED", code, {
      retryAfterSec: Math.max(1, Math.ceil(blocked.retryAfterMs / 1000)),
    });
    return false;
  }

  private handleJoin(
    client: SignalingClientLike,
    code: string,
    create: boolean,
  ): void {
    const previousCode = this.clientRoom.get(client);
    if (previousCode && previousCode !== code) {
      this.removeClientFromRoom(client, previousCode);
    }

    const existing = this.rooms.get(code);
    const current = this.now();

    if (existing) {
      if (existing.expiresAt <= current) {
        this.rooms.delete(code);
        this.expiredCodes.set(code, current + this.ttlMs);
        if (!create) {
          sendError(client, "expired", code);
          return;
        }
      } else {
        if (existing.host === client || existing.guest === client) {
          const role: RoomRole = existing.host === client ? "host" : "guest";
          const peers = (existing.host ? 1 : 0) + (existing.guest ? 1 : 0);
          sendJson(client, { type: "joined", code, role, peers });
          return;
        }

        if (existing.host && existing.guest) {
          sendError(client, "room-full", code);
          return;
        }

        if (create) {
          // Aynı kod zaten kullanımdaysa oda dolu olarak bildir
          sendError(client, "room-full", code);
          return;
        }

        existing.guest = client;
        existing.matched = true;
        this.clientRoom.set(client, code);
        sendJson(client, { type: "joined", code, role: "guest", peers: 2 });
        if (existing.host) {
          sendJson(existing.host, { type: "peer-joined", code });
        }
        return;
      }
    }

    if (!create) {
      if (this.expiredCodes.has(code)) {
        sendError(client, "expired", code);
      } else {
        sendError(client, "not-found", code);
      }
      return;
    }

    this.expiredCodes.delete(code);
    const room: RoomState = {
      code,
      host: client,
      guest: null,
      matched: false,
      createdAt: current,
      expiresAt: current + this.ttlMs,
    };
    this.rooms.set(code, room);
    this.clientRoom.set(client, code);
    sendJson(client, { type: "joined", code, role: "host", peers: 1 });
  }

  private handleLeave(client: SignalingClientLike, code: string): void {
    const activeCode = this.clientRoom.get(client);
    if (activeCode !== code) {
      sendError(client, "not-in-room", code);
      return;
    }
    this.removeClientFromRoom(client, code);
  }

  private handleRelay(
    client: SignalingClientLike,
    code: string,
    rawMessage: string,
  ): void {
    const activeCode = this.clientRoom.get(client);
    const room = this.rooms.get(code);
    if (!room || activeCode !== code) {
      sendError(client, "not-in-room", code);
      return;
    }

    const peer = room.host === client ? room.guest : room.host;
    if (!peer) {
      return;
    }

    // Sunucu içeriği yorumlamadan diğer eşe aynen iletir
    try {
      peer.send(rawMessage);
    } catch {
      // Diğer eş bağlantısı kapanmış olabilir
    }
  }

  private removeClientFromRoom(client: SignalingClientLike, code: string): void {
    this.clientRoom.delete(client);
    const room = this.rooms.get(code);
    if (!room) {
      return;
    }

    const other = room.host === client ? room.guest : room.host;
    if (room.host === client) {
      room.host = null;
    } else if (room.guest === client) {
      room.guest = null;
    }

    if (other) {
      sendJson(other, { type: "peer-left", code });
    }

    // Oda boşaldıysa veya eşleşme tamamlandıktan sonra biri ayrıldıysa odayı kapat
    if ((!room.host && !room.guest) || room.matched) {
      if (other) {
        this.clientRoom.delete(other);
      }
      this.rooms.delete(code);
      this.expiredCodes.set(code, this.now() + this.ttlMs);
    }
  }
}
