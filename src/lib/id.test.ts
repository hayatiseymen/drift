import { describe, expect, it } from "vitest";
import { generateId } from "./id";

const UUID_V4_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("generateId", () => {
  it("crypto.randomUUID mevcutsa onu kullanır", () => {
    const id = generateId({
      randomUUID: () => "11111111-2222-4333-8444-555555555555",
    });
    expect(id).toBe("11111111-2222-4333-8444-555555555555");
  });

  it("randomUUID yoksa (güvenli olmayan HTTP LAN bağlamı) getRandomValues ile geçerli UUID v4 üretir", () => {
    const id = generateId({
      getRandomValues: (arr) => globalThis.crypto.getRandomValues(arr),
    });
    expect(id).toMatch(UUID_V4_REGEX);
  });
});
