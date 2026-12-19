export type SignalingRole = "host" | "guest";

export type SignalingIncomingMessage =
  | { type: "joined"; code: string; role: SignalingRole; peers: number }
  | { type: "peer-joined"; code: string }
  | { type: "peer-left"; code: string }
  | { type: "offer"; code: string; payload: RTCSessionDescriptionInit }
  | { type: "answer"; code: string; payload: RTCSessionDescriptionInit }
  | { type: "ice"; code: string; payload: RTCIceCandidateInit }
  | { type: "error"; code?: string; reason: string };

export interface SignalingTransport {
  send(message: Record<string, unknown>): void;
  onMessage(listener: (msg: SignalingIncomingMessage) => void): () => void;
  onClose(listener: (reason?: string) => void): () => void;
  close(): void;
}

export interface SignalingConnectOptions {
  timeoutMs?: number;
  retryDelayMs?: number;
  signal?: AbortSignal;
}

// Render ücretsiz plan cold-start (~30-50 sn) süresini karşılamak için 60 sn toplam bütçe.
export const DEFAULT_CONNECT_TIMEOUT_MS = 60_000;
export const DEFAULT_RETRY_DELAY_MS = 2_000;

export function getSignalingUrl(): string {
  const configured = process.env.NEXT_PUBLIC_SIGNALING_URL?.trim();
  if (configured) {
    return configured;
  }
  if (typeof window !== "undefined") {
    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    return `${protocol}//${window.location.hostname}:8787`;
  }
  return "ws://localhost:8787";
}

export function signalingErrorToTurkish(reason: string): string {
  switch (reason) {
    case "not-found":
      return "Bu oda kodu bulunamadı. Kodu kontrol edip tekrar deneyin.";
    case "room-full":
      return "Bu oda dolu. Aynı anda en fazla iki cihaz eşleşebilir.";
    case "expired":
      return "Oda kodunun süresi doldu veya eşleşme sona erdi.";
    case "invalid-code":
      return "Geçersiz oda kodu. 6 karakterli geçerli bir kod girin.";
    case "message-too-large":
      return "Sinyal mesajı izin verilen boyutu aştı.";
    case "RATE_LIMITED":
      return "Çok fazla deneme yaptınız. Lütfen bir dakika bekleyip tekrar deneyin.";
    case "not-in-room":
      return "Oda bağlantısı geçersiz. Lütfen yeniden deneyin.";
    default:
      return "Eşleşme sunucusuyla iletişimde bir hata oluştu.";
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseIncomingMessage(raw: string): SignalingIncomingMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.type !== "string") {
    return null;
  }

  switch (parsed.type) {
    case "joined":
      if (
        typeof parsed.code === "string" &&
        (parsed.role === "host" || parsed.role === "guest") &&
        typeof parsed.peers === "number"
      ) {
        return {
          type: "joined",
          code: parsed.code,
          role: parsed.role,
          peers: parsed.peers,
        };
      }
      return null;
    case "peer-joined":
      if (typeof parsed.code === "string") {
        return { type: "peer-joined", code: parsed.code };
      }
      return null;
    case "peer-left":
      if (typeof parsed.code === "string") {
        return { type: "peer-left", code: parsed.code };
      }
      return null;
    case "offer":
      if (typeof parsed.code === "string" && isRecord(parsed.payload)) {
        return {
          type: "offer",
          code: parsed.code,
          payload: parsed.payload as unknown as RTCSessionDescriptionInit,
        };
      }
      return null;
    case "answer":
      if (typeof parsed.code === "string" && isRecord(parsed.payload)) {
        return {
          type: "answer",
          code: parsed.code,
          payload: parsed.payload as unknown as RTCSessionDescriptionInit,
        };
      }
      return null;
    case "ice":
      if (typeof parsed.code === "string" && isRecord(parsed.payload)) {
        return {
          type: "ice",
          code: parsed.code,
          payload: parsed.payload as unknown as RTCIceCandidateInit,
        };
      }
      return null;
    case "error":
      if (typeof parsed.reason === "string") {
        return {
          type: "error",
          code: typeof parsed.code === "string" ? parsed.code : undefined,
          reason: parsed.reason,
        };
      }
      return null;
    default:
      return null;
  }
}

export class SignalingClient implements SignalingTransport {
  private readonly ws: WebSocket;
  private readonly messageListeners = new Set<(msg: SignalingIncomingMessage) => void>();
  private readonly closeListeners = new Set<(reason?: string) => void>();
  private closed = false;

  private constructor(ws: WebSocket) {
    this.ws = ws;

    this.ws.addEventListener("message", (event) => {
      if (typeof event.data !== "string") {
        return;
      }
      const msg = parseIncomingMessage(event.data);
      if (!msg) {
        return;
      }
      for (const listener of this.messageListeners) {
        listener(msg);
      }
    });

    this.ws.addEventListener("close", (event) => {
      if (this.closed) return;
      this.closed = true;
      const reason = event.reason || undefined;
      for (const listener of this.closeListeners) {
        listener(reason);
      }
    });

    this.ws.addEventListener("error", () => {
      if (this.closed) return;
      this.closed = true;
      for (const listener of this.closeListeners) {
        listener("Eşleşme sunucusuyla bağlantı kesildi.");
      }
    });
  }

  static connect(
    url: string = getSignalingUrl(),
    timeoutMsOrOptions: number | SignalingConnectOptions = DEFAULT_CONNECT_TIMEOUT_MS,
  ): Promise<SignalingClient> {
    const opts: SignalingConnectOptions =
      typeof timeoutMsOrOptions === "number"
        ? { timeoutMs: timeoutMsOrOptions }
        : timeoutMsOrOptions;
    const timeoutMs = opts.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    const retryDelayMs = opts.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    const signal = opts.signal;

    return new Promise<SignalingClient>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException("Bağlantı iptal edildi.", "AbortError"));
        return;
      }

      let settled = false;
      let activeWs: WebSocket | null = null;
      let attemptTimer: ReturnType<typeof setTimeout> | null = null;
      let retryTimer: ReturnType<typeof setTimeout> | null = null;
      const deadline = Date.now() + timeoutMs;

      const clearTimers = () => {
        if (attemptTimer !== null) {
          clearTimeout(attemptTimer);
          attemptTimer = null;
        }
        if (retryTimer !== null) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
      };

      const finishResolve = (client: SignalingClient) => {
        if (settled) return;
        settled = true;
        clearTimers();
        signal?.removeEventListener("abort", onAbort);
        resolve(client);
      };

      const finishReject = (err: Error) => {
        if (settled) return;
        settled = true;
        clearTimers();
        signal?.removeEventListener("abort", onAbort);
        if (activeWs) {
          try {
            activeWs.close();
          } catch {
            // yoksay
          }
          activeWs = null;
        }
        reject(err);
      };

      const onAbort = () => {
        finishReject(new DOMException("Bağlantı iptal edildi.", "AbortError"));
      };

      signal?.addEventListener("abort", onAbort, { once: true });

      const attempt = () => {
        if (settled) return;
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
          finishReject(
            new Error(
              "Eşleşme sunucusuna bağlanılamadı (zaman aşımı). Sunucunun çalıştığından emin olun.",
            ),
          );
          return;
        }

        let ws: WebSocket;
        try {
          ws = new WebSocket(url);
        } catch {
          finishReject(new Error(`Eşleşme sunucusuna bağlanılamadı (${url}).`));
          return;
        }

        activeWs = ws;
        let attemptDone = false;

        attemptTimer = setTimeout(() => {
          if (settled || attemptDone) return;
          attemptDone = true;
          finishReject(
            new Error(
              "Eşleşme sunucusuna bağlanılamadı (zaman aşımı). Sunucunun çalıştığından emin olun.",
            ),
          );
        }, remaining);

        const scheduleRetry = () => {
          if (settled || attemptDone) return;
          attemptDone = true;
          clearTimers();
          if (activeWs === ws) {
            activeWs = null;
          }
          try {
            ws.close();
          } catch {
            // yoksay
          }

          const remainingAfter = deadline - Date.now();
          if (remainingAfter <= 0) {
            finishReject(
              new Error(
                "Eşleşme sunucusuna bağlanılamadı. Sunucunun açık olduğundan emin olun.",
              ),
            );
            return;
          }

          retryTimer = setTimeout(() => {
            retryTimer = null;
            attempt();
          }, Math.min(retryDelayMs, remainingAfter));
        };

        ws.addEventListener(
          "open",
          () => {
            if (settled || attemptDone) return;
            attemptDone = true;
            activeWs = null;
            finishResolve(new SignalingClient(ws));
          },
          { once: true },
        );

        ws.addEventListener("error", scheduleRetry, { once: true });
        ws.addEventListener("close", scheduleRetry, { once: true });
      };

      attempt();
    });
  }

  join(code: string, create = false): Promise<{ role: SignalingRole; peers: number }> {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        offMsg();
        offClose();
      };

      const offMsg = this.onMessage((msg) => {
        if (msg.type === "joined" && msg.code === code) {
          cleanup();
          resolve({ role: msg.role, peers: msg.peers });
        } else if (msg.type === "error") {
          cleanup();
          reject(new Error(signalingErrorToTurkish(msg.reason)));
        }
      });

      const offClose = this.onClose(() => {
        cleanup();
        reject(new Error("Eşleşme sunucusuyla bağlantı kesildi."));
      });

      try {
        this.send(
          create
            ? { type: "join", code, create: true }
            : { type: "join", code },
        );
      } catch (err) {
        cleanup();
        reject(err instanceof Error ? err : new Error("Odaya katılınamadı."));
      }
    });
  }

  send(message: Record<string, unknown>): void {
    if (this.closed || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("Eşleşme sunucusu bağlantısı açık değil.");
    }
    this.ws.send(JSON.stringify(message));
  }

  onMessage(listener: (msg: SignalingIncomingMessage) => void): () => void {
    this.messageListeners.add(listener);
    return () => {
      this.messageListeners.delete(listener);
    };
  }

  onClose(listener: (reason?: string) => void): () => void {
    this.closeListeners.add(listener);
    return () => {
      this.closeListeners.delete(listener);
    };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.ws.close();
    } catch {
      // yoksay
    }
  }
}
