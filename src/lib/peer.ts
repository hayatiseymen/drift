import type { SignalingRole, SignalingTransport } from "./signaling-client";
import { signalingErrorToTurkish } from "./signaling-client";
import type { DataChannelLike } from "./transfer";

export const ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
  { urls: "stun:stun.cloudflare.com:3478" },
];

export const ICE_TIMEOUT_MS = 15_000;
export const ICE_DISCONNECT_GRACE_MS = 5_000;

export const ICE_TIMEOUT_ERROR_MESSAGE =
  "Bağlantı kurulamadı. v1'de iki cihaz aynı ağda olmalı.";

export const PEER_DISCONNECTED_ERROR_MESSAGE = "Bağlantı kesildi.";

export interface IceCandidateEventLike {
  candidate: { toJSON?: () => RTCIceCandidateInit } | RTCIceCandidateInit | null;
}

export interface DataChannelEventLike {
  channel: DataChannelLike;
}

export interface PeerConnectionLike {
  readonly connectionState: RTCPeerConnectionState;
  readonly iceConnectionState: RTCIceConnectionState;
  onicecandidate: ((event: IceCandidateEventLike) => void) | null;
  ondatachannel: ((event: DataChannelEventLike) => void) | null;
  onconnectionstatechange: (() => void) | null;
  oniceconnectionstatechange: (() => void) | null;
  createDataChannel(label: string, options?: RTCDataChannelInit): DataChannelLike;
  createOffer(): Promise<RTCSessionDescriptionInit>;
  createAnswer(): Promise<RTCSessionDescriptionInit>;
  setLocalDescription(desc: RTCSessionDescriptionInit): Promise<void>;
  setRemoteDescription(desc: RTCSessionDescriptionInit): Promise<void>;
  addIceCandidate(candidate: RTCIceCandidateInit): Promise<void>;
  close(): void;
}

export interface EstablishedPeer {
  pc: PeerConnectionLike;
  channel: DataChannelLike;
  close(): void;
}

export interface EstablishPeerOptions {
  signaling: SignalingTransport;
  code: string;
  role: SignalingRole;
  iceTimeoutMs?: number;
  signal?: AbortSignal;
  createPeerConnection?: (config: RTCConfiguration) => PeerConnectionLike;
  onPhaseChange?: (phase: "waiting-peer" | "negotiating" | "connected") => void;
}

function defaultCreatePeerConnection(
  config: RTCConfiguration,
): PeerConnectionLike {
  return new RTCPeerConnection(config) as unknown as PeerConnectionLike;
}

export function establishPeerConnection(
  options: EstablishPeerOptions,
): Promise<EstablishedPeer> {
  const {
    signaling,
    code,
    role,
    iceTimeoutMs = ICE_TIMEOUT_MS,
    signal,
    createPeerConnection = defaultCreatePeerConnection,
    onPhaseChange,
  } = options;

  return new Promise<EstablishedPeer>((resolve, reject) => {
    let settled = false;
    let negotiationStarted = false;
    let remoteDescriptionSet = false;
    let iceTimer: ReturnType<typeof setTimeout> | null = null;
    let channel: DataChannelLike | null = null;
    const pendingIceCandidates: RTCIceCandidateInit[] = [];

    const pc = createPeerConnection({ iceServers: ICE_SERVERS });

    const cleanupSignalingListeners = () => {
      offMessage();
      offClose();
      signal?.removeEventListener("abort", onAbort);
      if (iceTimer !== null) {
        clearTimeout(iceTimer);
        iceTimer = null;
      }
    };

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      cleanupSignalingListeners();
      pc.onicecandidate = null;
      pc.ondatachannel = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        // yoksay
      }
      reject(err);
    };

    const tryComplete = () => {
      if (settled || !channel) return;
      const peerConnected =
        pc.connectionState === "connected" ||
        pc.iceConnectionState === "connected" ||
        pc.iceConnectionState === "completed";
      if (peerConnected && channel.readyState === "open") {
        settled = true;
        cleanupSignalingListeners();
        pc.onconnectionstatechange = null;
        pc.oniceconnectionstatechange = null;
        // Eşleşme bitti; sinyalizasyondan ayrıl ve kapat
        try {
          signaling.send({ type: "leave", code });
        } catch {
          // Zaten kapanmış olabilir
        }
        signaling.close();
        onPhaseChange?.("connected");
        const establishedChannel = channel;
        resolve({
          pc,
          channel: establishedChannel,
          close() {
            try {
              pc.close();
            } catch {
              // yoksay
            }
          },
        });
      }
    };

    const attachChannel = (ch: DataChannelLike) => {
      channel = ch;
      ch.binaryType = "arraybuffer";
      const onOpen = () => {
        tryComplete();
      };
      // Standart RTCDataChannel open olayı
      (ch as unknown as { addEventListener: (t: string, cb: () => void, opt?: { once?: boolean }) => void }).addEventListener(
        "open",
        onOpen,
        { once: true },
      );
      tryComplete();
    };

    const startIceTimeout = () => {
      if (negotiationStarted) return;
      negotiationStarted = true;
      onPhaseChange?.("negotiating");
      iceTimer = setTimeout(() => {
        fail(new Error(ICE_TIMEOUT_ERROR_MESSAGE));
      }, iceTimeoutMs);
    };

    const flushPendingIce = async () => {
      while (pendingIceCandidates.length > 0) {
        const candidate = pendingIceCandidates.shift();
        if (candidate) {
          await pc.addIceCandidate(candidate);
        }
      }
    };

    const handleStateChange = () => {
      if (settled) return;
      if (
        pc.connectionState === "failed" ||
        pc.iceConnectionState === "failed"
      ) {
        fail(new Error(ICE_TIMEOUT_ERROR_MESSAGE));
        return;
      }
      tryComplete();
    };

    pc.onconnectionstatechange = handleStateChange;
    pc.oniceconnectionstatechange = handleStateChange;

    pc.onicecandidate = (event) => {
      if (settled || !event.candidate) return;
      const payload =
        "toJSON" in event.candidate && typeof event.candidate.toJSON === "function"
          ? event.candidate.toJSON()
          : event.candidate;
      try {
        signaling.send({ type: "ice", code, payload });
      } catch {
        // Sinyalizasyon kapanmış olabilir
      }
    };

    if (role === "guest") {
      pc.ondatachannel = (event) => {
        attachChannel(event.channel);
      };
      startIceTimeout();
    } else {
      onPhaseChange?.("waiting-peer");
    }

    const startHostOffer = async () => {
      try {
        startIceTimeout();
        const dc = pc.createDataChannel("drift", { ordered: true });
        attachChannel(dc);
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        signaling.send({ type: "offer", code, payload: offer });
      } catch (err) {
        fail(
          err instanceof Error
            ? err
            : new Error("WebRTC teklifi oluşturulamadı."),
        );
      }
    };

    const offMessage = signaling.onMessage((msg) => {
      if (settled) return;

      if (msg.type === "error") {
        fail(new Error(signalingErrorToTurkish(msg.reason)));
        return;
      }

      if (msg.type === "peer-left") {
        // Offer/answer tamamlandıysa diğer taraf bağlanıp sinyalizasyondan ayrılmış olabilir;
        // bağlantının sonucuna WebRTC durumu ve 15 sn zaman aşımı karar verir.
        if (remoteDescriptionSet) {
          return;
        }
        fail(new Error("Diğer cihaz eşleşme tamamlanmadan ayrıldı."));
        return;
      }

      if (msg.type === "peer-joined" && role === "host") {
        void startHostOffer();
        return;
      }

      if (msg.type === "offer" && role === "guest") {
        void (async () => {
          try {
            await pc.setRemoteDescription(msg.payload);
            remoteDescriptionSet = true;
            await flushPendingIce();
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            signaling.send({ type: "answer", code, payload: answer });
          } catch (err) {
            fail(
              err instanceof Error
                ? err
                : new Error("WebRTC yanıtı oluşturulamadı."),
            );
          }
        })();
        return;
      }

      if (msg.type === "answer" && role === "host") {
        void (async () => {
          try {
            await pc.setRemoteDescription(msg.payload);
            remoteDescriptionSet = true;
            await flushPendingIce();
          } catch (err) {
            fail(
              err instanceof Error
                ? err
                : new Error("WebRTC yanıtı işlenemedi."),
            );
          }
        })();
        return;
      }

      if (msg.type === "ice") {
        if (!remoteDescriptionSet) {
          pendingIceCandidates.push(msg.payload);
        } else {
          void pc.addIceCandidate(msg.payload).catch(() => {
            // Geçersiz veya geç gelen adayları yoksay
          });
        }
      }
    });

    const offClose = signaling.onClose((reason) => {
      if (!settled && !remoteDescriptionSet) {
        fail(new Error(reason || "Eşleşme sunucusuyla bağlantı kesildi."));
      }
    });

    const onAbort = () => {
      fail(new DOMException("Eşleşme iptal edildi.", "AbortError"));
    };

    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isTerminalPeerState(pc: PeerConnectionLike): boolean {
  return (
    pc.iceConnectionState === "failed" ||
    pc.iceConnectionState === "closed" ||
    pc.connectionState === "failed" ||
    pc.connectionState === "closed"
  );
}

function isDisconnectedPeerState(pc: PeerConnectionLike): boolean {
  return (
    pc.iceConnectionState === "disconnected" ||
    pc.connectionState === "disconnected"
  );
}

/**
 * Kurulmuş WebRTC bağlantısında ICE / connectionState kopmalarını izler.
 * `failed`/`closed` hemen, `disconnected` ise `graceMs` içinde toparlanmazsa
 * `onDisconnect` çağrılır. Dönen fonksiyon izleyiciyi temizler.
 */
export function watchPeerDisconnect(
  pc: PeerConnectionLike,
  onDisconnect: () => void,
  graceMs = ICE_DISCONNECT_GRACE_MS,
): () => void {
  let active = true;
  let graceTimer: ReturnType<typeof setTimeout> | null = null;

  const clearGraceTimer = () => {
    if (graceTimer !== null) {
      clearTimeout(graceTimer);
      graceTimer = null;
    }
  };

  const cleanup = () => {
    active = false;
    clearGraceTimer();
    if (pc.oniceconnectionstatechange === evaluate) {
      pc.oniceconnectionstatechange = null;
    }
    if (pc.onconnectionstatechange === evaluate) {
      pc.onconnectionstatechange = null;
    }
  };

  const triggerDisconnect = () => {
    if (!active) return;
    cleanup();
    onDisconnect();
  };

  const evaluate = () => {
    if (!active) return;
    if (isTerminalPeerState(pc)) {
      triggerDisconnect();
      return;
    }
    if (isDisconnectedPeerState(pc)) {
      if (graceTimer === null) {
        graceTimer = setTimeout(() => {
          graceTimer = null;
          if (!active) return;
          if (isTerminalPeerState(pc) || isDisconnectedPeerState(pc)) {
            triggerDisconnect();
          }
        }, graceMs);
      }
      return;
    }
    clearGraceTimer();
  };

  pc.oniceconnectionstatechange = evaluate;
  pc.onconnectionstatechange = evaluate;
  evaluate();

  return cleanup;
}
