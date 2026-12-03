import { useEffect, useState } from 'react';
import { Button, Inline, InlineAlert, Input, RailSection, Stack } from '@connorhoehn/ui-components/shared';
import { sendJson } from '../../../lib/writeJson';

export interface DraftDestination { sectionKey: string; parentId?: string | null; sourceParentId?: string; parentTitle?: string }
/**
 * A blank rich page; templates and other authoring surfaces are not offered without their backend contract.
 * Opens as a small form at the top of the document rail (ledger S-7, AS-13: never a modal).
 */
export function NewDraftForm({ destination, onClose, onCreated }: {
  destination: DraftDestination | null; onClose: () => void; onCreated: (id: string) => void;
}) {
  const [title, setTitle] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { setTitle(''); setError(null); setPending(false); }, [destination]);
  async function create() {
    if (!destination || !title.trim() || pending) return;
    setPending(true); setError(null);
    try {
      const { parentTitle: _parentTitle, ...target } = destination;
      const result = await sendJson<{ ok: boolean; id: string }>('/api/assessment/knowledge/doc/create', 'POST', { title: title.trim(), ...target });
      if (!result.ok || !result.id) throw new Error('The server did not confirm the new page.');
      onCreated(result.id);
      onClose();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The page could not be created.'); }
    finally { setPending(false); }
  }
  if (!destination) return null;
  return <Stack gap="none" className="px-2.5 pt-2" data-testid="new-draft-section">
    <RailSection title={destination.parentTitle ? `New child draft · ${destination.parentTitle}` : 'New page'} variant="plain">
      <Stack gap="sm">
        <Input aria-label="Page title" placeholder="Page title" value={title} autoFocus onChange={event => setTitle(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter') { event.preventDefault(); void create(); }
            if (event.key === 'Escape' && !pending) { event.preventDefault(); onClose(); }
          }} />
        {destination.sourceParentId && <InlineAlert tone="info">This creates a local workspace draft for that source parent. The remote page is created only when you publish.</InlineAlert>}
        {error && <InlineAlert tone="error">{error}</InlineAlert>}
        <Inline gap="sm" justify="end">
          <Button variant="ghost" size="sm" disabled={pending} onClick={onClose}>Cancel</Button>
          <Button variant="primary" size="sm" disabled={pending || !title.trim()} onClick={() => void create()}>{pending ? 'Creating…' : 'Create draft'}</Button>
        </Inline>
      </Stack>
    </RailSection>
  </Stack>;
}
