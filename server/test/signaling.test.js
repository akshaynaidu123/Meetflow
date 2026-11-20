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
    const match = request.url.match(/^\/ws\/([A-Z0-9]{8})\/([A-Za-z0-9_-]{1,80})$/i);
    if (!match) return socket.destroy();
    webSocketServer.handleUpgrade(request, socket, head, client => {
      webSocketServer.emit("connection", client, { room: match[1].toUpperCase(), participantId: match[2] });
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
      await new Promise(resolve => server.close(resolve));
    }
  };
}

function nextMessage(socket) {
  return new Promise((resolve, reject) => {
    socket.once("message", raw => {
      try { resolve(JSON.parse(raw.toString())); }
      catch (error) { reject(error); }
    });
    socket.once("error", reject);
  });
}

async function connect(url, participantId) {
  const socket = new WebSocket(`${url}/${participantId}`);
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

test("room signaling announces peers, relays targeted WebRTC messages, sanitizes chat, and cleans up", async t => {
  const harness = await openSignalingHarness();
  t.after(() => harness.close());

  const alice = await connect(harness.url, "alice");
  assert.deepEqual(alice.initial, { type: "existing-peers", peers: [] });

  const aliceSeesBob = nextMessage(alice.socket);
  const bob = await connect(harness.url, "bob");
  assert.deepEqual(bob.initial, { type: "existing-peers", peers: ["alice"] });
  assert.deepEqual(await aliceSeesBob, { type: "peer-joined", peerId: "bob" });

  const aliceSeesCarol = nextMessage(alice.socket);
  const bobSeesCarol = nextMessage(bob.socket);
  const carol = await connect(harness.url, "carol");
  assert.deepEqual(carol.initial, { type: "existing-peers", peers: ["alice", "bob"] });
  assert.deepEqual(await aliceSeesCarol, { type: "peer-joined", peerId: "carol" });
  assert.deepEqual(await bobSeesCarol, { type: "peer-joined", peerId: "carol" });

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
