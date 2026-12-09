// Ledger PL-2: an author writes and changes a workflow from the Workflows
// composer. The instruction is sent for a proposal (POST
// /api/pipelines/workflows/proposal), the proposal is a card in the composer
// itself, and Apply writes it (POST /api/pipelines/workflows/apply). No form,
// no dialog: the same shape as the Agent library's asset instructions.

import { useMemo, useState } from 'react';
import type { ComposerPrompt } from '@connorhoehn/ui-components/social/rich-composer';
import { sendJson } from '../../lib/writeJson';
import type { CollectionCommandAdapter } from '../../components/collections/CollectionCommandHost';

export const NEW_WORKFLOW_EXAMPLES = [
  'New workflow Rotate stale keys: list keys older than 90 days; open a ticket for each owner; revoke after a week',
  'New workflow Weekly spend check for Assessment: read the week’s spend; flag a team over budget',
];
export const EDIT_WORKFLOW_EXAMPLES = ['rename to <new name>', 'add step: <what it does>', 'remove step 2', 'withdraw', 'restore'];

const CREATE = /^(?:please\s+)?(?:new|write|create|draft|add|make)\s+(?:a\s+|an\s+)?(?:new\s+)?workflow\b/i;
const EDIT = /^(?:please\s+)?(rename|call it|add (?:a )?step|append|remove step|delete step|drop step|withdraw|retire|dismiss|restore|bring (?:it )?back)\b/i;

export function looksLikeWorkflowInstruction(text: string, onWorkflow: boolean): boolean {
  const t = text.trim();
  return CREATE.test(t) || (onWorkflow && EDIT.test(t));
}

interface Proposal { definitionId: string | null; title: string; operation: { action: string; args: Record<string, unknown> }; line: string }

/**
 * Wrap a page's collection adapter so an author's workflow instruction is
 * proposed and applied from the composer's card. `definitionId` is the open
 * workflow (null on the list); `onApplied` gets the written definition's id.
 */
export function useWorkflowAuthoring(opts: {
  base: CollectionCommandAdapter;
  canAuthor: boolean;
  definitionId: string | null;
  title: string;
  onApplied: (definitionId: string) => void;
}): { adapter: CollectionCommandAdapter; prompts: ComposerPrompt[] } {
  const { base, canAuthor, definitionId, title, onApplied } = opts;
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const onWorkflow = !!definitionId;
  const adapter: CollectionCommandAdapter = !canAuthor ? base : {
    ...base, does: 'commands' as const,
    examples: [...base.examples, ...(onWorkflow ? EDIT_WORKFLOW_EXAMPLES : NEW_WORKFLOW_EXAMPLES)],
    placeholder: onWorkflow ? 'Rename it, add or remove a step, withdraw it…' : 'New workflow <name>: <step>; <step>… or search',
    scopeNote: onWorkflow
      ? 'On this workflow, rename it, add a step, remove a step, withdraw it or restore it. Each is proposed first and changes nothing until you apply it.'
      : `${base.scopeNote} To write a workflow, say “New workflow <name>: <step>; <step>”; it is proposed first and written only when you apply it.`,
    async execute(text: string) {
      if (!looksLikeWorkflowInstruction(text, onWorkflow)) return base.execute(text);
      const out = await sendJson<{ operations: Array<{ action: string; args: Record<string, unknown>; line: string }>; note?: string }>(
        '/api/pipelines/workflows/proposal', 'POST', { instruction: text, ...(definitionId ? { definitionId } : {}) });
      const op = out.operations[0];
      if (!op) throw new Error(out.note ?? 'Nothing to propose. Nothing was changed.');
      setProposal({ definitionId, title: definitionId ? title : String(op.args['title'] ?? 'New workflow'), operation: { action: op.action, args: op.args }, line: op.line });
      return { message: `Proposed: ${op.line}. Apply it in the card, or keep things as they are.` };
    },
  };
  const prompts = useMemo<ComposerPrompt[]>(() => {
    if (!proposal || proposal.definitionId !== definitionId) return [];
    const isNew = proposal.operation.action === 'workflow.create';
    return [{
      id: `workflow-action:${proposal.definitionId ?? 'new'}:${proposal.operation.action}:${JSON.stringify(proposal.operation.args)}`,
      scope: 'pipelines-workflows', kind: 'confirm', eyebrow: isNew ? 'New workflow' : 'Workflow', title: proposal.title,
      question: `${proposal.line}?`,
      options: [
        { id: 'apply', label: isNew ? 'Write it' : 'Apply', emphasis: proposal.operation.action === 'workflow.withdraw' ? 'danger' : 'primary' },
        { id: 'keep', label: 'Keep it as it is' },
      ],
      onAnswer: async (answer) => {
        if (answer.kind !== 'confirm' || !answer.confirmed) { setProposal(null); return { receipt: 'Kept. Nothing was changed.' }; }
        try {
          const done = await sendJson<{ applied: string; definitionId: string }>('/api/pipelines/workflows/apply', 'POST', {
            operations: [proposal.operation], ...(proposal.definitionId ? { definitionId: proposal.definitionId } : {}),
          });
          setProposal(null);
          onApplied(done.definitionId);
          return { receipt: `Done: ${done.applied}.` };
        } catch (err) { return { error: err instanceof Error ? err.message : 'The change was refused.' }; }
      },
    }];
  }, [proposal, definitionId, onApplied]);
  return { adapter, prompts };
}
