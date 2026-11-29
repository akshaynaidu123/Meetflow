import { sendConfiguredTestEmail, verifyEmailProvider } from "../src/delivery.js";
import { config } from "../src/config.js";

const sendTestEmail = process.argv.includes("--send-test-email");

try {
  const result = await verifyEmailProvider();
  if (result.provider === "smtp") {
    console.log("SMTP connection and authentication verified.");
  } else {
    console.log(`${result.provider} settings are present. This check did not contact the API or verify the API key.`);
  }

  if (sendTestEmail) {
    await sendConfiguredTestEmail();
    console.log(`One test message was accepted by ${config.email.provider} for the configured test recipient.`);
  } else {
    console.log("No email was sent. Set EMAIL_TEST_TO and pass --send-test-email to send one test message.");
  }
} catch (error) {
  const code = /^[A-Z0-9_]{1,32}$/.test(String(error?.code || ""))
    ? error.code
    : error?.name === "DeliveryConfigurationError" ? "CONFIGURATION" : "EMAIL_PROVIDER_ERROR";
  console.error(`Email verification failed (${code}). Credentials and message contents were not logged.`);
  process.exitCode = 1;
}
