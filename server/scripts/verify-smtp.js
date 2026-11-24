import { sendConfiguredTestEmail, verifySmtpConnection } from "../src/delivery.js";

const sendTestEmail = process.argv.includes("--send-test-email");

try {
  await verifySmtpConnection();
  console.log("SMTP connection and authentication verified.");
  if (sendTestEmail) {
    await sendConfiguredTestEmail();
    console.log("One test email was submitted to the configured test recipient.");
  } else {
    console.log("No email was sent. Set EMAIL_TEST_TO (or legacy SMTP_TEST_TO) and pass --send-test-email to send one test message.");
  }
} catch (error) {
  const code = error?.code || error?.name || "unknown";
  console.error(`SMTP verification failed (${code}). Credentials and message contents were not logged.`);
  process.exitCode = 1;
}
