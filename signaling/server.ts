import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { WebSocketServer, type RawData } from "ws";
import { getClientIp } from "./client-ip";
import { MAX_MESSAGE_BYTES, RoomManager } from "./rooms";

const parsedPort = Number.parseInt(process.env.PORT ?? "8787", 10);
const PORT = Number.isFinite(parsedPort) ? parsedPort : 8787;
const HOST = process.env.HOST ?? "0.0.0.0";
const PRUNE_INTERVAL_MS = 30 * 1000;
// Render / Fly.io gibi bir proxy arkasında x-forwarded-for okunur.
// Sunucu doğrudan internete açıksa TRUST_PROXY=false verin (başlık sahte yazılabilir).
const TRUST_PROXY = process.env.TRUST_PROXY !== "false";

function handleHttpRequest(req: IncomingMessage, res: ServerResponse): void {
  const pathname = (req.url ?? "/").split("?")[0];
  if ((req.method === "GET" || req.method === "HEAD") && pathname === "/health") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(req.method === "HEAD" ? undefined : JSON.stringify({ status: "ok" }));
    return;
  }
  res.writeHead(404, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify({ error: "not-found" }));
}

const manager = new RoomManager();
const server = createServer(handleHttpRequest);
const wss = new WebSocketServer({
  server,
  maxPayload: MAX_MESSAGE_BYTES + 1024,
});

const pruneTimer = setInterval(() => {
  manager.pruneExpired();
}, PRUNE_INTERVAL_MS);

server.listen(PORT, HOST, () => {
  const addr = server.address();
  const display =
    typeof addr === "string" ? addr : `${addr?.address ?? HOST}:${addr?.port ?? PORT}`;
  console.log(`[drift-signaling] Dinleniyor: ws://${display} (health: /health)`);
});

wss.on("connection", (ws, req) => {
  const clientIp = getClientIp(req, TRUST_PROXY);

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
    manager.handleMessage(ws, text, clientIp);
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
    server.close(() => {
      process.exit(0);
    });
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
