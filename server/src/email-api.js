const RESEND_ENDPOINT = "https://api.resend.com/emails";
const SENDGRID_ENDPOINT = "https://api.sendgrid.com/v3/mail/send";
const SAFE_NETWORK_ERROR_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "EAI_AGAIN",
  "ENOTFOUND",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_SOCKET"
]);

export class EmailProviderError extends Error {
  constructor(code = "EMAIL_PROVIDER_ERROR") {
    super("The email provider could not accept the message.");
    this.name = "EmailProviderError";
    this.code = code;
  }
}

function safeErrorCode(error) {
  const name = String(error?.name || "");
  if (/^(TimeoutError|AbortError)$/i.test(name)) return "TIMEOUT";
  const code = String(error?.code || name || "EMAIL_PROVIDER_ERROR").toUpperCase();
  return SAFE_NETWORK_ERROR_CODES.has(code) ? code : "EMAIL_PROVIDER_ERROR";
}

function validateSenderOptions({ apiKey, from, fetchImpl, timeoutMs }, apiKeyName, fromName) {
  if (!String(apiKey || "").trim() || !String(from || "").trim()) {
    throw new Error(`${apiKeyName} and ${fromName} are required.`);
  }
  if (typeof fetchImpl !== "function") throw new TypeError("fetchImpl must be a function.");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) {
    throw new RangeError("timeoutMs must be an integer between 1 and 60000.");
  }
}

function sendGridSenderAddress(value) {
  const sender = String(value).trim();
  const match = sender.match(/^(.*?)\s*<([^<>]+)>$/);
  if (!match) return { email: sender };
  const name = match[1].trim();
  return { email: match[2].trim(), ...(name ? { name } : {}) };
}

export function createResendSender({ apiKey, from, fetchImpl = fetch, timeoutMs = 10000 }) {
  validateSenderOptions({ apiKey, from, fetchImpl, timeoutMs }, "RESEND_API_KEY", "RESEND_FROM");

  return async function sendWithResend({ to, subject, text, html }) {
    try {
      const response = await fetchImpl(RESEND_ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ from, to: [to], subject, text, html }),
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!response.ok) throw new EmailProviderError(`HTTP_${response.status}`);
    } catch (error) {
      if (error instanceof EmailProviderError) throw error;
      throw new EmailProviderError(safeErrorCode(error));
    }
  };
}

export function createSendGridSender({ apiKey, from, fetchImpl = fetch, timeoutMs = 10000 }) {
  validateSenderOptions({ apiKey, from, fetchImpl, timeoutMs }, "SENDGRID_API_KEY", "SENDGRID_FROM");

  return async function sendWithSendGrid({ to, subject, text, html }) {
    const content = [];
    if (typeof text === "string") content.push({ type: "text/plain", value: text });
    if (typeof html === "string") content.push({ type: "text/html", value: html });

    try {
      const response = await fetchImpl(SENDGRID_ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          personalizations: [{ to: [{ email: to }] }],
          from: sendGridSenderAddress(from),
          subject,
          content
        }),
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (response.status !== 202) throw new EmailProviderError(`HTTP_${response.status}`);
    } catch (error) {
      if (error instanceof EmailProviderError) throw error;
      throw new EmailProviderError(safeErrorCode(error));
    }
  };
}
