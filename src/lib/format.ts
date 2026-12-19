export const LARGE_FILE_WARNING_BYTES = 500 * 1024 * 1024; // 500 MiB
export const MEMORY_WARNING_BYTES = 200 * 1024 * 1024; // 200 MiB

export const MEMORY_SINK_WARNING_TEXT =
  "Bu tarayıcı dosyayı bellekte tutar, büyük dosyada sekme kapanabilir. Yine de kabul edebilir veya reddedebilirsiniz.";

/** MemorySink (bellekte tutan) modunda, 200 MiB üzeri tekliflerde uyarı gösterilmeli mi? */
export function shouldWarnMemoryMode(sizeBytes: number, usesMemorySink: boolean): boolean {
  return usesMemorySink && sizeBytes > MEMORY_WARNING_BYTES;
}

export type FileKind = "image" | "video" | "audio" | "document" | "archive" | "generic";

const EXTENSION_KINDS: Record<string, FileKind> = {
  jpg: "image", jpeg: "image", png: "image", gif: "image", webp: "image", heic: "image",
  heif: "image", svg: "image", bmp: "image", avif: "image", tiff: "image", raw: "image",
  mp4: "video", mov: "video", mkv: "video", avi: "video", webm: "video", m4v: "video",
  mp3: "audio", wav: "audio", flac: "audio", aac: "audio", ogg: "audio", m4a: "audio", opus: "audio",
  pdf: "document", doc: "document", docx: "document", txt: "document", rtf: "document",
  odt: "document", xls: "document", xlsx: "document", ppt: "document", pptx: "document",
  md: "document", csv: "document",
  zip: "archive", rar: "archive", "7z": "archive", tar: "archive", gz: "archive",
  tgz: "archive", bz2: "archive", xz: "archive",
};

export function getFileKind(fileName: string): FileKind {
  const dot = fileName.lastIndexOf(".");
  if (dot < 0 || dot === fileName.length - 1) return "generic";
  return EXTENSION_KINDS[fileName.slice(dot + 1).toLowerCase()] ?? "generic";
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KiB", "MiB", "GiB", "TiB"];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex++;
  }
  return `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${units[unitIndex]}`;
}

export function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) {
    return "0.00 MB/s";
  }
  const mbPerSec = bytesPerSecond / (1024 * 1024);
  return `${mbPerSec.toFixed(2)} MB/s`;
}

export function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) {
    return "—";
  }
  if (seconds < 1) {
    return "< 1 sn";
  }
  const rounded = Math.ceil(seconds);
  if (rounded < 60) {
    return `${rounded} sn`;
  }
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins} dk ${secs} sn`;
}

export function formatRoomCodeDisplay(code: string): string {
  if (code.length !== 6) return code;
  return `${code.slice(0, 3)} ${code.slice(3)}`;
}
