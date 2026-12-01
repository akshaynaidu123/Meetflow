import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";

process.env.NODE_ENV = "test";
process.env.CLIENT_ORIGIN = "http://127.0.0.1:5173";
process.env.MONGODB_URI = "mongodb://127.0.0.1:27017/meetflow-meeting-end-test";
process.env.JWT_SECRET = "test-meeting-end-jwt-secret-at-least-32-characters";
process.env.OTP_SECRET = "test-meeting-end-otp-secret-is-different-32-chars";

const [{ app }, { Meeting, User }, { config }, { createSessionToken }, { joinableMeetingFilter }, { parseApiResponse }] = await Promise.all([
  import("../src/app.js"),
  import("../src/models.js"),
  import("../src/config.js"),
  import("../src/security.js"),
  import("../src/meeting-access.js"),
  import("../../app/static/api-response.js")
]);

const hostId = "507f1f77bcf86cd799439011";
const guestId = "507f191e810c19729de860ea";
const hostUser = { _id: hostId, displayName: "Test host", email: "host@example.test" };
const guestUser = { _id: guestId, displayName: "Test guest", email: "guest@example.test" };

function installMeetingFixtures(records) {
  const originalFindOneAndUpdate = Meeting.findOneAndUpdate;
  const originalFindOne = Meeting.findOne;
  const originalFindById = User.findById;

  Meeting.findOneAndUpdate = async (filter, update) => {
    const meeting = records.find(item => item.code === filter.code &&
      String(item.owner) === String(filter.owner) &&
      !filter.status?.$nin?.includes(item.status));
    if (!meeting) return null;
    Object.assign(meeting, update.$set);
    return meeting;
  };
  Meeting.findOne = async filter => records.find(item => item.code === filter.code) || null;
  User.findById = async id => String(id) === hostId ? hostUser : String(id) === guestId ? guestUser : null;

  return () => {
    Meeting.findOneAndUpdate = originalFindOneAndUpdate;
    Meeting.findOne = originalFindOne;
    User.findById = originalFindById;
  };
}

async function openHarness() {
  const server = createServer(app);
  const webSocketServer = new WebSocketServer({ noServer: true });
  const rooms = (await import("../src/signaling.js")).attachRoomSignaling(webSocketServer);
  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url, "http://localhost");
    const match = url.pathname.match(/^\/ws\/([A-Z0-9]{8})\/([A-Za-z0-9_-]{1,80})$/i);
    if (!match) return socket.destroy();
    webSocketServer.handleUpgrade(request, socket, head, client => {
      webSocketServer.emit("connection", client, {
        room: match[1].toUpperCase(),
        participantId: match[2],
        displayName: url.searchParams.get("name") || "Test participant",
        isHost: url.searchParams.get("host") === "true"
      });
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  return {
    server,
    webSocketServer,
    rooms,
    baseUrl,
    connect(room, id, host = false) {
      const socket = new WebSocket(`${baseUrl.replace(/^http/, "ws")}/ws/${room}/${id}?host=${host}`);
      const firstMessage = nextMessage(socket);
      return new Promise((resolve, reject) => {
        socket.once("open", async () => resolve({ socket, initial: await firstMessage }));
        socket.once("error", reject);
      });
    },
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
    const onMessage = raw => {
      cleanup();
      try { resolve(JSON.parse(raw.toString())); } catch (error) { reject(error); }
    };
    const onError = error => { cleanup(); reject(error); };
    const cleanup = () => { socket.off("message", onMessage); socket.off("error", onError); };
    socket.once("message", onMessage);
    socket.once("error", onError);
  });
}

function noMessageWithin(socket, timeoutMs = 80) {
  return new Promise(resolve => {
    const onMessage = () => { clearTimeout(timer); resolve(false); };
    const timer = setTimeout(() => { socket.off("message", onMessage); resolve(true); }, timeoutMs);
    socket.once("message", onMessage);
  });
}

function sessionCookie(userId) {
  return `${config.sessionCookie}=${createSessionToken(userId, config.jwtSecret)}`;
}

test("meeting end route requires an authenticated session and the host identity", async t => {
  const restore = installMeetingFixtures([{ _id: "meeting-a", code: "AB12CD34", owner: hostId, status: "ready" }]);
  const harness = await openHarness();
  t.after(async () => { await harness.close(); restore(); });

  const unauthenticated = await fetch(`${harness.baseUrl}/api/meetings/AB12CD34/end`, { method: "POST" });
  assert.equal(unauthenticated.status, 401);

  const rejected = await fetch(`${harness.baseUrl}/api/meetings/AB12CD34/end`, {
    method: "POST",
    headers: { cookie: sessionCookie(guestId) }
  });
  assert.equal(rejected.status, 403);
  assert.equal((await rejected.json()).code, "MEETING_HOST_REQUIRED");
  assert.equal(harness.rooms.has("AB12CD34"), false);
});

test("host termination persists once, notifies every participant in that room, and leaves other rooms active", async t => {
  const records = [
    { _id: "meeting-a", code: "AB12CD34", owner: hostId, status: "ready" },
    { _id: "meeting-b", code: "EF56GH78", owner: guestId, status: "ready" }
  ];
  const restore = installMeetingFixtures(records);
  const harness = await openHarness();
  t.after(async () => { await harness.close(); restore(); });

  const host = await harness.connect("AB12CD34", "host-tab-a", true);
  const participantJoined = nextMessage(host.socket);
  const participant = await harness.connect("AB12CD34", "participant-tab", false);
  await participantJoined;
  const hostSecondTab = await harness.connect("AB12CD34", "host-tab-b", true);
  const unrelatedHost = await harness.connect("EF56GH78", "unrelated-host", true);
  const unrelatedParticipantJoined = nextMessage(unrelatedHost.socket);
  const unrelatedParticipant = await harness.connect("EF56GH78", "unrelated-participant", false);
  await unrelatedParticipantJoined;

  const expectedEnd = socket => nextMessage(socket);
  const hostEnded = expectedEnd(host.socket);
  const participantEnded = expectedEnd(participant.socket);
  const secondTabEnded = expectedEnd(hostSecondTab.socket);
  const request = await fetch(`${harness.baseUrl}/api/meetings/AB12CD34/end`, {
    method: "POST",
    headers: { cookie: sessionCookie(hostId) }
  });
  assert.equal(request.status, 200);
  const response = await request.json();
  assert.equal(response.type, "meeting-ended");
  assert.equal(response.meetingId, "meeting-a");
  assert.equal(response.reason, "host_ended");
  assert.equal(records[0].status, "ended");
  assert.equal(String(records[0].endedBy), hostId);
  assert.ok(Number.isFinite(Date.parse(response.endedAt)));

  for (const pending of [hostEnded, participantEnded, secondTabEnded]) {
    const notification = await pending;
    assert.equal(notification.type, "meeting-ended");
    assert.equal(notification.meetingId, "meeting-a");
    assert.equal(notification.reason, "host_ended");
    assert.equal(notification.endedAt, response.endedAt);
    assert.equal("roomCode" in notification, false);
  }
  const endedSockets = [host.socket, participant.socket, hostSecondTab.socket];
  await Promise.all(endedSockets.map(socket => socket.readyState === WebSocket.CLOSED ? Promise.resolve() : once(socket, "close")));
  assert.equal(harness.rooms.has("AB12CD34"), false);
  assert.equal(await noMessageWithin(unrelatedHost.socket), true);
  assert.equal(await noMessageWithin(unrelatedParticipant.socket), true);

  const unrelatedDelivery = nextMessage(unrelatedHost.socket);
  unrelatedParticipant.socket.send(JSON.stringify({ type: "chat", message: "Still active" }));
  assert.equal((await unrelatedDelivery).message, "Still active");

  const rejectedRejoin = await harness.connect("AB12CD34", "late-joiner", false);
  assert.equal(rejectedRejoin.initial.type, "meeting-ended");
  assert.equal(rejectedRejoin.initial.meetingId, "meeting-a");
  assert.equal(harness.rooms.has("AB12CD34"), false);

  const retry = await fetch(`${harness.baseUrl}/api/meetings/AB12CD34/end`, {
    method: "POST",
    headers: { cookie: sessionCookie(hostId) }
  });
  assert.equal(retry.status, 200);
  assert.equal((await retry.json()).alreadyEnded, true);
  assert.equal(records[0].status, "ended");
});

test("host leaving by itself removes only that socket and does not end the persisted meeting", async t => {
  const records = [{ _id: "meeting-a", code: "AB12CD34", owner: hostId, status: "ready" }];
  const restore = installMeetingFixtures(records);
  const harness = await openHarness();
  t.after(async () => { await harness.close(); restore(); });

  const host = await harness.connect("AB12CD34", "host", true);
  const guestJoined = nextMessage(host.socket);
  const guest = await harness.connect("AB12CD34", "guest", false);
  await guestJoined;
  const hostLeft = nextMessage(guest.socket);
  host.socket.close();
  assert.deepEqual(await hostLeft, { type: "peer-left", peerId: "host" });
  assert.equal(records[0].status, "ready");
  assert.equal(harness.rooms.get("AB12CD34").size, 1);

  const rejoin = await harness.connect("AB12CD34", "host-rejoined", true);
  assert.equal(rejoin.initial.type, "existing-peers");
});

test("ended meetings return a stable status to browser refresh and reconnect checks", async t => {
  const endedAt = new Date("2026-12-01T00:00:00.000Z");
  const restore = installMeetingFixtures([{ _id: "meeting-a", code: "AB12CD34", owner: hostId, status: "ended", endedAt, endedBy: hostId, endReason: "host_ended" }]);
  const harness = await openHarness();
  t.after(async () => { await harness.close(); restore(); });

  const response = await fetch(`${harness.baseUrl}/api/meetings/AB12CD34`, { headers: { cookie: sessionCookie(guestId) } });
  assert.equal(response.status, 410);
  const body = await response.json();
  assert.equal(body.code, "MEETING_ENDED");
  assert.equal(body.detail, "This meeting has ended. The host has ended the meeting for everyone.");
  assert.equal(body.endedAt, endedAt.toISOString());

  const cancellation = await fetch(`${harness.baseUrl}/api/meetings/AB12CD34/cancel`, {
    method: "PATCH",
    headers: { cookie: sessionCookie(hostId) }
  });
  assert.equal(cancellation.status, 404);
  assert.equal((await Meeting.findOne({ code: "AB12CD34" })).status, "ended");

  const noAuth = await fetch(`${harness.baseUrl}/api/meetings/AB12CD34`);
  assert.equal(noAuth.status, 401);
});

test("meeting-ended cannot be forged as a participant signaling message", async t => {
  const harness = await openHarness();
  t.after(() => harness.close());
  const first = await harness.connect("AB12CD34", "first", true);
  const secondJoined = nextMessage(first.socket);
  const second = await harness.connect("AB12CD34", "second", false);
  await secondJoined;

  second.socket.send(JSON.stringify({ type: "meeting-ended", meetingId: "forged", reason: "host_ended" }));
  assert.equal(await noMessageWithin(first.socket), true);
  assert.equal(harness.rooms.get("AB12CD34").size, 2);
});

test("ended meeting admission filter rejects cancelled and ended records", () => {
  assert.deepEqual(joinableMeetingFilter("ab12cd34"), {
    code: "AB12CD34",
    status: { $nin: ["cancelled", "ended"] }
  });
});

test("client error handling preserves machine-readable meeting status codes", async () => {
  const response = new Response(JSON.stringify({ code: "MEETING_ENDED", detail: "The meeting has ended." }), {
    status: 410,
    headers: { "content-type": "application/json" }
  });
  await assert.rejects(parseApiResponse(response), error => error.code === "MEETING_ENDED" && error.status === 410);
});

test("meeting-ended UI invokes the shared media, peer, and signaling cleanup", async () => {
  const source = await readFile(fileURLToPath(new URL("../../app/static/app.js", import.meta.url)), "utf8");
  const page = await readFile(fileURLToPath(new URL("../../app/static/index.html", import.meta.url)), "utf8");
  assert.match(source, /if\(msg\.type==="meeting-ended"\)\{\s*await finishMeetingEnded\(msg\)/);
  assert.match(source, /state\.localStream\?\.getTracks\(\)\.forEach\(track=>track\.stop\(\)\)/);
  assert.match(source, /state\.screenStream\?\.getTracks\(\)\.forEach\(track=>track\.stop\(\)\)/);
  assert.match(source, /for\(const \[peerId,pc\] of state\.peers\)\{try\{pc\.close\(\)/);
  assert.match(source, /for\(const video of \$\$\("#videoGrid video"\)\)video\.srcObject=null/);
  assert.match(source, /if\(state\.recorder&&state\.recorder\.state!=="inactive"\)/);
  assert.match(source, /meetingEndedDialog\.showModal\(\)/);
  assert.match(source, /async function finishMeetingEnded\(event=\{\}\)\{[\s\S]*?showMeetingEndedDialog\("This meeting has ended","The host has ended the meeting for everyone\."\)/);
  assert.match(page, /This meeting has ended/);
  assert.match(page, /The host has ended the meeting for everyone\./);
  assert.match(page, /<dialog class="meeting-ended-dialog" id="meetingEndedDialog"[^>]*aria-modal="true"/);
  assert.match(page, /aria-label="Close and return to meetings"/);
  assert.match(page, /id="backToMeetings"[^>]*>Back to meetings/);
});

test("ended-meeting dialog stays modal above the room and both actions navigate to clean meetings URL", async () => {
  const source = await readFile(fileURLToPath(new URL("../../app/static/app.js", import.meta.url)), "utf8");
  const css = await readFile(fileURLToPath(new URL("../../app/static/meeting-redesign.css", import.meta.url)), "utf8");
  const reactRouting = await readFile(fileURLToPath(new URL("../../client/src/main.jsx", import.meta.url)), "utf8");
  const navigation = source.match(/function navigateToMeetingsDashboard\(\)\{([\s\S]*?)\n\}/)?.[1];
  const modal = source.match(/async function showMeetingEndedDialog\(title,message\)\{([\s\S]*?)\n\}/)?.[1];
  assert.ok(navigation);
  assert.ok(modal);
  assert.match(source, /\$\("#closeMeetingEnded"\)\.onclick=navigateToMeetingsDashboard/);
  assert.match(source, /\$\("#backToMeetings"\)\.onclick=navigateToMeetingsDashboard/);
  assert.match(source, /meetingEndedDialog\.addEventListener\("cancel",event=>\{event\.preventDefault\(\);navigateToMeetingsDashboard\(\);\}\)/);
  assert.match(navigation, /state\.intentionalDisconnect=true;state\.joined=false;clearReconnectTimer\(\);clearReconnectResetTimer\(\)/);
  assert.match(navigation, /meetingShell\.inert=true/);
  assert.match(navigation, /location\.replace\(new URL\("\/meetings",location\.origin\)\.href\)/);
  assert.doesNotMatch(navigation, /location\.hash|history\.replaceState/);
  assert.match(modal, /const keepMeetingShellVisible=!meetingShell\.hidden/);
  assert.match(modal, /if\(keepMeetingShellVisible\)meetingShell\.inert=true/);
  assert.match(modal, /meetingEndedDialog\.showModal\(\)/);
  assert.match(modal, /requestAnimationFrame\(\(\)=>\$\("#closeMeetingEnded"\)\?\.focus\(\)\)/);
  assert.match(modal, /cleanupMeetingResources\(\{keepMeetingShellVisible\}\)/);
  assert.match(source, /if\(!keepMeetingShellVisible\)\{meetingShell\.hidden=true/);
  assert.match(css, /\.meeting-ended-dialog \{ position: fixed; inset: 0;/);
  assert.match(css, /\.meeting-ended-dialog\[open\] \{ display: grid; \}/);
  assert.match(css, /\.meeting-ended-dialog::backdrop \{ background:/);
  assert.match(css, /\.meeting-ended-card \{ position: relative; width: min\(100%, 460px\)/);
  assert.match(css, /max-height: calc\(100dvh - 32px\)/);
  assert.match(css, /@media \(max-width: 560px\) \{\s*\.meeting-ended-card \{ width: 100%;/);
  assert.match(reactRouting, /location\.replace\(apiUrl\(`\$\{path\}\$\{location\.search\}`, apiBaseUrl\)\)/);
  assert.doesNotMatch(reactRouting, /location\.hash/);
  assert.doesNotMatch(source, /meetingEndedScreen/);
});

test("host exit menu separates leaving this session from authenticated meeting termination", async () => {
  const source = await readFile(fileURLToPath(new URL("../../app/static/app.js", import.meta.url)), "utf8");
  const page = await readFile(fileURLToPath(new URL("../../app/static/index.html", import.meta.url)), "utf8");
  const leaveHandler = source.match(/function handleLeaveMeeting\(\)\{([\s\S]*?)\n\}/)?.[1];
  const hostMenu = source.match(/function showHostLeaveMenu\(\)\{([\s\S]*?)\n\}/)?.[1];
  const leaveFunction = source.match(/async function leaveMeeting\(\)\{([\s\S]*?)\n\}/)?.[1];
  assert.ok(leaveHandler);
  assert.ok(hostMenu);
  assert.ok(leaveFunction);
  assert.match(leaveHandler, /if\(!state\.isHost\)\{void leaveMeeting\(\);return;\}\s*showHostLeaveMenu\(\)/);
  assert.match(hostMenu, /if\(!state\.isHost\|\|!state\.meeting\|\|state\.ending\)return/);
  assert.match(hostMenu, /id="leaveCurrentSession"/);
  assert.match(hostMenu, /id="openEndMeetingConfirmation"/);
  assert.match(hostMenu, /id="stayInMeeting"/);
  assert.match(hostMenu, /promptEndMeeting\(\)/);
  assert.match(leaveFunction, /cleanupMeetingResources\(\{notifyLeave:true\}\)/);
  assert.doesNotMatch(leaveFunction, /\/api\/meetings\/.*\/end/);
  assert.doesNotMatch(leaveFunction, /finishMeetingEnded|showMeetingEndedDialog/);
  assert.match(source, /\$\("#cancelEndMeeting"\)\.onclick=closeModal/);
  assert.match(source, /\$\("#confirmEndMeeting"\)\.onclick=async\(\)=>\{/);
  assert.doesNotMatch(page, /id="endMeetingBtn"/);
  assert.match(page, /id="leaveMeeting"[^>]*>Leave meeting/);
});
