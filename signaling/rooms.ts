import { isValidRoomCode, normalizeRoomCode } from "../src/lib/room-code";

export const ROOM_TTL_MS = 10 * 60 * 1000; // 10 dakika
export const MAX_ROOM_SIZE = 2;
export const MAX_MESSAGE_BYTES = 64 * 1024; // 64 KiB

export type SignalingErrorReason =
  | "invalid-message"
  | "message-too-large"
  | "invalid-code"
  | "not-found"
  | "room-full"
  | "expired"
  | "not-in-room";

export type RoomRole = "host" | "guest";

export interface SignalingClientLike {
  send(data: string): void;
}

export interface RoomManagerOptions {
  ttlMs?: number;
  now?: () => number;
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
): void {
  sendJson(client, code ? { type: "error", code, reason } : { type: "error", reason });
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

  constructor(options: RoomManagerOptions = {}) {
    this.ttlMs = options.ttlMs ?? ROOM_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  get roomCount(): number {
    return this.rooms.size;
  }

  pruneExpired(): void {
    const current = this.now();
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

  handleMessage(client: SignalingClientLike, rawMessage: string): void {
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
      case "join":
        this.handleJoin(client, rawCode, parsed.create === true);
        return;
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
