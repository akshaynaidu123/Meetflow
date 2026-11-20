import dotenv from "dotenv";
import { fileURLToPath } from "node:url";

const rootEnvPath = fileURLToPath(new URL("../../.env", import.meta.url));
const { parsed: rootEnv = {} } = dotenv.config({ path: rootEnvPath });

function envValue(name) {
  const inherited = process.env[name];
  if (typeof inherited === "string" && inherited.trim()) return inherited.trim();
  const local = rootEnv[name];
  return typeof local === "string" ? local.trim() : "";
}

const requiredSecrets = ["JWT_SECRET", "OTP_SECRET"];
for (const name of requiredSecrets) {
  const value = envValue(name);
  if (!value || value.length < 32 || value.startsWith("replace-with-")) {
    throw new Error(`${name} must be configured with a random value of at least 32 characters.`);
  }
}

if (!envValue("MONGODB_URI")) {
  throw new Error("MONGODB_URI is required. Set it in your environment or .env file.");
}

const vercelHost = envValue("VERCEL_PROJECT_PRODUCTION_URL") || envValue("VERCEL_URL");
const vercelOrigin = vercelHost ? `https://${vercelHost}` : "";
const clientOrigin = envValue("CLIENT_ORIGIN") || vercelOrigin || "http://127.0.0.1:5173";
const smtpPortValue = envValue("SMTP_PORT");

export const config = Object.freeze({
  port: Number(envValue("PORT") || 8000),
  nodeEnv: envValue("NODE_ENV") || "development",
  mongoUri: envValue("MONGODB_URI"),
  jwtSecret: envValue("JWT_SECRET"),
  otpSecret: envValue("OTP_SECRET"),
  clientOrigin,
  googleClientId: envValue("GOOGLE_CLIENT_ID"),
  googleClientSecret: envValue("GOOGLE_CLIENT_SECRET"),
  googleRedirectUri: envValue("GOOGLE_REDIRECT_URI") || `${clientOrigin}/api/auth/google/callback`,
  smtp: Object.freeze({
    host: envValue("SMTP_HOST"),
    port: smtpPortValue ? Number(smtpPortValue) : 0,
    user: envValue("SMTP_USER"),
    password: envValue("SMTP_PASSWORD"),
    from: envValue("SMTP_FROM"),
    testRecipient: envValue("SMTP_TEST_TO")
  }),
  sessionCookie: "meetflow_session"
});
