export interface IpSource {
  headers: Record<string, string | string[] | undefined>;
  socket: { remoteAddress?: string | undefined };
}

function normalizeIp(ip: string): string {
  const trimmed = ip.trim();
  return trimmed.startsWith("::ffff:") ? trimmed.slice(7) : trimmed;
}

/**
 * İstemci IP'sini döndürür. `trustProxy` açıkken `x-forwarded-for` başlığının
 * SON girdisi kullanılır (güvendiğimiz en yakın proxy'nin eklediği değer);
 * sol girdiler istemci tarafından sahte yazılabilir.
 */
export function getClientIp(req: IpSource, trustProxy = true): string {
  if (trustProxy) {
    const header = req.headers["x-forwarded-for"];
    const value = Array.isArray(header) ? header.join(",") : header;
    if (value) {
      const parts = value
        .split(",")
        .map((p) => p.trim())
        .filter((p) => p.length > 0);
      const last = parts[parts.length - 1];
      if (last) {
        return normalizeIp(last);
      }
    }
  }
  return normalizeIp(req.socket.remoteAddress ?? "unknown");
}
