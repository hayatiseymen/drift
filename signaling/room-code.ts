// Sinyalizasyon sunucusu için bağımsız oda kodu doğrulaması.
// `signaling/` klasörü `src/` olmadan tek başına paketlenebilsin diye
// `src/lib/room-code.ts` içe aktarılmaz; sabitlerin eşleştiği
// `signaling/room-code.test.ts` ile doğrulanır.

export const ROOM_CODE_LENGTH = 6;
export const ROOM_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

const ALPHABET_SET = new Set(ROOM_CODE_ALPHABET.split(""));

export function normalizeRoomCode(input: string): string {
  return input.trim().toUpperCase();
}

export function isValidRoomCode(code: string): boolean {
  if (code.length !== ROOM_CODE_LENGTH) {
    return false;
  }
  for (const ch of code) {
    if (!ALPHABET_SET.has(ch)) {
      return false;
    }
  }
  return true;
}
