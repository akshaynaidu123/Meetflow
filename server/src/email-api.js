const RESEND_ENDPOINT = "https://api.resend.com/emails";

export class EmailProviderError extends Error {
  constructor(code = "EMAIL_PROVIDER_ERROR") {
    super("The email provider could not accept the message.");
    this.name = "EmailProviderError";
    this.code = code;
  }
}

function safeErrorCode(value) {
  const code = String(value || "EMAIL_PROVIDER_ERROR");
  return /^[A-Z0-9_]{1,32}$/.test(code) ? code : "EMAIL_PROVIDER_ERROR";
}

export function createResendSender({ apiKey, from, fetchImpl = fetch, timeoutMs = 10000 }) {
  if (!String(apiKey || "").trim() || !String(from || "").trim()) {
    throw new Error("RESEND_API_KEY and RESEND_FROM are required.");
  }
  if (typeof fetchImpl !== "function") throw new TypeError("fetchImpl must be a function.");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60000) {
    throw new RangeError("timeoutMs must be an integer between 1 and 60000.");
  }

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
      throw new EmailProviderError(safeErrorCode(error?.code || error?.name));
    }
  };
}
