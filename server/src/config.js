import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
import { normalizeApiBaseUrl, normalizeWebSocketBaseUrl, resolveGoogleRedirectUri } from "../../shared/runtime-config.js";

const rootEnvPath = fileURLToPath(new URL("../../.env", import.meta.url));
const { parsed: rootEnv = {} } = process.env.NODE_ENV === "test"
  ? {}
  : dotenv.config({ path: rootEnvPath });

function envValue(name) {
  const inherited = process.env[name];
  if (typeof inherited === "string" && inherited.trim()) return inherited.trim();
  const local = rootEnv[name];
  return typeof local === "string" ? local.trim() : "";
}

const nodeEnv = envValue("NODE_ENV") || "development";
const requiredSecrets = ["JWT_SECRET", "OTP_SECRET"];
for (const name of requiredSecrets) {
  const value = envValue(name);
  if (!value || value.length < 32 || value.startsWith("replace-with-")) {
    throw new Error(`${name} must be configured with a random value of at least 32 characters.`);
  }
}
if (envValue("JWT_SECRET") === envValue("OTP_SECRET")) {
  throw new Error("JWT_SECRET and OTP_SECRET must be different values.");
}

const mongoUri = envValue("MONGODB_URI");
if (!mongoUri) {
  throw new Error("MONGODB_URI is required. Set it in your environment or .env file.");
}
if (!/^mongodb(?:\+srv)?:\/\//i.test(mongoUri)) {
  throw new Error("MONGODB_URI must use the mongodb:// or mongodb+srv:// scheme.");
}

const vercelHost = envValue("VERCEL_PROJECT_PRODUCTION_URL") || envValue("VERCEL_URL");
const vercelOrigin = vercelHost ? `https://${vercelHost}` : "";
const configuredClientOrigin = envValue("CLIENT_ORIGIN") || (nodeEnv === "production" ? "" : vercelOrigin || "http://127.0.0.1:5173");
if (!configuredClientOrigin) {
  throw new Error("CLIENT_ORIGIN is required in production and must be the frontend origin.");
}
let clientOriginUrl;
try {
  clientOriginUrl = new URL(configuredClientOrigin);
} catch {
  throw new Error("CLIENT_ORIGIN must be a valid absolute HTTP(S) origin.");
}
if (
  !["http:", "https:"].includes(clientOriginUrl.protocol) ||
  clientOriginUrl.username ||
  clientOriginUrl.password ||
  clientOriginUrl.pathname !== "/" ||
  clientOriginUrl.search ||
  clientOriginUrl.hash ||
  (nodeEnv === "production" && clientOriginUrl.protocol !== "https:")
) {
  throw new Error("CLIENT_ORIGIN must be an origin URL without a path; production requires HTTPS.");
}
const clientOrigin = clientOriginUrl.origin;
const clientOrigins = new Set([clientOrigin]);
for (const candidate of envValue("CLIENT_ORIGINS").split(",").map(value => value.trim()).filter(Boolean)) {
  let originUrl;
  try {
    originUrl = new URL(candidate);
  } catch {
    throw new Error("CLIENT_ORIGINS entries must be valid absolute HTTP(S) origins.");
  }
  if (
    candidate.includes("*") ||
    !["http:", "https:"].includes(originUrl.protocol) ||
    originUrl.username ||
    originUrl.password ||
    originUrl.pathname !== "/" ||
    originUrl.search ||
    originUrl.hash ||
    (nodeEnv === "production" && originUrl.protocol !== "https:")
  ) {
    throw new Error("CLIENT_ORIGINS entries must be exact origins without paths; production requires HTTPS.");
  }
  clientOrigins.add(originUrl.origin);
}
if (nodeEnv !== "production") {
  clientOrigins.add("http://127.0.0.1:5173");
  clientOrigins.add("http://localhost:5173");
}
const apiBaseUrl = normalizeApiBaseUrl(envValue("VITE_API_BASE_URL"));
if (nodeEnv === "production" && apiBaseUrl && !apiBaseUrl.startsWith("https://")) {
  throw new Error("VITE_API_BASE_URL must use HTTPS in production.");
}
const webSocketUrl = normalizeWebSocketBaseUrl(envValue("VITE_WS_URL"), apiBaseUrl);
if (nodeEnv === "production" && webSocketUrl && !webSocketUrl.startsWith("wss://")) {
  throw new Error("VITE_WS_URL must use WSS in production.");
}
const googleClientId = envValue("GOOGLE_CLIENT_ID");
const googleClientSecret = envValue("GOOGLE_CLIENT_SECRET");
if (Boolean(googleClientId) !== Boolean(googleClientSecret)) {
  throw new Error("Configure both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or leave both unset.");
}
const configuredGoogleRedirectUri = envValue("GOOGLE_REDIRECT_URI");
const googleRedirectUri = resolveGoogleRedirectUri(configuredGoogleRedirectUri, clientOrigin, {
  isProduction: nodeEnv === "production",
  googleEnabled: Boolean(googleClientId)
});
const smtpPortValue = envValue("SMTP_PORT");
const emailProvider = (envValue("EMAIL_PROVIDER") || "smtp").toLowerCase();
if (!["smtp", "resend", "sendgrid"].includes(emailProvider)) {
  throw new Error("EMAIL_PROVIDER must be smtp, resend, or sendgrid.");
}
const resendApiKey = envValue("RESEND_API_KEY");
const resendFrom = envValue("RESEND_FROM");
if (emailProvider === "resend" && (!resendApiKey || !resendFrom)) {
  throw new Error("RESEND_API_KEY and RESEND_FROM are required when EMAIL_PROVIDER is resend.");
}
const sendGridApiKey = envValue("SENDGRID_API_KEY");
const sendGridFrom = envValue("SENDGRID_FROM");
if (emailProvider === "sendgrid") {
  const missingSendGridSettings = [
    ["SENDGRID_API_KEY", sendGridApiKey],
    ["SENDGRID_FROM", sendGridFrom]
  ].filter(([, value]) => !value).map(([name]) => name);
  if (missingSendGridSettings.length) {
    throw new Error(`${missingSendGridSettings.join(" and ")} ${missingSendGridSettings.length === 1 ? "is" : "are"} required when EMAIL_PROVIDER is sendgrid.`);
  }
}
const cloudinary = {
  cloudName: envValue("CLOUDINARY_CLOUD_NAME"),
  apiKey: envValue("CLOUDINARY_API_KEY"),
  apiSecret: envValue("CLOUDINARY_API_SECRET")
};
const configuredCloudinaryFields = Object.values(cloudinary).filter(Boolean).length;
if (configuredCloudinaryFields > 0 && configuredCloudinaryFields !== 3) {
  throw new Error("Configure CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET together.");
}
if (cloudinary.cloudName && !/^[A-Za-z0-9_-]{1,128}$/.test(cloudinary.cloudName)) {
  throw new Error("CLOUDINARY_CLOUD_NAME has an invalid format.");
}
const port = Number(envValue("PORT") || 8000);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be a valid TCP port number.");
}

export const config = Object.freeze({
  port,
  nodeEnv,
  mongoUri,
  jwtSecret: envValue("JWT_SECRET"),
  otpSecret: envValue("OTP_SECRET"),
  clientOrigin,
  clientOrigins: Object.freeze([...clientOrigins]),
  apiBaseUrl,
  webSocketUrl,
  googleClientId,
  googleClientSecret,
  googleRedirectUri,
  smtp: Object.freeze({
    host: envValue("SMTP_HOST"),
    port: smtpPortValue ? Number(smtpPortValue) : 0,
    user: envValue("SMTP_USER"),
    password: envValue("SMTP_PASSWORD"),
    from: envValue("SMTP_FROM"),
    testRecipient: envValue("SMTP_TEST_TO")
  }),
  email: Object.freeze({
    provider: emailProvider,
    resendApiKey,
    resendFrom,
    sendGridApiKey,
    sendGridFrom,
    testRecipient: envValue("EMAIL_TEST_TO") || envValue("SMTP_TEST_TO")
  }),
  cloudinary: Object.freeze({
    ...cloudinary,
    enabled: configuredCloudinaryFields === 3
  }),
  sessionCookie: "meetflow_session"
});
