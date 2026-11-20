import nodemailer from "nodemailer";
import { config } from "./config.js";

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

export async function verifySmtpConnection() {
  const { transport } = createSmtpTransport();
  try {
    await transport.verify();
  } finally {
    transport.close();
  }
}

export async function sendConfiguredTestEmail() {
  const { smtp, transport } = createSmtpTransport();
  try {
    if (!smtp.testRecipient) {
      throw new DeliveryConfigurationError("Set SMTP_TEST_TO to an explicitly authorized test recipient before sending a test email.");
    }
    await transport.sendMail({
      from: smtp.from,
      to: smtp.testRecipient,
      subject: "Meetflow SMTP verification",
      text: "This is the single SMTP verification email requested for Meetflow setup. No OTP or password is included."
    });
  } finally {
    transport.close();
  }
}

export async function sendOtp({ identity, code }) {
  const { smtp, transport } = createSmtpTransport();
  try {
    await transport.sendMail({
      from: smtp.from,
      to: identity,
      subject: "Your Meetflow verification code",
      text: `Your Meetflow verification code is ${code}. It expires in 5 minutes. If you did not request this, you can ignore this email.`,
      html: `<p>Your Meetflow verification code is:</p><p style="font-size:28px;font-weight:700;letter-spacing:6px">${code}</p><p>It expires in 5 minutes. If you did not request this, you can ignore this email.</p>`
    });
  } finally {
    transport.close();
  }
}

export async function sendPasswordReset({ identity, resetUrl }) {
  const { smtp, transport } = createSmtpTransport();
  try {
    await transport.sendMail({
      from: smtp.from,
      to: identity,
      subject: "Reset your Meetflow password",
      text: `Use this link to reset your Meetflow password. It expires in 30 minutes: ${resetUrl}`,
      html: `<p>Use this link to reset your Meetflow password. It expires in 30 minutes:</p><p><a href="${resetUrl}">Reset password</a></p><p>If you did not request this, you can ignore this email.</p>`
    });
  } finally {
    transport.close();
  }
}
