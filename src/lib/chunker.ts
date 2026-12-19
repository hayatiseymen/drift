import { CHUNK_SIZE } from "./protocol";

export interface ChunkOptions {
  chunkSize?: number;
  signal?: AbortSignal;
}

export async function* chunkFile(
  file: Blob,
  options: ChunkOptions = {},
): AsyncGenerator<Uint8Array, void, void> {
  const chunkSize = options.chunkSize ?? CHUNK_SIZE;
  if (!Number.isSafeInteger(chunkSize) || chunkSize <= 0) {
    throw new RangeError("chunkSize pozitif bir tam sayı olmalı.");
  }

  let offset = 0;
  while (offset < file.size) {
    if (options.signal?.aborted) {
      throw new DOMException("Dosya okuma iptal edildi.", "AbortError");
    }

    const end = Math.min(offset + chunkSize, file.size);
    const slice = file.slice(offset, end);
    const buffer = await slice.arrayBuffer();
    yield new Uint8Array(buffer);
    offset = end;
  }
}
