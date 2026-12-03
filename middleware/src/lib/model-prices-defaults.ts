// The checked-in default price table for the devbox's Claude inference
// profiles (DE-32). USD per 1K tokens, keyed by the BARE foundation-model id;
// `us.` / `eu.` / `apac.` / `global.` profiles resolve to these through
// `pricing.ts::normalizeModelId`.
//
// WHAT THESE NUMBERS ARE, STATED SO NOBODY MISTAKES THEM FOR THE BILL. They
// are Anthropic's FIRST-PARTY list prices, read from
// https://platform.claude.com/docs/en/about-claude/pricing on 2026-10-28
// (base input / 5-minute cache write / cache read / output). Bedrock is
// partner-operated with its own price list, and neither the AWS pricing page
// nor the Price List API publishes current-generation Anthropic models in a
// form a script can read — the Bedrock page was checked the same day and
// carries no figures in its text. Bedrock's on-demand rates have tracked the
// first-party list closely, but nothing in this tree has measured that, so a
// cost priced from this table is recorded with `cost_basis = 'estimated'`,
// never 'reported'.
//
// OVERRIDE, DON'T EDIT. The operator supplies the real rates in SSM
// `/orgiq/pricing/model_prices` (the console's on-demand rate, with the URL
// and date as `source`); an SSM row replaces the default for the same id.
// `MODEL_PRICES_DEFAULTS=off` drops this table entirely so an unsupplied
// model prices to null, which was the behaviour before DE-32.
//
// Only the models the devbox may run (`DEVBOX_ALLOWED_MODELS`,
// infra/lib/devbox-stack.ts) are listed. Nothing else in the platform calls
// an Anthropic model — AWS-native models only — so a wider table would only
// invite one.
//
// THE ONE OTHER PROVIDER: the voice navigator (docs/voice-navigator-spec.md
// §7, docs/voice-navigator-gaps.md G11) runs on OpenAI's Live API. Its voice
// bills per minute (`OPENAI_LIVE_USD_PER_MINUTE`, the default of
// VOICE_USD_PER_MINUTE in lib/voice/config.ts), and the Responses model the
// voice delegates its functions to bills per token, which is the
// `gpt-6-luna` row below (input / cached input / output, standard tier,
// short context). Both were read from OpenAI's pricing page on 2026-11-08.
// The voice ledger's own override is VOICE_DELEGATION_USD_PER_1M_INPUT /
// _OUTPUT (lib/voice/config.ts); an SSM row replaces this one like any other.

import type { BedrockPrice } from './pricing.js';

export interface ModelPriceEntry extends BedrockPrice {
  source: string;
  effectiveFrom: string;
}

const SOURCE =
  'Anthropic first-party list price, https://platform.claude.com/docs/en/about-claude/pricing, read 2026-10-28; '
  + 'Bedrock on-demand is partner-priced and unverified — override in SSM /orgiq/pricing/model_prices';
const EFFECTIVE_FROM = '2026-10-28';

const OPENAI_SOURCE =
  'OpenAI API list price (standard tier, short context), https://developers.openai.com/api/docs/pricing, read 2026-11-08; '
  + 'override with VOICE_DELEGATION_USD_PER_1M_INPUT / _OUTPUT or SSM /orgiq/pricing/model_prices';
const OPENAI_EFFECTIVE_FROM = '2026-11-08';

/**
 * `gpt-live-1`, the voice itself: USD per minute of session, billed per second
 * (OpenAI pricing page, "GPT-Live sessions", read 2026-11-08). Delegated
 * model tokens are billed separately, at the delegation model's row.
 */
export const OPENAI_LIVE_USD_PER_MINUTE = 0.05;

/**
 * Milo's three per-unit meters (ledger M-5, audit F8; lib/meeting-assistant/usage-meter.ts). ESTIMATES, booked with
 * `cost_basis = 'estimated'`; each has an env override of the same name, read by usage-meter.ts.
 *  - MILO_TRANSCRIBE_USD_PER_MINUTE: one person's streamed audio on `gpt-live-transcribe`, per minute streamed. $0.017 is the
 *    figure the Milo audit used for F8 (docs/milo-rebuild/AUDIT-2026-11-19.md); not re-read from a price page.
 *  - MILO_TTS_USD_PER_1M_CHARS: text sent to `gpt-4o-mini-tts`, per million characters. That model bills text-in and audio-out
 *    tokens; $15 per million characters is OpenAI's per-character list price for its `tts-1` voice, which comes to about
 *    $0.015 a spoken minute, the same order as the token pricing. An estimate until a usage block is read.
 * The Decide model's tokens are priced at its row in the table below (`gpt-5.4-mini`).
 */
export const MILO_TRANSCRIBE_USD_PER_MINUTE = 0.017;
export const MILO_TTS_USD_PER_1M_CHARS = 15;

/** $/MTok on the page → $/1K here. */
function perK(perMillion: number): number {
  return perMillion / 1000;
}

export const DEFAULT_MODEL_PRICES: Readonly<Record<string, ModelPriceEntry>> = Object.freeze({
  // The devbox default and small/fast model.
  'anthropic.claude-haiku-4-5-20251001-v1:0': {
    input: perK(1), output: perK(5), cacheWrite: perK(1.25), cacheRead: perK(0.10),
    source: SOURCE, effectiveFrom: EFFECTIVE_FROM,
  },
  'anthropic.claude-sonnet-5': {
    input: perK(2), output: perK(10), cacheWrite: perK(2.50), cacheRead: perK(0.20),
    source: SOURCE, effectiveFrom: EFFECTIVE_FROM,
  },
  'anthropic.claude-opus-4-8': {
    input: perK(5), output: perK(25), cacheWrite: perK(6.25), cacheRead: perK(0.50),
    source: SOURCE, effectiveFrom: EFFECTIVE_FROM,
  },
  // The voice navigator's delegation model (lib/voice/config.ts VOICE_DELEGATION_MODEL).
  'gpt-6-luna': {
    input: perK(0.10), output: perK(0.50), cacheRead: perK(0.01),
    source: OPENAI_SOURCE, effectiveFrom: OPENAI_EFFECTIVE_FROM,
  },
  // Milo's Decide model (lib/meeting-assistant/turn/decide.ts DEFAULT_DECIDE_MODEL), ledger M-5. AN ESTIMATE: the GPT-5 mini
  // list price ($0.25 input, $0.025 cached, $2.00 output per million tokens), not read for gpt-5.4-mini itself.
  'gpt-5.4-mini': {
    input: perK(0.25), output: perK(2.00), cacheRead: perK(0.025),
    source: 'Estimate: the GPT-5 mini list price, not read for gpt-5.4-mini; override in SSM /orgiq/pricing/model_prices',
    effectiveFrom: '2026-12-02',
  },
});
