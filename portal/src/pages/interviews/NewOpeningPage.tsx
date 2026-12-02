// /interviews/openings/new — the recruiter starts an opening (docs/interviews-tenant-plan.md row I1.3): its
// details, then its kit on the opening's editor. Creating is asked in the composer's prompt deck, never a
// dialog; the server checks the details and answers each problem on its field.

import { Button, FormField, Inline, PageFrame, Select, Stack } from '@connorhoehn/ui-components/shared';
import type { ComposerPrompt } from '@connorhoehn/ui-components/social/rich-composer';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { CollectionCommandHost } from '../../components/collections/CollectionCommandHost';
import { collectionCommandAdapter } from '../../components/collections/collectionCommands';
import { useFlushTrailItems } from '../../components/shell/FlushPage';
import { useFetch } from '../../hooks/useFetch';
import { INTERVIEWS_API, type ItemsResponse } from '../../lib/interviews';
import {
  BLANK_DETAILS, START_EMPTY, createOpening, detailsChanged, kitSourceHint, kitSourceOptions, problemsByPath, type OpeningDetails, type OpeningListRow,
} from '../../lib/interviewsKit';
import { OpeningDetailsForm } from './OpeningDetailsForm';

export default function NewOpeningPage() {
  const navigate = useNavigate();
  const base = useFlushTrailItems();
  const trail = base ? [...base.slice(0, -1), { label: base[base.length - 1]?.label ?? 'Openings', href: '/interviews/openings' }, { label: 'New opening' }] : undefined;
  const [details, setDetails] = useState<OpeningDetails>(BLANK_DETAILS);
  const [problems, setProblems] = useState<Map<string, string>>(new Map());
  // Ledger C-18: the kit can start as a copy of another opening's; the choices are the openings this person may read.
  const [kitFrom, setKitFrom] = useState<string>(START_EMPTY);
  const openings = useFetch<ItemsResponse<OpeningListRow>>(`${INTERVIEWS_API}/openings`);
  const sources = openings.data?.items ?? [];
  const fromTitle = kitFrom ? sources.find((o) => o.id === kitFrom)?.title : undefined;
  const [asked, setAsked] = useState(0);
  const [asking, setAsking] = useState<'create' | 'cancel' | null>(null);
  const dirty = detailsChanged(BLANK_DETAILS, details);

  const prompts = useMemo<ComposerPrompt[]>(() => (asking === 'cancel' ? [{
    id: `interviews-new-opening:cancel-${asked}`, scope: 'interviews-new-opening', kind: 'choice', eyebrow: 'Leave without creating',
    title: details.title.trim() || 'New opening',
    question: 'Leave without creating the opening? What you typed here will be lost.',
    options: [{ id: 'leave', label: 'Leave and discard', emphasis: 'danger' }, { id: 'keep', label: 'Keep editing', emphasis: 'primary' }],
    onAnswer: async (a) => {
      setAsking(null);
      if (!('optionId' in a) || a.optionId !== 'leave') return { receipt: 'Still editing.' };
      void navigate('/interviews/openings');
      return { receipt: 'Discarded.' };
    },
  }] : asking === 'create' ? [{
    id: `interviews-new-opening:create-${asked}`, scope: 'interviews-new-opening', kind: 'choice', eyebrow: 'Create the opening',
    title: details.title.trim() || 'New opening',
    question: fromTitle ? `Create this opening? Its kit starts as a copy of ${fromTitle}'s, which you can change next.` : 'Create this opening? It starts with an empty kit, which you fill next.',
    options: [{ id: 'create', label: 'Create opening', emphasis: 'primary' }, { id: 'keep', label: 'Keep editing' }],
    onAnswer: async (a) => {
      if (!('optionId' in a) || a.optionId !== 'create') { setAsking(null); return { receipt: 'Still editing. Nothing was created.' }; }
      const r = await createOpening(details, kitFrom);
      if (!r.ok) { setProblems(problemsByPath(r.fields)); return { error: r.error }; }
      setAsking(null);
      void navigate(`/interviews/openings/${encodeURIComponent(r.opening.id)}/edit`);
      return { receipt: fromTitle ? `Opening created with ${fromTitle}'s kit.` : 'Opening created. Add its kit next.' };
    },
  }] : []), [asking, asked, details, kitFrom, fromTitle, navigate]);

  const adapter = useMemo(() => collectionCommandAdapter({ noun: 'opening' }, {
    id: 'interviews-new-opening-commands', label: 'New opening', placeholder: 'Fill in the details above…',
    setQuery: () => { throw new Error('This page has nothing to search. No changes were made.'); },
    refresh: () => undefined,
    scopeNote: 'Creating the opening is asked here and never done by a typed command.',
  }), []);

  return (
    <Stack gap="none" className="h-full min-h-0 min-w-0" data-shell-flush>
      <PageFrame title="New opening" description="Name the opening and who decides it. Start its kit empty or from another opening's, then change it next."
        breadcrumbs={trail} data-testid="interviews-new-opening-page"
        actions={(
          <Inline gap="xs" wrap={false}>
            <Button size="sm" variant="ghost" data-testid="interviews-new-opening-cancel"
              onClick={() => { if (!dirty) { void navigate('/interviews/openings'); return; } setAsked(asked + 1); setAsking('cancel'); }}>Cancel</Button>
            <Button size="sm" variant="primary" disabled={!dirty} data-testid="interviews-new-opening-create"
              onClick={() => { setAsked(asked + 1); setAsking('create'); }}>Create…</Button>
          </Inline>
        )}>
        <Stack gap="md" className="min-w-0">
          <OpeningDetailsForm details={details} onChange={setDetails} problems={problems} />
          <FormField label="Start from another opening's kit" hint={kitSourceHint(sources, kitFrom)} error={openings.error ? 'The openings could not be loaded, so the kit starts empty.' : undefined}
            className="max-w-[56rem] pb-6" data-testid="interviews-new-opening-kit-from-field">
            {(w) => <Select {...w} size="sm" value={kitFrom} options={kitSourceOptions(sources)} data-testid="interviews-new-opening-kit-from"
              onChange={(e) => setKitFrom(e.target.value)} />}
          </FormField>
        </Stack>
      </PageFrame>
      <CollectionCommandHost adapter={adapter} prompts={prompts} />
    </Stack>
  );
}
