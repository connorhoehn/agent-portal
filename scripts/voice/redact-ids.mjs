// Identifiers the provider echoes back that name the account, not the session.
// The probes (probe-realtime, probe-voices, probe-middleware-body) append raw
// provider events to tracked recordings such as docs/voice/live-events.jsonl,
// so these fields are replaced before a line is written. Per-response ids
// (event_, resp_, item_) are harmless and stay.
//
// `user` is the account user identifier the Live API puts on `response.created`
// (ledger P-25, audit EH-22). Its redacted form matches the earlier recordings.
export const PROVIDER_ID_KEYS = Object.freeze({
  user: 'user-[redacted]',
});

/** The redacted value for an account-identifying field, or undefined when the field is not one. */
export function redactProviderId(key, value) {
  if (typeof value !== 'string' || !Object.hasOwn(PROVIDER_ID_KEYS, key)) return undefined;
  return PROVIDER_ID_KEYS[key];
}
