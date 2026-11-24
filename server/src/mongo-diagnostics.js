function safeToken(value) {
  const token = String(value ?? "");
  return /^[A-Za-z0-9_.:-]{1,80}$/.test(token) ? token : "";
}

function safeAddress(value) {
  const address = String(value ?? "");
  return /^[A-Za-z0-9.[\]:_-]{1,180}$/.test(address) ? address : "";
}

export function summarizeMongoConnectionError(error) {
  const summaries = [];
  const seen = new Set();
  const append = (label, item) => {
    if (!item) return;
    const name = safeToken(item.name) || "Error";
    const code = safeToken(item.code);
    const address = safeAddress(label);
    const summary = `${address ? `${address} ` : ""}${name}${code ? ` (${code})` : ""}`;
    if (!seen.has(summary)) {
      seen.add(summary);
      summaries.push(summary);
    }
  };

  append("", error);
  append("", error?.cause);
  append("", error?.reason?.cause);
  const servers = error?.reason?.servers;
  if (servers && typeof servers[Symbol.iterator] === "function") {
    for (const [address, server] of servers) {
      append(address, server?.error || server?.description?.error || server?.description);
    }
  }

  return summaries.length ? summaries.join("; ").slice(0, 600) : "No safe driver error details were available.";
}
