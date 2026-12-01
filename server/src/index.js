import { createServer } from "node:http";
import { WebSocketServer } from "ws";
import mongoose from "mongoose";
import { app } from "./app.js";
import { config } from "./config.js";
import { isDevelopmentOrigin } from "./cors.js";
import { connectToDatabase } from "./database.js";
import { Meeting, User } from "./models.js";
import { joinableMeetingFilter } from "./meeting-access.js";
import { verifySessionToken } from "./security.js";
import { attachRoomSignaling } from "./signaling.js";
import { closeServersGracefully } from "./lifecycle.js";
import { summarizeMongoConnectionError } from "./mongo-diagnostics.js";

const server = createServer(app);
const webSocketServer = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
attachRoomSignaling(webSocketServer);

function rejectUpgrade(socket, status = 401, message = "Unauthorized") {
  socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

function cookieValue(header, name) {
  for (const part of String(header || "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) {
      try {
        return decodeURIComponent(value.join("="));
      } catch {
        return "";
      }
    }
  }
  return "";
}

function isAllowedOrigin(origin, request) {
  if (!origin) return false;
  try {
    const originUrl = new URL(origin);
    if (config.clientOrigins.includes(originUrl.origin)) return true;
    if (config.nodeEnv !== "production" && isDevelopmentOrigin(origin)) return true;
    const forwardedProtocol = request.headers["x-forwarded-proto"]?.split(",")[0]?.trim();
    const requestProtocol = forwardedProtocol || (request.socket.encrypted ? "https" : "http");
    return originUrl.origin === `${requestProtocol}://${request.headers.host}`;
  } catch {
    return false;
  }
}

async function authorizeUpgrade(request) {
  const url = new URL(request.url, "http://localhost");
  const match = url.pathname.match(/^\/ws\/([A-Z0-9]{8})\/([A-Za-z0-9_-]{1,80})$/i);
  if (!match || !isAllowedOrigin(request.headers.origin, request)) return null;
  const claims = verifySessionToken(cookieValue(request.headers.cookie, config.sessionCookie), config.jwtSecret);
  if (!claims) return null;
  const [user, meeting] = await Promise.all([
    User.findById(claims.sub).select("_id displayName").lean(),
    Meeting.findOne(joinableMeetingFilter(match[1])).select("code owner").lean()
  ]);
  if (!user || !meeting) return null;
  return {
    room: meeting.code,
    participantId: match[2],
    displayName: user.displayName,
    isHost: String(meeting.owner) === String(user._id)
  };
}

server.on("upgrade", async (request, socket, head) => {
  try {
    const authorization = await authorizeUpgrade(request);
    if (!authorization) return rejectUpgrade(socket);
    webSocketServer.handleUpgrade(request, socket, head, client => {
      webSocketServer.emit("connection", client, authorization);
    });
  } catch (error) {
    console.error("WebSocket authorization failed:", error?.name || "Error", error?.code || "");
    rejectUpgrade(socket, 503, "Service Unavailable");
  }
});

async function start() {
  await connectToDatabase();
  server.listen(config.port, "0.0.0.0", () => {
    console.log(`Meetflow MERN server listening on port ${config.port} on 0.0.0.0.`);
  });
}

start().catch(error => {
  if (config.nodeEnv === "production") {
    console.error("Meetflow could not connect to MongoDB. Check cluster availability, database-user credentials, and Atlas Network Access for this Render service.");
  } else {
    console.error("Meetflow could not connect to MongoDB from this laptop. Check that the cluster is active, the database user in the local .env is valid, and Atlas Network Access allows this laptop's current public IP. Also check VPN, firewall, and DNS settings.");
  }
  console.error("MongoDB connection details:", summarizeMongoConnectionError(error));
  process.exitCode = 1;
});

let shutdownPromise;
function shutdown() {
  if (shutdownPromise) return;
  shutdownPromise = closeServersGracefully({
    httpServer: server,
    webSocketServer,
    disconnect: () => mongoose.disconnect()
  });
  shutdownPromise.then(({ forced }) => {
    if (forced) console.warn("Connections were forcibly closed after the graceful shutdown timeout.");
    process.exit(0);
  }).catch(error => {
    console.error("Graceful shutdown failed:", error?.name || "Error");
    process.exit(1);
  });
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
