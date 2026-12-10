/** Reads the message out of a FastAPI error body instead of showing its raw JSON. */
export function readableErrorText(text: string): string {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return text.trim();
  }
  const detail = (body as { detail?: unknown; message?: unknown } | null)?.detail
    ?? (body as { message?: unknown } | null)?.message;
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) {
    // FastAPI validation errors: [{ loc: [...], msg: "..." }]
    return detail.map((item) => {
      const row = item as { loc?: unknown[]; msg?: unknown };
      const field = Array.isArray(row.loc) ? row.loc.filter((part) => part !== "body").join(".") : "";
      return typeof row.msg === "string" ? (field ? `${field}: ${row.msg}` : row.msg) : JSON.stringify(item);
    }).join("; ");
  }
  if (detail && typeof detail === "object") {
    const message = (detail as { message?: unknown }).message;
    if (typeof message === "string") return message;
  }
  return text.trim();
}
