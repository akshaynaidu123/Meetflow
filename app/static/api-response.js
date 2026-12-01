function isJsonContentType(contentType) {
  const mediaType = String(contentType ?? "").split(";", 1)[0].trim().toLowerCase();
  return mediaType === "application/json" || mediaType.endsWith("+json");
}

export async function parseApiResponse(response) {
  const jsonResponse = isJsonContentType(response.headers.get("content-type"));
  let data;

  if (jsonResponse) {
    try {
      data = await response.json();
    } catch {
      const error = new Error("The backend returned invalid JSON. Please try again.");
      error.status = response.status;
      throw error;
    }
  }

  if (!response.ok) {
    const error = new Error(data?.detail || `Request failed (${response.status}).`);
    error.status = response.status;
    if (typeof data?.code === "string") error.code = data.code;
    throw error;
  }

  if (!jsonResponse) {
    const error = new Error("The API returned a web page instead of JSON. Check the backend URL and try again.");
    error.status = response.status;
    throw error;
  }

  return data;
}
