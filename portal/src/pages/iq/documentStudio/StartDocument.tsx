// "Start a document" in an initiative's Files: an instruction to the agent, or a
// template from the gallery, drawn in the page above the file list (no dialog).
// The agent drafts it from the initiative's records and it opens ready to edit.
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Button, CardHeader, Inline, InlineAlert, Input, Stack, T, ThumbnailCard } from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../../hooks/useFetch';
import { toastSuccess } from '../../../lib/toastStore';
import { draftDocument, templatesUrl, type DocumentTemplate } from './studioApi';

export function StartDocument({ projectId, projectName, onClose }: { projectId: string; projectName: string; onClose(): void }) {
  const navigate = useNavigate();
  const templates = useFetch<{ templates: DocumentTemplate[] }>(templatesUrl, 0, { share: true });
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState<string | null>(null), [problem, setProblem] = useState<string | null>(null);
  async function start(body: { instruction?: string; template?: string }, label: string) {
    setBusy(label); setProblem(null);
    try {
      const out = await draftDocument(projectId, body);
      toastSuccess(null, 'Drafted', out.note);
      navigate(out.document.href);
    } catch (cause) { setProblem(cause instanceof Error ? cause.message : 'The draft could not be written. Try again.'); setBusy(null); }
  }
  const send = () => { const text = instruction.trim(); if (text) void start({ instruction: text }, 'instruction'); };
  return <Stack gap="md" className="rounded-lg border border-border p-4" data-testid="start-document">
    <CardHeader title="Start a document" subtitle={`The agent drafts it from ${projectName}'s decisions, open work, sprints and numbers, and lists its sources.`}
      action={<Button size="sm" variant="ghost" onClick={onClose}>Close</Button>} />
    <Inline gap="sm" wrap={false}>
      <Input className="min-w-0 flex-1" value={instruction} onChange={event => setInstruction(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') send(); }}
        placeholder="Draft a one-page proposal for the cutover order from this initiative's decisions and open items" aria-label="What should the agent write?" disabled={!!busy} autoFocus data-testid="start-document-instruction" />
      <Button variant="primary" onClick={send} disabled={!instruction.trim() || !!busy} data-testid="start-document-send">{busy === 'instruction' ? 'Drafting…' : 'Draft it'}</Button>
    </Inline>
    {problem && <InlineAlert tone="error">{problem}</InlineAlert>}
    <T size="xs" tone="secondary">Or start from a template</T>
    <Inline gap="sm" align="stretch" data-testid="start-document-templates">
      {(templates.data?.templates ?? []).map(t => <ThumbnailCard key={t.id} className="w-56" title={t.name} description={t.description}
        category={t.sections.length ? `${t.sections.length} sections` : 'Empty'} meta={busy === t.id ? 'Drafting…' : t.example ? `“${t.example}”` : undefined}
        onClick={() => { if (!busy) void start(t.id === 'blank' ? { template: 'blank' } : { template: t.id, instruction: '' }, t.id); }} data-testid={`start-document-template-${t.id}`} />)}
    </Inline>
  </Stack>;
}
