import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { WebSocket, WebSocketServer } from "ws";
import { attachRoomSignaling } from "../src/signaling.js";
import { queuePendingIceCandidate, takePendingIceCandidates } from "../../app/static/ice-candidate-queue.js";
import { closeServersGracefully } from "../src/lifecycle.js";

async function openSignalingHarness(maxParticipants = 100) {
  const server = createServer();
  const webSocketServer = new WebSocketServer({ noServer: true });
  const rooms = attachRoomSignaling(webSocketServer, { maxParticipants });
  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url, "http://localhost");
    const match = url.pathname.match(/^\/ws\/([A-Z0-9]{8})\/([A-Za-z0-9_-]{1,80})$/i);
    if (!match) return socket.destroy();
    webSocketServer.handleUpgrade(request, socket, head, client => {
      webSocketServer.emit("connection", client, {
        room: match[1].toUpperCase(), participantId: match[2],
        displayName: url.searchParams.get("name") || undefined,
        isHost: url.searchParams.get("host") === "true"
      });
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  return {
    server,
    rooms,
    webSocketServer,
    url: `ws://127.0.0.1:${address.port}/ws/AB12CD34`,
    async close() {
      const clients = [...webSocketServer.clients];
      const closed = clients.map(client => client.readyState === WebSocket.CLOSED
        ? Promise.resolve()
        : new Promise(resolve => client.once("close", resolve)));
      for (const client of clients) client.close();
      await Promise.all(closed);
      await new Promise(resolve => webSocketServer.close(resolve));
      await new Promise(resolve => server.close(resolve));
    }
  };
}

function nextMessage(socket) {
  return new Promise((resolve, reject) => {
    const cleanup = () => { socket.off("message", onMessage); socket.off("error", onError); };
    const onMessage = raw => {
      cleanup();
      try { resolve(JSON.parse(raw.toString())); }
      catch (error) { reject(error); }
    };
    const onError = error => { cleanup(); reject(error); };
    socket.once("message", onMessage);
    socket.once("error", onError);
  });
}

async function connect(url, participantId, { name, host = false } = {}) {
  const params = new URLSearchParams();
  if (name) params.set("name", name);
  if (host) params.set("host", "true");
  const socket = new WebSocket(`${url}/${participantId}${params.size ? `?${params}` : ""}`);
  const firstMessage = nextMessage(socket);
  await new Promise((resolve, reject) => {
    socket.once("open", resolve);
    socket.once("error", reject);
  });
  return { socket, initial: await firstMessage };
}

function sendAndReceive(sender, recipient, message) {
  const received = nextMessage(recipient);
  sender.send(JSON.stringify(message));
  return received;
}

function noMessageWithin(socket, timeoutMs = 40) {
  return new Promise(resolve => {
    const onMessage = () => { clearTimeout(timer); resolve(false); };
    const timer = setTimeout(() => { socket.off("message", onMessage); resolve(true); }, timeoutMs);
    socket.once("message", onMessage);
  });
}

test("room signaling announces peers, relays targeted WebRTC messages, sanitizes chat, and cleans up", async t => {
  const harness = await openSignalingHarness();
  t.after(() => harness.close());

  const alice = await connect(harness.url, "alice");
  assert.equal(alice.initial.type, "existing-peers");
  assert.deepEqual(alice.initial.peers, []);
  assert.equal(alice.initial.self.name, "Guest");

  const aliceSeesBob = nextMessage(alice.socket);
  const bob = await connect(harness.url, "bob");
  assert.deepEqual(bob.initial.peers, ["alice"]);
  assert.equal(bob.initial.participants[0].id, "alice");
  assert.deepEqual(await aliceSeesBob, {
    type: "peer-joined", peerId: "bob",
    participant: { id: "bob", name: "Guest", muted: true, cameraOff: true, raised: false, isHost: false }
  });

  const aliceSeesCarol = nextMessage(alice.socket);
  const bobSeesCarol = nextMessage(bob.socket);
  const carol = await connect(harness.url, "carol");
  assert.deepEqual(carol.initial.peers, ["alice", "bob"]);
  assert.deepEqual(await aliceSeesCarol, {
    type: "peer-joined", peerId: "carol",
    participant: { id: "carol", name: "Guest", muted: true, cameraOff: true, raised: false, isHost: false }
  });
  assert.equal((await bobSeesCarol).peerId, "carol");

  for (const type of ["offer", "answer", "ice"]) {
    const message = await sendAndReceive(alice.socket, bob.socket, { type, target: "bob", description: { type } });
    assert.equal(message.type, type);
    assert.equal(message.from, "alice");
    assert.equal(message.target, "bob");
  }

  const aliceChat = nextMessage(alice.socket);
  const carolChat = nextMessage(carol.socket);
  bob.socket.send(JSON.stringify({ type: "chat", name: "Bob", message: `  ${"x".repeat(1200)}  ` }));
  const [chatForAlice, chatForCarol] = await Promise.all([aliceChat, carolChat]);
  assert.equal(chatForAlice.from, "bob");
  assert.equal(chatForAlice.message.length, 1000);
  assert.deepEqual(chatForCarol, chatForAlice);

  const aliceSeesBobLeave = nextMessage(alice.socket);
  const carolSeesBobLeave = nextMessage(carol.socket);
  bob.socket.close();
  assert.deepEqual(await aliceSeesBobLeave, { type: "peer-left", peerId: "bob" });
  assert.deepEqual(await carolSeesBobLeave, { type: "peer-left", peerId: "bob" });
  assert.equal(harness.rooms.get("AB12CD34").size, 2);

  alice.socket.close();
  carol.socket.close();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(harness.rooms.has("AB12CD34"), false);
});

test("room signaling enforces its participant limit", async t => {
  const harness = await openSignalingHarness(1);
  t.after(() => harness.close());

  const alice = await connect(harness.url, "alice");
  const rejected = new WebSocket(`${harness.url}/bob`);
  const errorMessage = nextMessage(rejected);
  await new Promise((resolve, reject) => {
    rejected.once("open", resolve);
    rejected.once("error", reject);
  });
  assert.match((await errorMessage).message, /limit of 1/);
  await new Promise(resolve => rejected.once("close", resolve));
  alice.socket.close();
});

test("room presence carries actual names and host-only whiteboard clear is enforced", async t => {
  const harness = await openSignalingHarness();
  t.after(() => harness.close());
  const host = await connect(harness.url, "host", { name: "Team host", host: true });
  assert.equal(host.initial.self.isHost, true);
  const hostSeesGuest = nextMessage(host.socket);
  const guest = await connect(harness.url, "guest", { name: "Guest member" });
  assert.equal(guest.initial.participants[0].name, "Team host");
  assert.equal((await hostSeesGuest).participant.name, "Guest member");

  const presence = nextMessage(host.socket);
  guest.socket.send(JSON.stringify({ type: "state", name: "  Alex\nMember  ", muted: true, cameraOff: false, raised: true }));
  const presenceMessage = await presence;
  assert.equal(presenceMessage.name, "Alex Member");
  assert.equal(presenceMessage.muted, true);
  assert.equal(presenceMessage.raised, true);

  guest.socket.send(JSON.stringify({ type: "reaction", emoji: "\u{1F977}" }));
  assert.equal(await noMessageWithin(host.socket), true, "unsupported reaction values are ignored");
  const reaction = nextMessage(host.socket);
  guest.socket.send(JSON.stringify({ type: "reaction", emoji: "\u{1F44D}" }));
  assert.equal((await reaction).emoji, "\u{1F44D}");

  const hostSeesStroke = nextMessage(host.socket);
  guest.socket.send(JSON.stringify({ type: "whiteboard-stroke", stroke: { color: "#635bdb", width: 4, points: [{ x: 0.2, y: 0.4 }, { x: 0.5, y: 0.8 }] } }));
  assert.equal((await hostSeesStroke).stroke.points.length, 2);
  guest.socket.send(JSON.stringify({ type: "whiteboard-clear" }));
  assert.equal(await noMessageWithin(host.socket), true, "a non-host cannot clear the shared board");
  const guestSeesClear = nextMessage(guest.socket);
  host.socket.send(JSON.stringify({ type: "whiteboard-clear" }));
  assert.equal((await guestSeesClear).type, "whiteboard-clear");
});

test("active room chat history is bounded and is included for a joining participant", async t => {
  const harness = await openSignalingHarness();
  t.after(() => harness.close());
  const alice = await connect(harness.url, "alice", { name: "Alice" });
  const bobJoined = nextMessage(alice.socket);
  const bob = await connect(harness.url, "bob", { name: "Bob" });
  await bobJoined;
  for (let index = 0; index < 102; index++) {
    bob.socket.send(JSON.stringify({ type: "chat", message: `Message ${index}` }));
    await nextMessage(alice.socket);
  }
  const carolJoined = nextMessage(alice.socket);
  const carol = await connect(harness.url, "carol", { name: "Carol" });
  await carolJoined;
  assert.equal(carol.initial.chatHistory.length, 50);
  assert.equal(carol.initial.chatHistory[0].message, "Message 52");
  assert.equal(carol.initial.chatHistory.at(-1).message, "Message 101");
});

test("ICE candidates can be queued before a peer description and are bounded", () => {
  const queue = new Map();
  assert.equal(queuePendingIceCandidate(queue, "peer-1", { candidate: "candidate-a" }, { maxPeers: 2, maxCandidatesPerPeer: 2 }), true);
  assert.equal(queuePendingIceCandidate(queue, "peer-1", { candidate: "candidate-b" }, { maxPeers: 2, maxCandidatesPerPeer: 2 }), true);
  assert.equal(queuePendingIceCandidate(queue, "peer-1", { candidate: "candidate-c" }, { maxPeers: 2, maxCandidatesPerPeer: 2 }), false);
  assert.deepEqual(takePendingIceCandidates(queue, "peer-1"), [
    { candidate: "candidate-a" },
    { candidate: "candidate-b" }
  ]);
  assert.equal(queue.has("peer-1"), false);

  assert.equal(queuePendingIceCandidate(queue, "peer-2", { candidate: "candidate-a" }, { maxPeers: 1, maxCandidatesPerPeer: 2 }), true);
  assert.equal(queuePendingIceCandidate(queue, "peer-3", { candidate: "candidate-b" }, { maxPeers: 1, maxCandidatesPerPeer: 2 }), false);
});

test("graceful shutdown closes active WebSocket clients before disconnecting resources", async t => {
  const harness = await openSignalingHarness();
  t.after(() => harness.close());
  const participant = await connect(harness.url, "shutdown-test");
  let disconnected = false;

  const result = await closeServersGracefully({
    httpServer: harness.server,
    webSocketServer: harness.webSocketServer,
    disconnect: async () => { disconnected = true; },
    timeoutMs: 100
  });

  assert.equal(result.forced, false);
  if (participant.socket.readyState !== WebSocket.CLOSED) await once(participant.socket, "close");
  assert.equal(participant.socket.readyState, WebSocket.CLOSED);
  assert.equal(disconnected, true);
});
