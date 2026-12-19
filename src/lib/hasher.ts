import { createSHA256 } from "hash-wasm";

export interface StreamingHasher {
  update(chunk: Uint8Array): void;
  digestHex(): string;
}

export async function createSha256Hasher(): Promise<StreamingHasher> {
  const hasher = await createSHA256();
  hasher.init();
  let finalized = false;

  return {
    update(chunk: Uint8Array): void {
      if (finalized) {
        throw new Error("Hash zaten sonlandırıldı; yeni parça eklenemez.");
      }
      hasher.update(chunk);
    },
    digestHex(): string {
      if (finalized) {
        throw new Error("Hash zaten sonlandırıldı.");
      }
      finalized = true;
      return hasher.digest("hex");
    },
  };
}
