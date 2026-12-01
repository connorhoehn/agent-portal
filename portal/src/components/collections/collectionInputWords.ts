// What a list page's table input is called, in one place (CO-3, AG-5, AG-6, AG-11).
// "Agent" means asking an assistant and getting an answer; this input never does
// that, so it is named for what it does: "Filter" when it only searches, filters,
// opens and refreshes the table; "Commands" when the page adds its own phrases;
// "or ask" where the tenant's records answer a fixed set of questions
// (lib/tenantAnswer.ts). No React here.

export interface CollectionInputWords {
  does: 'filter' | 'commands';
  /** The chip beside the input. */
  chip: string;
  /** The submit button. */
  submit: string;
  /** The help popover's title and first line. */
  title: string;
  help: string;
  /** Appended to the page's label for the composer's accessible name. */
  noun: string;
}

export function collectionInputWords(does: 'filter' | 'commands', answering: boolean): CollectionInputWords {
  const base = does === 'filter'
    ? { chip: 'Filter', submit: 'Filter', title: 'Filter this table', noun: 'filter',
        help: 'Search, filter, open or refresh this table with the phrases below. It does not ask an assistant.' }
    : { chip: 'Commands', submit: 'Apply', title: 'Table commands', noun: 'commands',
        help: 'Search, filter or refresh this table, or run the page’s own actions, with the phrases below. It does not ask an assistant.' };
  return answering ? { ...base, does, chip: `${base.chip} or ask`, submit: base.submit } : { ...base, does };
}

/** Where a tenant's questions are answered, when not on its list pages. */
const ASK_ELSEWHERE: Readonly<Record<string, string>> = {
  orgiq: 'To ask a question, use Search or the Agent pane on an initiative.',
};

/**
 * A phrase the table does not know (AG-11): the rejection says why, with the page's own scope
 * note, and where a question goes instead. Other refusals pass through unchanged.
 */
export function collectionRejection(message: string, scopeNote: string, tenant: string | null | undefined, answering: boolean): string {
  if (!/not recognized/i.test(message)) return message;
  const elsewhere = !answering && tenant ? ASK_ELSEWHERE[tenant] : undefined;
  return [message, scopeNote, answering ? 'Questions it answers are listed under the info button.' : elsewhere ?? 'Questions are not answered here.']
    .filter(Boolean).join(' ');
}
