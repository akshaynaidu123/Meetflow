import test from "node:test";
import assert from "node:assert/strict";
import { summarizeMongoConnectionError } from "../src/mongo-diagnostics.js";

test("MongoDB diagnostics include nested network causes without printing messages or credentials", () => {
  const nested = new Error("failed mongodb+srv://private-user:private-password@cluster.example/db");
  nested.name = "MongoNetworkError";
  nested.code = "ETIMEDOUT";
  const error = new Error("Mongoose could not connect using mongodb://private-user:private-password@host/db");
  error.name = "MongooseServerSelectionError";
  error.reason = { servers: new Map([["ac-shard-00.example.mongodb.net:27017", { error: nested }]]) };

  const summary = summarizeMongoConnectionError(error);
  assert.match(summary, /MongooseServerSelectionError/);
  assert.match(summary, /ac-shard-00\.example\.mongodb\.net:27017 MongoNetworkError \(ETIMEDOUT\)/);
  assert.doesNotMatch(summary, /private-user|private-password|mongodb(?:\+srv)?:\/\//);
});

test("MongoDB diagnostics safely handle errors without driver details", () => {
  assert.equal(summarizeMongoConnectionError(new Error("private detail")), "Error");
  assert.equal(summarizeMongoConnectionError(null), "No safe driver error details were available.");
});
