function parseOrigin(value, name, protocols) {
  const raw = String(value ?? "").trim();
  if (!raw) return "";

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${name} must be an absolute URL.`);
  }

  if (
    !protocols.includes(parsed.protocol) ||
    parsed.username ||
    parsed.password ||
    parsed.pathname !== "/" ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(`${name} must be an origin URL without credentials, path, query, or fragment.`);
  }
  return parsed.origin;
}

function isLoopbackHostname(hostname) {
  const host = String(hostname ?? "").toLowerCase();
  return host === "localhost" || host.endsWith(".localhost") || host === "::1" || host === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(host);
}

export function normalizeApiBaseUrl(value) {
  return parseOrigin(value, "VITE_API_BASE_URL", ["http:", "https:"]);
}

export function validateApiBaseUrlForBuild(value, { isVercelBuild = false } = {}) {
  const apiBaseUrl = normalizeApiBaseUrl(value);
  if (isVercelBuild && !apiBaseUrl) {
    throw new Error("VITE_API_BASE_URL must be set to the backend HTTPS origin for Vercel builds.");
  }
  if (isVercelBuild && !apiBaseUrl.startsWith("https://")) {
    throw new Error("VITE_API_BASE_URL must use HTTPS for Vercel builds.");
  }
  if (isVercelBuild && isLoopbackHostname(new URL(apiBaseUrl).hostname)) {
    throw new Error("VITE_API_BASE_URL must use a public backend origin, not a loopback host.");
  }
  return apiBaseUrl;
}

export function googleAuthUrl(apiBaseUrl, pageOrigin) {
  const page = new URL(pageOrigin);
  const path = apiUrlForPage("/api/auth/google", apiBaseUrl, page.hostname);
  const loginUrl = new URL(path, page.origin);
  loginUrl.searchParams.set("return_origin", page.origin);
  return loginUrl.toString();
}

export function safeMeetingDestination(value, pageOrigin) {
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return "";
  let page;
  let target;
  try {
    page = new URL(pageOrigin);
    target = new URL(value, page);
  } catch {
    return "";
  }
  if (target.origin !== page.origin || target.pathname !== "/meetings") return "";
  const params = [...target.searchParams.entries()];
  if (params.length === 0) return "/meetings";
  if (params.length !== 1 || params[0][0] !== "meeting" || !/^[A-Za-z0-9]{8}$/.test(params[0][1])) return "";
  return `/meetings?meeting=${encodeURIComponent(params[0][1].toUpperCase())}`;
}

export function consumePasswordResetToken(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    return { token: "", cleanUrl: "" };
  }
  const fragmentToken = new URLSearchParams(url.hash.slice(1)).get("token") || "";
  const queryToken = url.searchParams.get("token") || "";
  const token = fragmentToken || queryToken;
  if (token) {
    url.hash = "";
    url.searchParams.delete("token");
  }
  return {
    token,
    cleanUrl: `${url.pathname}${url.search}${token ? "" : url.hash}`
  };
}

export function resolveGoogleRedirectUri(configuredValue, clientOrigin, {
  isProduction = false,
  googleEnabled = true
} = {}) {
  const configured = String(configuredValue ?? "").trim();
  if (isProduction && googleEnabled && !configured) {
    throw new Error("GOOGLE_REDIRECT_URI must be explicitly set to the production backend callback URL.");
  }

  const fallbackOrigin = parseOrigin(clientOrigin, "CLIENT_ORIGIN", ["http:", "https:"]);
  const candidate = configured || `${fallbackOrigin}/api/auth/google/callback`;
  let redirectUrl;
  try {
    redirectUrl = new URL(candidate);
  } catch {
    throw new Error("GOOGLE_REDIRECT_URI must be a valid absolute HTTP(S) URL.");
  }

  const loopback = isLoopbackHostname(redirectUrl.hostname);
  if (
    !["http:", "https:"].includes(redirectUrl.protocol) ||
    redirectUrl.username ||
    redirectUrl.password ||
    redirectUrl.pathname !== "/api/auth/google/callback" ||
    redirectUrl.search ||
    redirectUrl.hash ||
    (isProduction && (redirectUrl.protocol !== "https:" || loopback))
  ) {
    throw new Error("GOOGLE_REDIRECT_URI must be the exact production backend callback URL; production requires a public HTTPS origin.");
  }
  return redirectUrl.toString();
}

export function normalizeWebSocketBaseUrl(value, apiBaseUrl = "", page = {}) {
  const configured = String(value ?? "").trim();
  let base;

  if (configured) {
    base = parseOrigin(configured, "VITE_WS_URL", ["ws:", "wss:"]);
  } else {
    const apiOrigin = normalizeApiBaseUrl(apiBaseUrl);
    if (apiOrigin) {
      const api = new URL(apiOrigin);
      base = `${api.protocol === "https:" ? "wss:" : "ws:"}//${api.host}`;
    } else if (page.host) {
      const protocol = page.protocol === "https:" ? "wss:" : "ws:";
      base = `${protocol}//${page.host}`;
    } else {
      return "";
    }
  }

  if (page.protocol === "https:" && base.startsWith("ws://")) {
    throw new Error("VITE_WS_URL must use WSS when the frontend uses HTTPS.");
  }
  return base;
}

export function createRuntimeConfig({ apiBaseUrl = "", webSocketUrl = "", pageProtocol = "", pageHost = "" } = {}) {
  const api = normalizeApiBaseUrl(apiBaseUrl);
  const ws = normalizeWebSocketBaseUrl(webSocketUrl, api, { protocol: pageProtocol, host: pageHost });
  return Object.freeze({ apiBaseUrl: api, webSocketBaseUrl: ws });
}

export function apiUrl(path, apiBaseUrl = "") {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) {
    throw new Error("API paths must be absolute paths on the configured API origin.");
  }
  return `${normalizeApiBaseUrl(apiBaseUrl)}${path}`;
}

export function apiUrlForPage(path, apiBaseUrl = "", pageHostname = "") {
  const apiOrigin = normalizeApiBaseUrl(apiBaseUrl);
  const hostname = String(pageHostname ?? "").trim().toLowerCase();
  const isVercelHost = hostname === "vercel.app" || hostname.endsWith(".vercel.app");

  if (isVercelHost && !apiOrigin) {
    throw new Error("VITE_API_BASE_URL is missing. Configure it with the Render backend HTTPS origin for this Vercel deployment.");
  }
  if (isVercelHost && !apiOrigin.startsWith("https://")) {
    throw new Error("VITE_API_BASE_URL must use HTTPS for Vercel deployments.");
  }
  return apiUrl(path, apiOrigin);
}

export function meetingWebSocketUrl({ webSocketUrl = "", apiBaseUrl = "", pageProtocol = "http:", pageHost = "127.0.0.1:5173", room, participantId } = {}) {
  const base = normalizeWebSocketBaseUrl(webSocketUrl, apiBaseUrl, { protocol: pageProtocol, host: pageHost });
  if (!base) throw new Error("A WebSocket host is required to join a meeting.");
  const url = new URL(`/ws/${encodeURIComponent(room)}/${encodeURIComponent(participantId)}`, `${base}/`);
  return url.toString();
}
