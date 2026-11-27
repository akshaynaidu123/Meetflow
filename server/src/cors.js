const DEVELOPMENT_ORIGINS = new Set([
  "http://127.0.0.1:5173",
  "http://localhost:5173"
]);

const ALLOWED_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"]);
const ALLOWED_HEADERS = new Set(["content-type"]);

export function isDevelopmentOrigin(origin) {
  try {
    const parsed = new URL(origin);
    return parsed.protocol === "http:" && parsed.origin === origin && ["127.0.0.1", "localhost"].includes(parsed.hostname);
  } catch {
    return false;
  }
}

function sameRequestOrigin(req, origin) {
  try {
    const forwardedProtocol = req.get("x-forwarded-proto")?.split(",")[0]?.trim();
    const protocol = forwardedProtocol || (req.socket.encrypted ? "https" : "http");
    const requestOrigin = new URL(`${protocol}://${req.get("host")}`).origin;
    return origin === requestOrigin;
  } catch {
    return false;
  }
}

export function createCorsMiddleware({ clientOrigin, clientOrigins = [], nodeEnv }) {
  const allowedOrigins = new Set([clientOrigin, ...clientOrigins].filter(Boolean));
  if (nodeEnv !== "production") {
    for (const origin of DEVELOPMENT_ORIGINS) allowedOrigins.add(origin);
  }

  return (req, res, next) => {
    const origin = req.get("origin");
    const googleOAuthFormPost = req.method === "POST" &&
      req.path === "/api/auth/google/callback" &&
      req.is("application/x-www-form-urlencoded") &&
      origin === "https://accounts.google.com";
    if (googleOAuthFormPost) return next();
    if (!origin) {
      if (req.method === "OPTIONS") return res.sendStatus(204);
      return next();
    }

    const localOrigin = nodeEnv !== "production" && isDevelopmentOrigin(origin);
    if (!allowedOrigins.has(origin) && !localOrigin && !sameRequestOrigin(req, origin)) {
      // OAuth callback and browser navigation GETs are not CORS fetches. Leave
      // them routable, but do not grant cross-origin script access to responses.
      if (req.method === "GET" || req.method === "HEAD") return next();
      return res.status(403).json({ detail: "Origin is not allowed." });
    }

    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS");
    res.vary("Origin");

    if (req.method === "OPTIONS") {
      const requestedMethod = req.get("access-control-request-method")?.toUpperCase();
      if (requestedMethod && !ALLOWED_METHODS.has(requestedMethod)) {
        return res.status(403).json({ detail: "Requested method is not allowed." });
      }

      const requestedHeaders = String(req.get("access-control-request-headers") || "")
        .split(",")
        .map(header => header.trim().toLowerCase())
        .filter(Boolean);
      if (requestedHeaders.some(header => !ALLOWED_HEADERS.has(header))) {
        return res.status(403).json({ detail: "Requested headers are not allowed." });
      }
      if (requestedHeaders.length) res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      return res.sendStatus(204);
    }

    return next();
  };
}
