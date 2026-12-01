// What a chat attachment may be (S-3, CM-28). The rule itself is the BFF's:
// GET /api/uploads/rules hands over the same type pattern and byte cap the
// upload PUT enforces (middleware/src/lib/gateway-attachments.ts), so a file
// that will be refused is refused when it is picked, in words, and the two
// checks cannot drift. Until the rule has loaded nothing is refused here; the
// server still refuses, and `plainUploadError` words its answer.

/** `accept`: the content types the composer's picker and drop take (`acceptFiles`); older servers leave it out. */
export interface UploadRule { maxBytes: number; maxSize: string; typePattern: string; accept?: string; kinds: string }

interface PickedFile { name: string; size: number; type: string }

/** The content type the upload is sent with: the browser's guess, or none at all. */
const sentType = (file: PickedFile) => (file.type || 'application/octet-stream').split(';')[0]!.trim().toLowerCase();

/** Why `file` would be refused, as a sentence naming it, or null when it may be attached. */
export function refusalFor(file: PickedFile, rule: UploadRule | null): string | null {
  if (!rule) return null;
  let allowed = true;
  try { allowed = new RegExp(`^(?:${rule.typePattern})$`, 'i').test(sentType(file)); } catch { allowed = true; }
  if (!allowed) return `${file.name} can't be attached. You can share files up to ${rule.maxSize}: ${rule.kinds}.`;
  if (file.size > rule.maxBytes) return `${file.name} is larger than the ${rule.maxSize} limit.`;
  return null;
}

/** Splits a pick into what may go and one sentence for each file that may not. */
export function screenFiles<F extends PickedFile>(files: readonly F[], rule: UploadRule | null): { accepted: F[]; refusals: string[] } {
  const accepted: F[] = []; const refusals: string[] = [];
  for (const file of files) { const why = refusalFor(file, rule); if (why) refusals.push(why); else accepted.push(file); }
  return { accepted, refusals };
}

/** A server refusal ("HTTP 415", "file exceeds 10485760 byte limit") as a sentence about `name`. */
export function plainUploadError(name: string, raw: string | undefined, rule: UploadRule | null): string {
  const text = raw ?? '';
  if (/\b415\b|unsupported|cannot be attached/i.test(text)) return rule ? `${name} can't be attached. You can share files up to ${rule.maxSize}: ${rule.kinds}.` : `${name} is not a kind of file that can be attached.`;
  if (/\b413\b|too large|exceeds|larger than/i.test(text)) return `${name} is larger than the ${rule?.maxSize ?? 'upload'} limit.`;
  if (/\b403\b|forbidden/i.test(text)) return `You can no longer share files in this conversation.`;
  if (/\b401\b/.test(text)) return `Your session ended; sign in again to send ${name}.`;
  return `${name} could not be sent. Try again in a moment.`;
}

let loaded: UploadRule | null = null;
let loading: Promise<UploadRule | null> | null = null;

/** The rule once loaded (null before), and a one-time fetch of it. */
export function currentUploadRule(): UploadRule | null { return loaded; }
export function loadUploadRule(): Promise<UploadRule | null> {
  loading ??= fetch('/api/uploads/rules', { credentials: 'include' })
    .then(async (res) => (res.ok ? (loaded = await res.json() as UploadRule) : null))
    .catch(() => { loading = null; return null; });
  return loading;
}
