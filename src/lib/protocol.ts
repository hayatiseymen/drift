export const CHUNK_SIZE = 16 * 1024; // 16 KiB
export const HIGH_WATER_MARK = 1024 * 1024; // 1 MiB
export const LOW_WATER_MARK = 256 * 1024; // 256 KiB

export interface OfferFileMessage {
  kind: "offer-file";
  id: string;
  name: string;
  size: number;
  type: string;
  lastModified: number;
}

export interface AcceptMessage {
  kind: "accept";
  id: string;
}

export interface RejectMessage {
  kind: "reject";
  id: string;
}

export interface FileEndMessage {
  kind: "file-end";
  id: string;
  sha256: string;
}

export interface ResultMessage {
  kind: "result";
  id: string;
  ok: boolean;
}

export interface CancelMessage {
  kind: "cancel";
  id: string;
}

export type ControlMessage =
  | OfferFileMessage
  | AcceptMessage
  | RejectMessage
  | FileEndMessage
  | ResultMessage
  | CancelMessage;

export class ProtocolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProtocolError";
  }
}

const SHA256_HEX_REGEX = /^[0-9a-f]{64}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new ProtocolError(`Geçersiz alan: ${field} boş olmayan metin olmalı.`);
  }
  return value;
}

export function validateControlMessage(value: unknown): ControlMessage {
  if (!isRecord(value)) {
    throw new ProtocolError("Kontrol mesajı bir JSON nesnesi olmalı.");
  }

  const kind = value.kind;
  if (typeof kind !== "string") {
    throw new ProtocolError("Kontrol mesajında 'kind' alanı eksik veya geçersiz.");
  }

  const id = assertNonEmptyString(value.id, "id");

  switch (kind) {
    case "offer-file": {
      const name = assertNonEmptyString(value.name, "name");
      const size = value.size;
      if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) {
        throw new ProtocolError("Geçersiz alan: size negatif olmayan tam sayı olmalı.");
      }
      const type = value.type;
      if (typeof type !== "string") {
        throw new ProtocolError("Geçersiz alan: type metin olmalı.");
      }
      const lastModified = value.lastModified;
      if (
        typeof lastModified !== "number" ||
        !Number.isFinite(lastModified) ||
        lastModified < 0
      ) {
        throw new ProtocolError("Geçersiz alan: lastModified geçerli bir sayı olmalı.");
      }
      return { kind: "offer-file", id, name, size, type, lastModified };
    }
    case "accept":
      return { kind: "accept", id };
    case "reject":
      return { kind: "reject", id };
    case "file-end": {
      const sha256 = value.sha256;
      if (typeof sha256 !== "string" || !SHA256_HEX_REGEX.test(sha256)) {
        throw new ProtocolError(
          "Geçersiz alan: sha256 64 karakterli küçük harf hex olmalı.",
        );
      }
      return { kind: "file-end", id, sha256 };
    }
    case "result": {
      const ok = value.ok;
      if (typeof ok !== "boolean") {
        throw new ProtocolError("Geçersiz alan: ok mantıksal (boolean) olmalı.");
      }
      return { kind: "result", id, ok };
    }
    case "cancel":
      return { kind: "cancel", id };
    default:
      throw new ProtocolError(`Bilinmeyen kontrol mesajı türü: ${kind}`);
  }
}

export function encodeControlMessage(message: ControlMessage): string {
  const validated = validateControlMessage(message);
  return JSON.stringify(validated);
}

export function decodeControlMessage(raw: string): ControlMessage {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new ProtocolError("Kontrol mesajı geçerli JSON değil.");
  }
  return validateControlMessage(parsed);
}
