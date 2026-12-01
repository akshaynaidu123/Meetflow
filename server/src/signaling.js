import { WebSocket } from "ws";
import { onMeetingEnded } from "./meeting-lifecycle-events.js";

const ALLOWED_MESSAGE_TYPES = new Set([
  "offer", "answer", "ice", "chat", "state", "reaction", "raise-hand", "leave",
  "caption", "recording", "poll-refresh", "notes-refresh", "whiteboard-stroke", "whiteboard-text", "whiteboard-clear"
]);
const BROADCAST_MESSAGE_TYPES = new Set([
  "chat", "state", "reaction", "raise-hand", "leave", "caption", "recording", "poll-refresh", "notes-refresh",
  "whiteboard-stroke", "whiteboard-text", "whiteboard-clear"
]);
const ALLOWED_REACTIONS = new Set([
  String.fromCodePoint(0x1f44d),
  String.fromCodePoint(0x2764, 0xfe0f),
  String.fromCodePoint(0x1f44f),
  String.fromCodePoint(0x1f602),
  String.fromCodePoint(0x1f389)
]);
const MAX_WHITEBOARD_STROKES = 100;
const MAX_WHITEBOARD_POINTS = 120;
const MAX_CHAT_HISTORY = 50;

function cleanName(value, fallback = "Guest") {
  if (typeof value !== "string") return fallback;
  const name = value.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().replace(/\s+/g, " ").slice(0, 60);
  return name || fallback;
}

function cleanStroke(stroke) {
  if (!stroke || typeof stroke !== "object" || !Array.isArray(stroke.points) || stroke.points.length < 1 || stroke.points.length > MAX_WHITEBOARD_POINTS) return null;
  if (!/^#[0-9a-f]{6}$/i.test(stroke.color || "") || !Number.isFinite(stroke.width) || stroke.width < 1 || stroke.width > 24) return null;
  const points = [];
  for (const point of stroke.points) {
    if (!point || !Number.isFinite(point.x) || !Number.isFinite(point.y) || point.x < 0 || point.x > 1 || point.y < 0 || point.y > 1) return null;
    points.push({ x: point.x, y: point.y });
  }
  return { color: stroke.color, width: stroke.width, points };
}

function cleanWhiteboardText(item) {
  if (!item || typeof item !== "object" || !Number.isFinite(item.x) || !Number.isFinite(item.y) || item.x < 0 || item.x > 1 || item.y < 0 || item.y > 1) return null;
  if (typeof item.text !== "string" || !/^#[0-9a-f]{6}$/i.test(item.color || "")) return null;
  const text = item.text.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 160);
  return text ? { kind: "text", x: item.x, y: item.y, text, color: item.color } : null;
}

export function attachRoomSignaling(webSocketServer, { maxParticipants = 100 } = {}) {
  const rooms = new Map();
  const whiteboards = new Map();
  const chatHistory = new Map();
  const endedRooms = new Map();

  function send(socket, message) {
    if (socket.readyState !== WebSocket.OPEN) return;
    try { socket.send(JSON.stringify(message)); } catch { /* A closing client will learn the persisted status on reconnect. */ }
  }

  function broadcast(room, message, excludedId) {
    for (const [participantId, participant] of rooms.get(room) || []) {
      if (participantId !== excludedId) send(participant.socket, message);
    }
  }

  webSocketServer.on("connection", (socket, { room, participantId, displayName, isHost }) => {
    const terminated = endedRooms.get(room);
    if (terminated) {
      send(socket, terminated);
      socket.close(4001, "Meeting has ended.");
      return;
    }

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
    const participant = {
      socket,
      name: cleanName(displayName),
      muted: true,
      cameraOff: true,
      raised: false,
      isHost: Boolean(isHost)
    };
    peers.set(participantId, participant);
    rooms.set(room, peers);
    send(socket, {
      type: "existing-peers",
      peers: existing,
      self: { id: participantId, name: participant.name, isHost: participant.isHost },
      participants: [...peers.entries()].filter(([id]) => id !== participantId).map(([id, info]) => ({
        id, name: info.name, muted: info.muted, cameraOff: info.cameraOff, raised: info.raised, isHost: info.isHost
      })),
      whiteboard: whiteboards.get(room) || [],
      chatHistory: chatHistory.get(room) || []
    });
    broadcast(room, {
      type: "peer-joined", peerId: participantId,
      participant: { id: participantId, name: participant.name, muted: participant.muted, cameraOff: participant.cameraOff, raised: participant.raised, isHost: participant.isHost }
    }, participantId);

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
        if (target) send(target.socket, message);
        return;
      }
      const sender = peers.get(participantId);
      if (!sender) return;
      if (message.type === "state") {
        sender.name = cleanName(message.name, sender.name);
        sender.muted = Boolean(message.muted);
        sender.cameraOff = Boolean(message.cameraOff);
        sender.raised = Boolean(message.raised);
        sender.presenting = Boolean(message.presenting);
        message = { type: "state", from: participantId, name: sender.name, muted: sender.muted, cameraOff: sender.cameraOff, raised: sender.raised, presenting: sender.presenting, isHost: sender.isHost };
      }
      if (message.type === "chat") {
        if (typeof message.message !== "string") return;
        message.message = message.message.trim().slice(0, 1000);
        if (!message.message) return;
        message.name = sender.name;
        message.time = new Date().toISOString();
        const history = chatHistory.get(room) || [];
        history.push({ type: "chat", from: participantId, name: sender.name, message: message.message, time: message.time });
        if (history.length > MAX_CHAT_HISTORY) history.splice(0, history.length - MAX_CHAT_HISTORY);
        chatHistory.set(room, history);
      }
      if (message.type === "reaction") {
        if (!ALLOWED_REACTIONS.has(message.emoji)) return;
        message = { type: "reaction", from: participantId, name: sender.name, emoji: message.emoji };
      }
      if (message.type === "raise-hand") {
        sender.raised = Boolean(message.raised);
        message = { type: "raise-hand", from: participantId, name: sender.name, raised: sender.raised };
      }
      if (message.type === "caption") {
        if (typeof message.text !== "string") return;
        const text = message.text.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 280);
        if (!text) return;
        message = { type: "caption", from: participantId, name: sender.name, text };
      }
      if (message.type === "recording") {
        message = { type: "recording", from: participantId, name: sender.name, active: Boolean(message.active) };
      }
      if (message.type === "poll-refresh") {
        message = { type: "poll-refresh", from: participantId };
      }
      if (message.type === "whiteboard-stroke") {
        const stroke = cleanStroke(message.stroke);
        if (!stroke) return;
        const strokes = whiteboards.get(room) || [];
        strokes.push(stroke);
        if (strokes.length > MAX_WHITEBOARD_STROKES) strokes.splice(0, strokes.length - MAX_WHITEBOARD_STROKES);
        whiteboards.set(room, strokes);
        message = { type: "whiteboard-stroke", from: participantId, stroke };
      }
      if (message.type === "whiteboard-text") {
        const item = cleanWhiteboardText(message.item);
        if (!item) return;
        const strokes = whiteboards.get(room) || [];
        strokes.push(item);
        if (strokes.length > MAX_WHITEBOARD_STROKES) strokes.splice(0, strokes.length - MAX_WHITEBOARD_STROKES);
        whiteboards.set(room, strokes);
        message = { type: "whiteboard-text", from: participantId, item };
      }
      if (message.type === "whiteboard-clear") {
        if (!sender.isHost) return;
        whiteboards.delete(room);
        message = { type: "whiteboard-clear", from: participantId };
      }
      if (BROADCAST_MESSAGE_TYPES.has(message.type)) broadcast(room, message, participantId);
    });

    socket.on("close", () => {
      if (peers.get(participantId)?.socket !== socket) return;
      peers.delete(participantId);
      if (peers.size === 0) {
        rooms.delete(room);
        whiteboards.delete(room);
        chatHistory.delete(room);
      }
      broadcast(room, { type: "peer-left", peerId: participantId }, participantId);
    });
  });

  const unsubscribeMeetingEnded = onMeetingEnded(event => {
    const room = String(event.roomCode || "").toUpperCase();
    if (!/^[A-Z0-9]{8}$/.test(room)) return;
    const notification = {
      type: "meeting-ended",
      meetingId: String(event.meetingId),
      reason: event.reason === "host_ended" ? event.reason : "host_ended",
      endedAt: event.endedAt
    };
    endedRooms.delete(room);
    endedRooms.set(room, notification);
    if (endedRooms.size > 1000) endedRooms.delete(endedRooms.keys().next().value);

    for (const participant of rooms.get(room)?.values() || []) {
      send(participant.socket, notification);
      if (participant.socket.readyState === WebSocket.OPEN) {
        try { participant.socket.close(4001, "Meeting has ended."); } catch { /* The persisted ended state blocks reconnects. */ }
      }
    }
  });
  webSocketServer.once("close", unsubscribeMeetingEnded);

  return rooms;
}
