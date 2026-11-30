const AUTH_ERROR_MESSAGES = Object.freeze({
  google_not_configured: "Google sign-in is not configured yet. Contact your administrator.",
  google_cancelled: "Google sign-in was cancelled. You can try again or use email.",
  google_failed: "Google sign-in could not be completed. Please try again.",
  google_unverified: "Use a Google account with a verified email address.",
  google_account_conflict: "This email is already linked to a different Google account."
});

export function authErrorMessage(search) {
  const reason = new URLSearchParams(search).get("authError");
  if (!reason) return "";
  return Object.hasOwn(AUTH_ERROR_MESSAGES, reason)
    ? AUTH_ERROR_MESSAGES[reason]
    : AUTH_ERROR_MESSAGES.google_failed;
}
