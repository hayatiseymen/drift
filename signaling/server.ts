import { WebSocketServer, type RawData } from "ws";
import { MAX_MESSAGE_BYTES, RoomManager } from "./rooms";

const PORT = Number.parseInt(process.env.PORT ?? "8787", 10);
const HOST = process.env.HOST ?? "0.0.0.0";
const PRUNE_INTERVAL_MS = 30 * 1000;

const manager = new RoomManager();
const wss = new WebSocketServer({
  host: HOST,
  port: Number.isFinite(PORT) ? PORT : 8787,
  maxPayload: MAX_MESSAGE_BYTES + 1024,
});

const pruneTimer = setInterval(() => {
  manager.pruneExpired();
}, PRUNE_INTERVAL_MS);

wss.on("listening", () => {
  const addr = wss.address();
  const display =
    typeof addr === "string" ? addr : `${addr?.address ?? HOST}:${addr?.port ?? PORT}`;
  console.log(`[drift-signaling] Dinleniyor: ws://${display}`);
});

wss.on("connection", (ws) => {
  ws.on("message", (data: RawData, isBinary: boolean) => {
    if (isBinary) {
      ws.send(JSON.stringify({ type: "error", reason: "invalid-message" }));
      return;
    }
    const text =
      typeof data === "string"
        ? data
        : Array.isArray(data)
          ? Buffer.concat(data).toString("utf8")
          : Buffer.from(data as ArrayBuffer).toString("utf8");
    manager.handleMessage(ws, text);
  });

  ws.on("close", () => {
    manager.handleDisconnect(ws);
  });

  ws.on("error", () => {
    manager.handleDisconnect(ws);
  });
});

function shutdown(): void {
  clearInterval(pruneTimer);
  wss.close(() => {
    process.exit(0);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
