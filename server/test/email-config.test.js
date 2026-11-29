import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("selecting Resend fails startup when its required backend settings are missing", () => {
  const env = { ...process.env };
  Object.assign(env, {
    NODE_ENV: "test",
    JWT_SECRET: "unit-test-jwt-secret-012345678901234567890123",
    OTP_SECRET: "unit-test-otp-secret-012345678901234567890123",
    MONGODB_URI: "mongodb://127.0.0.1:27017/meetflow-test",
    EMAIL_PROVIDER: "resend"
  });
  delete env.RESEND_API_KEY;
  delete env.RESEND_FROM;

  const result = spawnSync(process.execPath, [
    "--input-type=module",
    "-e",
    "await import('./server/src/config.js')"
  ], {
    cwd: fileURLToPath(new URL("../../", import.meta.url)),
    env,
    encoding: "utf8"
  });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /RESEND_API_KEY and RESEND_FROM are required/);
});

test("selecting SendGrid fails startup with sanitized errors for missing API key or sender", () => {
  const baseEnv = { ...process.env };
  Object.assign(baseEnv, {
    NODE_ENV: "test",
    JWT_SECRET: "unit-test-jwt-secret-012345678901234567890123",
    OTP_SECRET: "unit-test-otp-secret-012345678901234567890123",
    MONGODB_URI: "mongodb://127.0.0.1:27017/meetflow-test",
    EMAIL_PROVIDER: "sendgrid"
  });
  delete baseEnv.RESEND_API_KEY;
  delete baseEnv.RESEND_FROM;

  for (const [missingName, presentName, presentValue] of [
    ["SENDGRID_API_KEY", "SENDGRID_FROM", "verified@example.test"],
    ["SENDGRID_FROM", "SENDGRID_API_KEY", "unit-test-sendgrid-key"]
  ]) {
    const env = { ...baseEnv, [presentName]: presentValue };
    delete env[missingName];
    const result = spawnSync(process.execPath, [
      "--input-type=module",
      "-e",
      "await import('./server/src/config.js')"
    ], {
      cwd: fileURLToPath(new URL("../../", import.meta.url)),
      env,
      encoding: "utf8"
    });

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, new RegExp(missingName));
    assert.doesNotMatch(result.stderr, /unit-test-sendgrid-key|verified@example\.test/);
  }
});
