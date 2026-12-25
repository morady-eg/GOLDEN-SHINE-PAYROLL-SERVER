// The API's own contract: one version, one body limit, one timeout, one request id.
// These are the numbers every route shares; a route does not invent its own.

export const API_VERSION = "1";
/** The largest request body any route accepts. The handlers cap what they parse as well. */
export const MAX_BODY_BYTES = 64 * 1024;
/** How long a request may take before the Worker answers 504 and lets the work go. */
export const REQUEST_TIMEOUT_MS = 25_000;

export const API_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
} as const;

export const json = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { ...API_HEADERS, ...extra } });

/** Every refusal carries the request id, so a report from the app can be traced to one line in the log. */
export const fail = (status: number, code: string, requestId: string) => json({ error: code, request_id: requestId }, status);

/** `/v1/employees` and `/employees` are the same route; the prefix is stripped before matching. */
export function canonicalPath(pathname: string): string {
  const match = /^\/v(\d+)(\/.*)$/.exec(pathname);
  return match ? match[2] : pathname;
}

export function requestedVersion(pathname: string): string | null {
  const match = /^\/v(\d+)\//.exec(pathname);
  return match ? match[1] : null;
}

/** A wall clock the request cannot outlive. The work is not cancelled; it stops being awaited. */
export async function withTimeout<T>(work: Promise<T>, requestId: string, ms = REQUEST_TIMEOUT_MS): Promise<T | Response> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<Response>((resolve) => {
    timer = setTimeout(() => resolve(fail(504, "REQUEST_TIMEOUT", requestId)), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
