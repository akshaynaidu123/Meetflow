import { WebSocket } from "ws";

const ALLOWED_MESSAGE_TYPES = new Set(["offer", "answer", "ice", "chat", "state", "reaction", "raise-hand", "leave"]);
const BROADCAST_MESSAGE_TYPES = new Set(["chat", "state", "reaction", "raise-hand", "leave"]);

export function attachRoomSignaling(webSocketServer, { maxParticipants = 100 } = {}) {
  const rooms = new Map();

  function send(socket, message) {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }

  function broadcast(room, message, excludedId) {
    for (const [participantId, socket] of rooms.get(room) || []) {
      if (participantId !== excludedId) send(socket, message);
    }
  }

  webSocketServer.on("connection", (socket, { room, participantId }) => {
    const peers = rooms.get(room) || new Map();
    if (peers.has(participantId)) {
      socket.close(1008, "Participant is already connected.");
      return;
    }
    if (peers.size >= maxParticipants) {
      send(socket, { type: "error", message: `This room has reached the supported limit of ${maxParticipants} participants.` });
      socket.close(1013, "Room is full.");
      return;
    }

    const existing = [...peers.keys()];
    peers.set(participantId, socket);
    rooms.set(room, peers);
    send(socket, { type: "existing-peers", peers: existing });
    broadcast(room, { type: "peer-joined", peerId: participantId }, participantId);

    socket.on("message", raw => {
      let message;
      try {
        message = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (!message || typeof message !== "object" || !ALLOWED_MESSAGE_TYPES.has(message.type)) return;
      message.from = participantId;

      if (message.target) {
        const target = peers.get(String(message.target));
        if (target) send(target, message);
        return;
      }
      if (message.type === "chat") {
        if (typeof message.message !== "string") return;
        message.message = message.message.trim().slice(0, 1000);
        if (!message.message) return;
      }
      if (BROADCAST_MESSAGE_TYPES.has(message.type)) broadcast(room, message, participantId);
    });

    socket.on("close", () => {
      if (peers.get(participantId) !== socket) return;
      peers.delete(participantId);
      if (peers.size === 0) rooms.delete(room);
      broadcast(room, { type: "peer-left", peerId: participantId }, participantId);
    });
  });

  return rooms;
}
