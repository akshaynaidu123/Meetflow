import express from "express";
import { fileURLToPath } from "node:url";
import helmet from "helmet";
import mongoose from "mongoose";
import { authRouter, requireAuth } from "./auth.js";
import { config } from "./config.js";
import { createCorsMiddleware } from "./cors.js";
import { Meeting } from "./models.js";
import { isMeetingHost, normalizePollInput, pollDto } from "./meeting-polls.js";
import { publishMeetingEnded } from "./meeting-lifecycle-events.js";
import { profileRouter } from "./profile.js";
import { verifySessionToken } from "./security.js";

export const MAX_ROOM_PARTICIPANTS = 100;
const staticDirectory = fileURLToPath(new URL("../../app/static/", import.meta.url));
const meetingPage = fileURLToPath(new URL("../../app/static/index.html", import.meta.url));

export const app = express();
app.disable("x-powered-by");
app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      fontSrc: ["'self'", "https://fonts.gstatic.com", "data:"],
      imgSrc: ["'self'", "data:", "blob:", "https:"],
      mediaSrc: ["'self'", "blob:"],
      connectSrc: ["'self'", "ws:", "wss:", config.apiBaseUrl, config.webSocketUrl].filter(Boolean)
    }
  }
}));
app.use(createCorsMiddleware(config));
app.use("/api", (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
});
app.use(express.json({ limit: "32kb" }));
app.use((req, _res, next) => {
  req.cookies = Object.fromEntries(String(req.headers.cookie || "").split(";").flatMap(item => {
    const separator = item.indexOf("=");
    if (separator < 0) return [];
    const key = item.slice(0, separator).trim();
    try {
      return [[key, decodeURIComponent(item.slice(separator + 1).trim())]];
    } catch {
      return [];
    }
  }));
  next();
});

app.get("/api/health", (_req, res) => {
  const databaseReady = mongoose.connection.readyState === 1;
  return res.status(databaseReady ? 200 : 503).json({
    status: databaseReady ? "ok" : "degraded",
    app: "Meetflow",
    database: "mongodb",
    database_ready: databaseReady,
    max_room_participants: MAX_ROOM_PARTICIPANTS,
    room_capacity_note: "The signaling admission limit is 100; peer-to-peer media capacity depends on participant devices and network conditions."
  });
});
app.use("/api/auth", authRouter);
app.use("/api/profile", profileRouter);
app.get("/static/runtime-config.js", (_req, res) => {
  const runtimeConfig = JSON.stringify({
    apiBaseUrl: config.apiBaseUrl,
    webSocketUrl: config.webSocketUrl,
    clientOrigin: config.clientOrigin
  }).replace(/</g, "\\u003c");
  res.type("application/javascript").set("Cache-Control", "no-store").send(`window.MEETFLOW_RUNTIME_CONFIG=${runtimeConfig};`);
});
app.use("/static", (req, res, next) => {
  let requestedPath;
  try {
    requestedPath = decodeURIComponent(req.path).replace(/\/+$/, "").toLowerCase();
  } catch {
    return res.status(400).json({ detail: "Invalid asset path." });
  }
  if (requestedPath === "/index.html") return res.sendStatus(404);
  return next();
});
app.use("/static", express.static(staticDirectory, { index: false, fallthrough: true, maxAge: config.nodeEnv === "production" ? "1d" : 0 }));

app.get("/api/meetings", requireAuth, async (req, res, next) => {
  try {
    const meetings = await Meeting.find({ owner: req.user._id }).sort({ created_at: -1 }).limit(100).lean();
    res.json(meetings.map(meeting => meetingDto(meeting)));
  } catch (error) {
    next(error);
  }
});

app.post("/api/meetings", requireAuth, async (req, res, next) => {
  try {
    const title = req.body?.title === undefined ? "Meetflow meeting" : String(req.body.title).trim();
    const description = String(req.body?.description || "").trim();
    const scheduledAt = req.body?.scheduled_at || null;
    const duration = req.body?.duration_minutes === undefined ? 30 : Number(req.body.duration_minutes);
    if (!title || title.length > 160) return res.status(422).json({ detail: "Meeting title must be between 1 and 160 characters." });
    if (description.length > 4000) return res.status(422).json({ detail: "Meeting description must be no more than 4000 characters." });
    if (!Number.isInteger(duration) || duration < 5 || duration > 720) return res.status(422).json({ detail: "Meeting duration must be between 5 and 720 minutes." });
    if (scheduledAt && (typeof scheduledAt !== "string" || Number.isNaN(Date.parse(scheduledAt)))) {
      return res.status(422).json({ detail: "Meeting date and time must be valid." });
    }

    const meeting = await Meeting.create({
      code: await makeMeetingCode(),
      owner: req.user._id,
      title,
      description,
      scheduled_at: scheduledAt,
      duration_minutes: duration,
      status: scheduledAt ? "scheduled" : "ready"
    });
    res.json(meetingDto(meeting));
  } catch (error) {
    next(error);
  }
});

app.get("/api/meetings/:code", requireAuth, async (req, res, next) => {
  try {
    const meeting = await Meeting.findOne({ code: req.params.code.toUpperCase() });
    if (!meeting) return res.status(404).json({ code: "MEETING_NOT_FOUND", detail: "Meeting not found. Check the meeting code." });
    if (meeting.status === "ended") {
      return res.status(410).json({
        code: "MEETING_ENDED",
        detail: "This meeting has ended. The host has ended the meeting for everyone.",
        meetingId: String(meeting._id),
        reason: meeting.endReason || "host_ended",
        endedAt: meeting.endedAt ? new Date(meeting.endedAt).toISOString() : null
      });
    }
    if (meeting.status === "cancelled") {
      return res.status(410).json({ code: "MEETING_CANCELLED", detail: "This meeting is no longer available." });
    }
    res.json(meetingDto(meeting));
  } catch (error) {
    next(error);
  }
});

app.post("/api/meetings/:code/end", requireAuth, async (req, res, next) => {
  try {
    const code = String(req.params.code || "").toUpperCase();
    if (!/^[A-Z0-9]{8}$/.test(code)) return res.status(404).json({ code: "MEETING_NOT_FOUND", detail: "Meeting not found." });

    const endedAt = new Date();
    const meeting = await Meeting.findOneAndUpdate(
      { code, owner: req.user._id, status: { $nin: ["ended", "cancelled"] } },
      { $set: { status: "ended", endedAt, endedBy: req.user._id, endReason: "host_ended" } },
      { new: true, runValidators: true }
    );

    if (!meeting) {
      const existing = await Meeting.findOne({ code });
      if (!existing) return res.status(404).json({ code: "MEETING_NOT_FOUND", detail: "Meeting not found." });
      if (!isMeetingHost(existing.owner, req.user._id)) {
        return res.status(403).json({ code: "MEETING_HOST_REQUIRED", detail: "Only the meeting host can end this meeting." });
      }
      if (existing.status === "ended") {
        return res.json({
          type: "meeting-ended",
          meetingId: String(existing._id),
          code: existing.code,
          status: "ended",
          reason: existing.endReason || "host_ended",
          endedAt: existing.endedAt ? new Date(existing.endedAt).toISOString() : null,
          alreadyEnded: true
        });
      }
      return res.status(409).json({ code: "MEETING_NOT_ACTIVE", detail: "This meeting cannot be ended in its current state." });
    }

    const event = {
      type: "meeting-ended",
      meetingId: String(meeting._id),
      code: meeting.code,
      status: "ended",
      reason: "host_ended",
      endedAt: new Date(meeting.endedAt || endedAt).toISOString(),
      alreadyEnded: false
    };
    publishMeetingEnded({ roomCode: meeting.code, ...event });
    return res.json(event);
  } catch (error) {
    return next(error);
  }
});

app.patch("/api/meetings/:code/cancel", requireAuth, async (req, res, next) => {
  try {
    const meeting = await Meeting.findOneAndUpdate(
      { code: req.params.code.toUpperCase(), owner: req.user._id, status: { $nin: ["ended", "cancelled"] } },
      { status: "cancelled" },
      { new: true, runValidators: true }
    );
    if (!meeting) return res.status(404).json({ detail: "Meeting not found or you are not its host." });
    res.json(meetingDto(meeting));
  } catch (error) {
    next(error);
  }
});

app.get("/api/meetings/:code/notes", requireAuth, async (req, res, next) => {
  try {
    const meeting = await Meeting.findOne({ code: req.params.code.toUpperCase() }).select("notes").lean();
    if (!meeting) return res.status(404).json({ detail: "Meeting not found." });
    res.json({ content: meeting.notes || "" });
  } catch (error) {
    next(error);
  }
});

app.put("/api/meetings/:code/notes", requireAuth, async (req, res, next) => {
  try {
    const content = String(req.body?.content || "");
    if (content.length > 20000) return res.status(422).json({ detail: "Meeting notes must be no more than 20000 characters." });
    const meeting = await Meeting.findOneAndUpdate(
      { code: req.params.code.toUpperCase() },
      { notes: content },
      { new: true }
    ).select("notes").lean();
    if (!meeting) return res.status(404).json({ detail: "Meeting not found." });
    res.json({ content: meeting.notes, saved: true });
  } catch (error) {
    next(error);
  }
});

app.get("/api/meetings/:code/polls", requireAuth, async (req, res, next) => {
  try {
    const meeting = await Meeting.findOne({ code: req.params.code.toUpperCase() }).select("polls").lean();
    if (!meeting) return res.status(404).json({ detail: "Meeting not found." });
    return res.json((meeting.polls || []).map(poll => pollDto(poll, req.user._id)));
  } catch (error) {
    return next(error);
  }
});

app.post("/api/meetings/:code/polls", requireAuth, async (req, res, next) => {
  try {
    const normalized = normalizePollInput(req.body);
    if (normalized.error) return res.status(422).json({ detail: normalized.error });
    const meeting = await Meeting.findOne({ code: req.params.code.toUpperCase() });
    if (!meeting) return res.status(404).json({ detail: "Meeting not found." });
    if (!isMeetingHost(meeting.owner, req.user._id)) return res.status(403).json({ detail: "Only the meeting host can start a poll." });
    if (meeting.polls.length >= 50) return res.status(422).json({ detail: "This meeting has reached its poll limit." });
    meeting.polls.push({ ...normalized.poll, voters: [], active: true });
    await meeting.save();
    return res.status(201).json(pollDto(meeting.polls[meeting.polls.length - 1], req.user._id));
  } catch (error) {
    return next(error);
  }
});

app.patch("/api/meetings/:code/polls/:pollId/end", requireAuth, async (req, res, next) => {
  try {
    if (!/^[a-f\d]{24}$/i.test(req.params.pollId)) return res.status(404).json({ detail: "Poll not found." });
    const meeting = await Meeting.findOne({ code: req.params.code.toUpperCase() });
    if (!meeting) return res.status(404).json({ detail: "Meeting not found." });
    if (!isMeetingHost(meeting.owner, req.user._id)) return res.status(403).json({ detail: "Only the meeting host can end a poll." });
    const poll = meeting.polls.id(req.params.pollId);
    if (!poll) return res.status(404).json({ detail: "Poll not found." });
    poll.active = false;
    await meeting.save();
    return res.json(pollDto(poll, req.user._id));
  } catch (error) {
    return next(error);
  }
});

app.post("/api/meetings/:code/polls/:pollId/vote", requireAuth, async (req, res, next) => {
  try {
    if (!/^[a-f\d]{24}$/i.test(req.params.pollId)) return res.status(404).json({ detail: "Poll not found." });
    const optionIndex = req.body?.optionIndex;
    const meeting = await Meeting.findOne({ code: req.params.code.toUpperCase(), "polls._id": req.params.pollId });
    if (!meeting) return res.status(404).json({ detail: "Poll not found." });
    const poll = meeting.polls.id(req.params.pollId);
    if (!poll?.active) return res.status(409).json({ detail: "This poll is closed." });
    if (!Number.isInteger(optionIndex) || optionIndex < 0 || optionIndex >= poll.options.length) {
      return res.status(422).json({ detail: "Choose a valid poll option." });
    }
    const userId = req.user._id;
    const updated = await Meeting.findOneAndUpdate(
      {
        code: req.params.code.toUpperCase(),
        polls: { $elemMatch: { _id: req.params.pollId, active: true, voters: { $ne: userId } } }
      },
      {
        $addToSet: {
          "polls.$.voters": userId,
          [`polls.$.options.${optionIndex}.voters`]: userId
        }
      },
      { new: true }
    ).select("polls");
    const updatedPoll = updated?.polls.id(req.params.pollId);
    if (!updatedPoll) return res.status(409).json({ detail: "You have already voted or this poll has closed." });
    return res.json(pollDto(updatedPoll, userId));
  } catch (error) {
    return next(error);
  }
});

app.get("/meetings", (req, res, next) => {
  if (!verifySessionToken(req.cookies?.[config.sessionCookie], config.jwtSecret)) {
    const frontendUrl = new URL("/", config.clientOrigin);
    const code = String(req.query?.meeting || "");
    const nextPath = /^[A-Za-z0-9]{8}$/.test(code)
      ? `/meetings?meeting=${encodeURIComponent(code.toUpperCase())}`
      : "/meetings";
    frontendUrl.searchParams.set("next", nextPath);
    return res.redirect(frontendUrl.toString());
  }
  return requireAuth(req, res, next);
}, (_req, res) => {
  res.sendFile(meetingPage);
});

app.get("/", (_req, res) => {
  res.redirect(302, config.clientOrigin);
});
app.use((req, res) => {
  res.status(404).json({ detail: "Route not found." });
});

app.use((error, _req, res, _next) => {
  if (res.headersSent) return;
  if (error?.type === "entity.parse.failed") {
    return res.status(400).json({ detail: "Request body must be valid JSON." });
  }
  if (error?.type === "entity.too.large") {
    return res.status(413).json({ detail: "Request body is too large." });
  }
  if (error?.name === "ValidationError" || error?.name === "CastError") {
    return res.status(422).json({ detail: "The submitted data is invalid." });
  }
  console.error("Request failed:", error?.name || "Error", error?.code || "");
  res.status(500).json({ detail: "An unexpected server error occurred." });
});

function meetingDto(meeting) {
  return {
    code: meeting.code,
    title: meeting.title,
    description: meeting.description,
    scheduled_at: meeting.scheduled_at,
    duration_minutes: meeting.duration_minutes,
    status: meeting.status,
    endedAt: meeting.endedAt ? new Date(meeting.endedAt).toISOString() : null,
    created_at: new Date(meeting.created_at).toISOString(),
    url: `/?meeting=${meeting.code}`
  };
}

async function makeMeetingCode() {
  const { randomInt } = await import("node:crypto");
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  for (let attempt = 0; attempt < 20; attempt++) {
    const code = Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join("");
    if (!await Meeting.exists({ code })) return code;
  }
  throw new Error("Could not generate a unique meeting code.");
}
