import { describe, expect, it } from "vitest";
import {
  generateRoomCode,
  isValidRoomCode,
  normalizeRoomCode,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_LENGTH,
} from "./room-code";

describe("room-code", () => {
  it("excludes ambiguous characters (0, O, 1, I, L) from the alphabet", () => {
    for (const forbidden of ["0", "O", "1", "I", "L"]) {
      expect(ROOM_CODE_ALPHABET).not.toContain(forbidden);
    }
  });

  it("generates valid 6-character codes", () => {
    for (let i = 0; i < 100; i++) {
      const code = generateRoomCode();
      expect(code).toHaveLength(ROOM_CODE_LENGTH);
      expect(isValidRoomCode(code)).toBe(true);
    }
  });

  it("validates and rejects codes according to SPEC rules", () => {
    expect(isValidRoomCode("A2B3C4")).toBe(true);
    expect(isValidRoomCode("ABCDEF")).toBe(true);

    // Wrong length
    expect(isValidRoomCode("A2B3C")).toBe(false);
    expect(isValidRoomCode("A2B3C45")).toBe(false);

    // Lowercase (must be normalized first)
    expect(isValidRoomCode("a2b3c4")).toBe(false);

    // Forbidden characters
    expect(isValidRoomCode("A2B3C0")).toBe(false);
    expect(isValidRoomCode("A2B3CO")).toBe(false);
    expect(isValidRoomCode("A2B3C1")).toBe(false);
    expect(isValidRoomCode("A2B3CI")).toBe(false);
    expect(isValidRoomCode("A2B3CL")).toBe(false);
  });

  it("normalizes whitespace and casing", () => {
    expect(normalizeRoomCode("  a2b3c4  ")).toBe("A2B3C4");
  });
});
