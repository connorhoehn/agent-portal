// The part of an Express response a start path writes: a status, a JSON body
// and (for a spend refusal) headers. A start path written against this type is
// served by its own route with the real response, and by another caller (the
// Pipelines Re-run, ledger PL-2) with `captureResponse`, so both go through the
// same authority and money checks rather than a second copy of them.

export interface StartResponse {
  status(code: number): { json(body: unknown): unknown };
  set(headers: Record<string, string>): unknown;
}

export interface CapturedResponse extends StartResponse {
  code: number;
  body: unknown;
  headers: Record<string, string>;
}

/** A response that keeps what the start path wrote, for its caller to answer with. */
export function captureResponse(): CapturedResponse {
  const out: CapturedResponse = {
    code: 200,
    body: undefined,
    headers: {},
    status(code: number) {
      out.code = code;
      return { json(body: unknown) { out.body = body; return out; } };
    },
    set(headers: Record<string, string>) { Object.assign(out.headers, headers); return out; },
  };
  return out;
}
