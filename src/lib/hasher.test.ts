import { describe, expect, it } from "vitest";
import { createSha256Hasher } from "./hasher";

describe("hasher", () => {
  it("computes the standard SHA-256 for empty input", async () => {
    const hasher = await createSha256Hasher();
    expect(hasher.digestHex()).toBe(
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    );
  });

  it("computes identical SHA-256 across streamed chunks", async () => {
    const encoder = new TextEncoder();
    const part1 = encoder.encode("merhaba ");
    const part2 = encoder.encode("drift");

    const streamed = await createSha256Hasher();
    streamed.update(part1);
    streamed.update(part2);

    const single = await createSha256Hasher();
    single.update(encoder.encode("merhaba drift"));

    const streamedHex = streamed.digestHex();
    const singleHex = single.digestHex();

    expect(streamedHex).toBe(singleHex);
    expect(streamedHex).toMatch(/^[0-9a-f]{64}$/);
  });

  it("matches known SHA-256 test vector for 'abc'", async () => {
    const hasher = await createSha256Hasher();
    hasher.update(new TextEncoder().encode("abc"));
    expect(hasher.digestHex()).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("throws if update or digestHex is called after finalization", async () => {
    const hasher = await createSha256Hasher();
    hasher.digestHex();
    expect(() => hasher.update(new Uint8Array([1]))).toThrow();
    expect(() => hasher.digestHex()).toThrow();
  });
});
