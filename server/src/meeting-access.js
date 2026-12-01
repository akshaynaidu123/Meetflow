export function joinableMeetingFilter(code) {
  return {
    code: String(code).toUpperCase(),
    status: { $nin: ["cancelled", "ended"] }
  };
}

