export const LARGE_FILE_WARNING_BYTES = 500 * 1024 * 1024; // 500 MiB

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
