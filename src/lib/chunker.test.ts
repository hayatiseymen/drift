import { describe, expect, it } from "vitest";
import { chunkFile } from "./chunker";
import { CHUNK_SIZE } from "./protocol";

describe("chunker", () => {
  it("yields 16 KiB chunks by default and preserves exact bytes", async () => {
    const totalSize = CHUNK_SIZE * 2 + 500;
    const data = new Uint8Array(totalSize);
    for (let i = 0; i < totalSize; i++) {
      data[i] = i % 251;
    }

    const blob = new Blob([data]);
    const chunks: Uint8Array[] = [];
    for await (const chunk of chunkFile(blob)) {
      chunks.push(chunk);
    }

    expect(chunks.length).toBe(3);
    expect(chunks[0]?.byteLength).toBe(CHUNK_SIZE);
    expect(chunks[1]?.byteLength).toBe(CHUNK_SIZE);
    expect(chunks[2]?.byteLength).toBe(500);

    const reconstructed = new Uint8Array(totalSize);
    let offset = 0;
    for (const chunk of chunks) {
      reconstructed.set(chunk, offset);
      offset += chunk.byteLength;
    }
    expect(reconstructed).toEqual(data);
  });

  it("yields zero chunks for an empty file", async () => {
    const blob = new Blob([]);
    const chunks: Uint8Array[] = [];
    for await (const chunk of chunkFile(blob)) {
      chunks.push(chunk);
    }
    expect(chunks).toEqual([]);
  });

  it("rejects invalid chunk sizes", async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3])]);
    await expect(async () => {
      for await (const _chunk of chunkFile(blob, { chunkSize: 0 })) {
        void _chunk;
      }
    }).rejects.toThrow(RangeError);
  });

  it("stops immediately when aborted", async () => {
    const blob = new Blob([new Uint8Array(CHUNK_SIZE * 3)]);
    const controller = new AbortController();
    let count = 0;

    await expect(async () => {
      for await (const _chunk of chunkFile(blob, { signal: controller.signal })) {
        void _chunk;
        count++;
        controller.abort();
      }
    }).rejects.toThrow();

    expect(count).toBe(1);
  });
});
