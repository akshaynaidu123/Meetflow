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
  return apiBaseUrl;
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
