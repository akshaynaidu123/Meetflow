import nodemailer from "nodemailer";
import { config } from "./config.js";
import { createResendSender, createSendGridSender } from "./email-api.js";

export class DeliveryConfigurationError extends Error {}

function createSmtpTransport() {
  const smtp = config.smtp;
  const required = [
    ["SMTP_HOST", smtp.host],
    ["SMTP_PORT", smtp.port],
    ["SMTP_USER", smtp.user],
    ["SMTP_PASSWORD", smtp.password],
    ["SMTP_FROM", smtp.from]
  ];
  const missing = required.filter(([, value]) => value === 0 || !String(value ?? "").trim()).map(([name]) => name);
  if (missing.length) {
    throw new DeliveryConfigurationError(`Email OTP delivery is not configured. Set ${missing.join(", ")}.`);
  }
  if (!Number.isInteger(smtp.port) || smtp.port < 1 || smtp.port > 65535) {
    throw new DeliveryConfigurationError("SMTP_PORT must be a valid TCP port number.");
  }

  const transport = nodemailer.createTransport({
    host: smtp.host,
    port: smtp.port,
    secure: smtp.port === 465,
    requireTLS: smtp.port === 587,
    auth: { user: smtp.user, pass: smtp.password },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 20000,
    tls: { rejectUnauthorized: true },
    logger: false,
    debug: false
  });
  return { smtp, transport };
}

function createResendTransport() {
  try {
    return {
      from: config.email.resendFrom,
      send: createResendSender({ apiKey: config.email.resendApiKey, from: config.email.resendFrom })
    };
  } catch (error) {
    throw new DeliveryConfigurationError(error?.message || "Resend email is not configured.");
  }
}

function createSendGridTransport() {
  try {
    return {
      from: config.email.sendGridFrom,
      send: createSendGridSender({ apiKey: config.email.sendGridApiKey, from: config.email.sendGridFrom })
    };
  } catch (error) {
    throw new DeliveryConfigurationError(error?.message || "SendGrid email is not configured.");
  }
}

function createConfiguredEmailSender() {
  if (config.email.provider === "resend") return createResendTransport();
  if (config.email.provider === "sendgrid") return createSendGridTransport();
  const { smtp, transport } = createSmtpTransport();
  return {
    from: smtp.from,
    async send(message) {
      return transport.sendMail({ from: smtp.from, ...message });
    },
    close() {
      transport.close();
    }
  };
}

async function sendEmail(message) {
  const sender = createConfiguredEmailSender();
  try {
    await sender.send(message);
  } finally {
    sender.close?.();
  }
}

export async function verifyEmailProvider() {
  if (config.email.provider === "resend") {
    createResendTransport();
    return { provider: "resend", verified: false };
  }
  if (config.email.provider === "sendgrid") {
    createSendGridTransport();
    return { provider: "sendgrid", verified: false };
  }
  const { transport } = createSmtpTransport();
  try {
    await transport.verify();
    return { provider: "smtp", verified: true };
  } finally {
    transport.close();
  }
}

export async function verifySmtpConnection() {
  if (config.email.provider !== "smtp") {
    throw new DeliveryConfigurationError("SMTP verification requires EMAIL_PROVIDER=smtp.");
  }
  await verifyEmailProvider();
}

export async function sendConfiguredTestEmail() {
  const recipient = config.email.testRecipient;
  if (!recipient) {
    throw new DeliveryConfigurationError("Set EMAIL_TEST_TO to an explicitly authorized test recipient before sending a test email.");
  }
  await sendEmail({
    to: recipient,
    subject: `Meetflow ${config.email.provider} verification`,
    text: `This is the single Meetflow ${config.email.provider} verification email requested for setup. No OTP or password is included.`
  });
}

export async function sendOtp({ identity, code }) {
  await sendEmail({
    to: identity,
    subject: "Your Meetflow verification code",
    text: `Your Meetflow verification code is ${code}. It expires in 5 minutes. If you did not request this, you can ignore this email.`,
    html: `<p>Your Meetflow verification code is:</p><p style="font-size:28px;font-weight:700;letter-spacing:6px">${code}</p><p>It expires in 5 minutes. If you did not request this, you can ignore this email.</p>`
  });
}

export async function sendPasswordReset({ identity, resetUrl }) {
  await sendEmail({
    to: identity,
    subject: "Reset your Meetflow password",
    text: `Use this link to reset your Meetflow password. It expires in 30 minutes: ${resetUrl}`,
    html: `<p>Use this link to reset your Meetflow password. It expires in 30 minutes:</p><p><a href="${resetUrl}">Reset password</a></p><p>If you did not request this, you can ignore this email.</p>`
  });
}
