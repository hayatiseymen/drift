export const ROOM_CODE_LENGTH = 6;
// 0/O ve 1/I/L gibi karışan karakterler hariç
export const ROOM_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

const ALPHABET_SET = new Set(ROOM_CODE_ALPHABET.split(""));

export function generateRoomCode(
  getRandomValues: (array: Uint8Array) => Uint8Array = (arr) =>
    globalThis.crypto.getRandomValues(arr),
): string {
  const alphabetLen = ROOM_CODE_ALPHABET.length;
  // Modulo sapmasını (bias) önlemek için reddetme örneklemesi
  const maxUnbiased = Math.floor(256 / alphabetLen) * alphabetLen;
  const result: string[] = [];
  const buf = new Uint8Array(16);

  while (result.length < ROOM_CODE_LENGTH) {
    getRandomValues(buf);
    for (let i = 0; i < buf.length && result.length < ROOM_CODE_LENGTH; i++) {
      const byte = buf[i];
      if (byte !== undefined && byte < maxUnbiased) {
        const ch = ROOM_CODE_ALPHABET[byte % alphabetLen];
        if (ch !== undefined) {
          result.push(ch);
        }
      }
    }
  }

  return result.join("");
}

export function normalizeRoomCode(input: string): string {
  return input.trim().toUpperCase();
}

export function isValidRoomCode(code: string): boolean {
  if (code.length !== ROOM_CODE_LENGTH) {
    return false;
  }
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === undefined || !ALPHABET_SET.has(ch)) {
      return false;
    }
  }
  return true;
}
