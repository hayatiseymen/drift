import { describe, expect, it } from "vitest";
import * as shared from "../src/lib/room-code";
import * as local from "./room-code";

describe("signaling/room-code.ts (bağımsız kopya)", () => {
  it("istemci tarafı room-code.ts ile aynı sabitleri kullanır", () => {
    expect(local.ROOM_CODE_ALPHABET).toBe(shared.ROOM_CODE_ALPHABET);
    expect(local.ROOM_CODE_LENGTH).toBe(shared.ROOM_CODE_LENGTH);
  });

  it("üretilen kodları geçerli sayar, geçersizleri reddeder", () => {
    for (let i = 0; i < 50; i++) {
      const code = shared.generateRoomCode();
      expect(local.isValidRoomCode(code)).toBe(true);
    }
    expect(local.isValidRoomCode("ABC10O")).toBe(false);
    expect(local.isValidRoomCode("ABCDE")).toBe(false);
    expect(local.normalizeRoomCode(" abcdef ")).toBe("ABCDEF");
  });
});
