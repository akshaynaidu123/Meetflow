import test from "node:test";
import assert from "node:assert/strict";
import { isMeetingHost, normalizePollInput, pollDto } from "../src/meeting-polls.js";

test("poll input is trimmed, bounded, and rejects duplicate or empty choices", () => {
  const valid = normalizePollInput({ question: "  Choose a time? ", options: [" Morning ", "Evening"] });
  assert.equal(valid.poll.question, "Choose a time?");
  assert.deepEqual(valid.poll.options.map(option => option.text), ["Morning", "Evening"]);
  assert.equal(normalizePollInput({ question: "Q", options: ["Yes", " yes "] }).error, "Poll options must be unique.");
  assert.match(normalizePollInput({ question: "", options: ["A", "B"] }).error, /question/);
  assert.match(normalizePollInput({ question: "Q", options: ["A"] }).error, /2 to 8/);
  assert.match(normalizePollInput({ question: "Q", options: ["A", "B", "C", "D", "E", "F", "G", "H", "I"] }).error, /2 to 8/);
});

test("poll response DTO includes aggregate totals without exposing voter identifiers", () => {
  const dto = pollDto({
    _id: "poll-1",
    question: "Choose",
    active: false,
    created_at: new Date("2026-01-01T00:00:00.000Z"),
    voters: ["user-a", "user-b"],
    options: [{ text: "A", voters: ["user-a"] }, { text: "B", voters: ["user-b"] }]
  }, "user-a");
  assert.equal(dto.hasVoted, true);
  assert.deepEqual(dto.options, [{ text: "A", votes: 1 }, { text: "B", votes: 1 }]);
  assert.equal(JSON.stringify(dto).includes("user-a"), false);
});

test("host authorization compares the authenticated user with the meeting owner", () => {
  assert.equal(isMeetingHost("user-1", "user-1"), true);
  assert.equal(isMeetingHost("user-1", "user-2"), false);
  assert.equal(isMeetingHost("", "user-2"), false);
});
