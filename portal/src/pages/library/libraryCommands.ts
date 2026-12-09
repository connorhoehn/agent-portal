// The Agent library's bounded command grammar: search, the Kind facet, refresh
// and opening one asset by exact id or name. No React — testable under
// node:test. With an asset open, an author's short instruction (rename, retire,
// restore) goes to the library's record actions (W-7), which propose it; the
// person applies it in the composer's card. Nothing here writes.
import type { CollectionGrammar } from '../../components/collections/collectionCommands.ts';
import { KIND_LABEL, KIND_ORDER } from './libraryFormat.ts';
import type { LibraryAsset } from './types';

/** `show prompt assets`, `filter evaluator`, `show system prompt assets` … — the Kind select's options. */
export const LIBRARY_GRAMMAR: CollectionGrammar = {
  noun: 'assets',
  filters: Object.fromEntries(KIND_ORDER.map((kind) => [KIND_LABEL[kind].toLowerCase(), kind])),
};

/** The rows `open` may resolve: the assets the table currently shows. */
export const libraryTargets = (assets: readonly LibraryAsset[]) => assets.map((asset) => ({ id: asset.id, title: asset.name }));

/** W-7: what an open asset's composer sends to the library's record actions rather than the table grammar. */
export const ASSET_INSTRUCTION_EXAMPLES = ['rename to "New name"', 'retire', 'restore'] as const;
export function looksLikeAssetInstruction(text: string): boolean {
  return /^(?:please\s+)?(?:rename|call it|name it|retire|archive|restore|unretire|bring (?:it )?back)\b/i.test(text.trim());
}

export interface AssetProposal { assetId: string; assetName: string; operation: { action: string; args: Record<string, unknown> }; line: string }

/** W-7: an instruction for a NEW asset, which the agent drafts (POST /api/library/new/proposal). */
export const NEW_ASSET_EXAMPLE = 'a prompt that triages incoming bug reports into our three severities, with examples from last month\'s items';
export function looksLikeNewAsset(text: string): boolean {
  return /^(?:please\s+)?(?:(?:new|create|make|draft|write|add)\b|an?\s+(?:prompt|evaluator|system prompt|skill)\b)/i.test(text.trim()) && text.trim().length >= 12;
}
