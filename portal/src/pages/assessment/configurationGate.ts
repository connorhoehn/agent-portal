// AT-5 (audit AS-39): what the Configuration page needs from a save's answer.
// A new target level is refused with 409 `gate: 'target-level'` and a sentence
// counting the teams whose headline changes; the page shows that sentence in
// place and resends with `confirm_target_change: true`.
import { HttpError } from '../../lib/writeJson.ts';
import { relativeTime } from '../../lib/relativeTime.ts';

/** The confirmation sentence when the save was held by the target-level gate, else null. */
export function targetChangePrompt(err: unknown): string | null {
  if (!(err instanceof HttpError)) return null;
  if (err.status !== 409 || err.gate !== 'target-level') return null;
  return err.message;
}

/** "Last changed by <name>, <when>." — null when the configuration was never saved. */
export function configurationChangedLine(cfg: { updated_at?: string | null; updated_by_name?: string | null }): string | null {
  if (!cfg.updated_at) return null;
  const when = relativeTime(cfg.updated_at);
  return cfg.updated_by_name ? `Last changed by ${cfg.updated_by_name}, ${when}.` : `Last changed ${when}.`;
}
