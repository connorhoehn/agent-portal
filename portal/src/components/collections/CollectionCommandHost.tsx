// Reusable input host: each collection declares its commands, scope and actions.
// It never invents a chat channel, invokes an unrelated agent or executes a
// proposed mutation before the user confirms that specific operation.
import { Fragment, useRef, useState } from 'react';
import { AgentProposalCard, ColumnDock, type AgentProposalOperation } from '@connorhoehn/ui-components';
import { IconButton, InlinePopover, InfoIcon, Stack, T, Tooltip } from '@connorhoehn/ui-components/shared';
import { VoiceConfirmCard } from '@connorhoehn/ui-components/voice';
import type { ComposerPrompt } from '@connorhoehn/ui-components/social/rich-composer';
import { ConversationComposer } from '../../lib/conversationComposer';
import { useSession } from '../../lib/auth';
import { askTenantAnswer, tenantAnswerExamples, tenantAnswers, type TenantAnswerFact } from '../../lib/tenantAnswer';
import { collectionInputWords, collectionRejection } from './collectionInputWords';
import { collectionSubmitReason } from '../../lib/composerSubmitReason';

export interface CollectionCommandResult {
  message: string;
  confirmation?: { title: string; body: string; label: string; confirm(): Promise<string> };
  /** A typed proposal (an agent's operations, each applied or held on its own): shown as an
   *  AgentProposalCard above the input, with a reason asked inline on each operation that needs one.
   *  `apply` receives the trimmed reasons by operation id and returns the result sentence. */
  proposal?: { title: string; summary?: string; operations: readonly AgentProposalOperation[]; hint?: string; tone?: 'default' | 'destructive'; apply(reasons: Record<string, string>): Promise<string> };
}
export interface CollectionCommandAdapter {
  id: string;
  label: string;
  examples: readonly string[];
  scopeNote: string;
  placeholder: string;
  /** What the input does, said on its chip and button (CO-3, AG-5): `filter` only searches,
   *  filters, opens and refreshes the table; `commands` (the default) also runs the page's own
   *  phrases. Never "Agent": nothing here asks an assistant. */
  does?: 'filter' | 'commands';
  execute(text: string): CollectionCommandResult | Promise<CollectionCommandResult>;
  /** A page whose rows are the records a fixed-fact answer cites narrows its table to them; null puts the rows back. */
  showAnswer?(answer: TenantAnswerFact | null): void;
}

/** A page with no declared adapter must omit the host and document why in its
 * route audit contract. Merely rendering an input is not supported coverage.
 *
 * The host docks itself (`ColumnDock`, ui-components 2.448.0): wherever the
 * section that owns the table mounts it, the composer renders at the bottom of
 * the content column (`DockedColumn` — BuildSectionLayout, SectionContent),
 * spanning it, with every other block of the page above it. It still drives
 * that section's table: the portal keeps it in the section's React tree. In a
 * host with no dock it renders in place. */
export function CollectionCommandHost({ adapter, disabled = false, disabledReason, prompts, inPlace = false }: {
  adapter: CollectionCommandAdapter;
  disabled?: boolean;
  /** Why `disabled` (said on Apply and under the input); default: wait for the current change. */
  disabledReason?: string;
  /** Items on the page that wait on a person (agent questions, work to review), as the composer's
   *  prompt deck — answered here, paged with the keyboard, instead of a block above the composer.
   *  A record page's own dialogue rides here too (G57: a waiting decision's numbered options,
   *  picked with 1–9): while one is open the composer draws it instead of the free text, and
   *  Esc hides it to give the table commands back. */
  prompts?: readonly ComposerPrompt[];
  /** Render where it is mounted instead of docking at the enclosing column's bottom. A list-rail
   *  frame passes the host as its `footer`, which already sits under the record only: docking it
   *  would span the column and cut the list rail short of the content height. */
  inPlace?: boolean;
}) {
  const { session } = useSession();
  const answering = tenantAnswers(session?.tenant);
  const words = collectionInputWords(adapter.does ?? 'commands', answering);
  const [notice, setNotice] = useState<{ text: string; tone: 'info' | 'danger'; answer?: boolean } | null>(null);
  const [pending, setPending] = useState<CollectionCommandResult['confirmation']>();
  const [proposal, setProposal] = useState<CollectionCommandResult['proposal']>();
  const [applying, setApplying] = useState(false);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const helpRef = useRef<HTMLButtonElement>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const submit = async (text: string) => {
    if (disabled || locked.current || pending || proposal) return false;
    locked.current = true; setBusy(true);
    adapter.showAnswer?.(null);
    try {
      const result = await adapter.execute(text);
      setNotice({ text: result.message, tone: 'info' });
      setPending(result.confirmation);
      setProposal(result.proposal);
      return true;
    } catch (error) {
      const message = error instanceof Error ? error.message : 'The command could not be completed.';
      // A phrase the page's bounded commands do not know may be a question its workspace can answer from its own
      // records; only a rejection asks, and a failed ask keeps the rejection.
      const answer = answering && /not recognized|no matching record/i.test(message) ? await askTenantAnswer(session?.tenant, text) : null;
      if (answer) { adapter.showAnswer?.(answer); setNotice({ text: answer.text, tone: 'info', answer: true }); return true; }
      setNotice({ text: collectionRejection(message, adapter.scopeNote, session?.tenant, answering), tone: 'danger' });
      return false;
    } finally { locked.current = false; setBusy(false); }
  };
  const Dock = inPlace ? Fragment : ColumnDock;
  // Why Apply is off (ui-components 2.515.6); an empty box and a running command say nothing.
  const submitDisabledReason = collectionSubmitReason({ disabled, disabledReason, confirming: !!pending || !!proposal, commandCount: adapter.examples.length });
  return <Dock><Stack gap="none" className="shrink-0 min-w-0" data-testid="collection-command-host" data-collection-command={adapter.id} data-does={words.does}>
    {/* The proposal waits in the layout, above the input it came from (U-4): never a modal over the table. */}
    {(pending || proposal) && <Stack gap="none" className="mx-[var(--ui-page-gutter)] mb-2">
    {pending && <VoiceConfirmCard tone="destructive" data-testid="collection-command-confirm"
      pending={{ title: pending.title, detail: pending.body, confirmLabel: pending.label, cancelLabel: 'Keep it', hideDecisionToggle: true, clickOnly: true,
        onCancel: () => { setPending(undefined); setNotice({ text: 'Operation dismissed. Nothing was changed.', tone: 'info' }); },
        onConfirm: () => {
          if (locked.current) return;
          const action = pending; setPending(undefined); locked.current = true; setBusy(true);
          void action.confirm().then(text => setNotice({ text, tone: 'info' }), error => setNotice({
            text: error instanceof Error ? error.message : 'The operation failed.', tone: 'danger',
          })).finally(() => { locked.current = false; setBusy(false); });
        } }} />}
    {proposal && <AgentProposalCard data-testid="collection-command-proposal"
      title={proposal.title} {...(proposal.summary ? { summary: proposal.summary } : {})} operations={proposal.operations}
      state={applying ? 'applying' : 'waiting'} {...(proposal.hint ? { hint: proposal.hint } : {})} {...(proposal.tone ? { tone: proposal.tone } : {})}
      onDiscard={() => { if (applying) return; setProposal(undefined); setNotice({ text: 'Proposal discarded. Nothing was changed.', tone: 'info' }); }}
      onApply={reasons => {
        if (locked.current) return;
        const action = proposal; locked.current = true; setBusy(true); setApplying(true);
        // F-10: only a made change clears the card; a failed Apply keeps the proposal and the reasons typed on it, beside the failure.
        void action.apply(reasons).then(text => { setProposal(undefined); setNotice({ text, tone: 'info' }); }, error => setNotice({
          text: `${error instanceof Error ? error.message : 'The operation failed.'} The proposal is still here to try again or discard.`, tone: 'danger',
        })).finally(() => { setApplying(false); locked.current = false; setBusy(false); });
      }} />}
    </Stack>}
    <ConversationComposer channel={null} context={{ kind: 'document', id: adapter.id, title: `${words.chip} · ${adapter.label}` }}
      capabilities={{ maySend: false, agent: { allowed: true } }} defaultMode="agent" mode="agent"
      offModes={{ chat: 'This input controls the table; it does not post to a conversation', terminal: 'This table has no terminal' }}
      label={`${adapter.label} ${words.noun}`} inputLabel={`${adapter.label} ${words.noun}`} presentation="prompt"
      data-testid="collection-command-composer" composerTestId="collection-command-input"
      // The input drives the table, so wherever the composer names its mode it says Filter or Commands, never Agent.
      modeLabels={{ agent: words.chip }}
      modePlaceholders={{ agent: adapter.placeholder }}
      submitLabel={{ agent: words.submit }} answersFocus disabled={disabled || busy || !!pending || !!proposal}
      {...(submitDisabledReason ? { submitDisabledReason } : {})}
      allowEmoji={false} persistDraft={false} onAgent={submit}
      {...(prompts?.length ? { prompts } : {})}
      // The help button stays in reach on the folded idle row too.
      modeRowEndOnIdle
      modeRowEnd={<><Tooltip content="Supported table commands"><IconButton ref={helpRef} size="sm" aria-label={`Available ${adapter.label.toLowerCase()} commands`}
        icon={<InfoIcon size={14} />} aria-haspopup="dialog" aria-expanded={helpOpen} onClick={() => setHelpOpen(!helpOpen)} /></Tooltip>
        <InlinePopover open={helpOpen} onClose={() => setHelpOpen(false)} trigger={helpRef} kind="command-help"
          aria-label={`Available ${adapter.label.toLowerCase()} commands`} className="max-w-md p-4">
          <Stack gap="sm"><T size="sm" weight="semibold">{words.title}</T>
            <T size="xs" tone="secondary">{words.help}</T>
            <Stack as="ul" gap="xs">{adapter.examples.map(example => <li key={example}><T size="sm">{example}</T></li>)}</Stack>
            {answering && <><T size="xs" tone="secondary">It also answers these questions from the same rows, and changes nothing:</T>
              <Stack as="ul" gap="xs" data-testid="collection-command-questions">{tenantAnswerExamples(session?.tenant).map(question => <li key={question}><T size="sm">{question}</T></li>)}</Stack></>}
            <T size="xs" tone="secondary">{adapter.scopeNote}</T>
          </Stack>
        </InlinePopover></>}
      status={notice ? { text: notice.text, tone: notice.tone, onDismiss: () => { if (notice.answer) adapter.showAnswer?.(null); setNotice(null); }, 'data-testid': notice.answer ? 'collection-command-answer' : 'collection-command-result' } : null} />
  </Stack></Dock>;
}
