// "Notes so far" in the call's side pane (ledger A-6): while Milo is in the call, the running list it reads off the talk
// (GET /api/calls/:callId/assistant/notes) in three groups, Decisions, Actions (owner and due date) and Open questions. Every
// seat polls the same list, so everyone in the call sees the same notes; an item new since the last read is marked "New" for a
// few seconds. Any line is corrected in place (click the words, the owner or the date; Enter saves through PATCH .../notes/:id)
// and Remove strikes it from the list (the minutes leave it out).
import { useEffect, useMemo, useRef, useState } from 'react';
import { InlineEditableText } from '@connorhoehn/ui-components';
import { Chip, CloseIcon, IconButton, Inline, Stack, T } from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import { ASSISTANT_NAME } from '../../lib/meetingAssistantModel';

interface Note { id: string; kind: 'decision' | 'action' | 'question'; text: string; ownerUserId?: string; ownerName?: string; due?: string; at: number; struck?: boolean }
interface Person { userId: string; displayName: string }

const GROUPS: Array<{ kind: Note['kind']; title: string }> = [
  { kind: 'decision', title: 'Decisions' }, { kind: 'action', title: 'Actions' }, { kind: 'question', title: 'Open questions' },
];
const NEW_MS = 8_000;

export function LiveNotes({ callId, participants }: { callId: string; participants: readonly Person[] }) {
  const url = `/api/calls/${encodeURIComponent(callId)}/assistant/notes`;
  const feed = useFetch<{ notes: Note[] }>(url, 4_000);
  const notes = useMemo(() => (feed.data?.notes ?? []).filter((n) => !n.struck), [feed.data]);
  // The first time this seat sees an item: newer than the first read is marked "New" for a few seconds.
  const seen = useRef<Map<string, number> | null>(null);
  const [now, setNow] = useState(() => Date.now());
  if (feed.data) {
    if (!seen.current) seen.current = new Map(notes.map((n) => [n.id, 0]));
    else for (const n of notes) if (!seen.current.has(n.id)) seen.current.set(n.id, Date.now());
  }
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 2_000); return () => clearInterval(t); }, []);
  const [error, setError] = useState<string | null>(null);

  const patch = async (id: string, change: Record<string, unknown>) => {
    setError(null);
    const res = await fetch(`${url}/${encodeURIComponent(id)}`, { method: 'PATCH', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(change) });
    if (!res.ok) setError('That change was not saved. Try again.');
    feed.refresh();
  };
  const ownerFrom = (name: string): string | null | undefined => {
    const needle = name.trim().toLowerCase();
    if (!needle) return null;
    return participants.find((p) => p.displayName.toLowerCase() === needle || p.displayName.toLowerCase().split(' ')[0] === needle)?.userId;
  };

  return (
    <Stack gap="sm" className="max-h-[45%] min-h-0 shrink-0 overflow-y-auto border-b border-border px-3 py-2" aria-label="Notes so far" data-testid="live-notes">
      <Inline gap="sm" align="center" justify="between">
        <T size="sm" weight="semibold">Notes so far</T>
        <T size="xs" tone="tertiary">{notes.length ? `${notes.length} from ${ASSISTANT_NAME} and the room` : `${ASSISTANT_NAME} is listening`}</T>
      </Inline>
      {error && <T size="xs" tone="danger" role="alert">{error}</T>}
      {GROUPS.map(({ kind, title }) => {
        const rows = notes.filter((n) => n.kind === kind);
        return (
          <Stack key={kind} gap="xs" data-testid={`live-notes-${kind}`}>
            <T size="xs" weight="medium" tone="secondary">{title}</T>
            {!rows.length && <T size="xs" tone="tertiary">None yet</T>}
            {rows.map((n) => {
              const fresh = (seen.current?.get(n.id) ?? 0) > now - NEW_MS;
              return (
                <Inline key={n.id} gap="xs" align="center" wrap={false} className="min-w-0" data-testid="live-note" data-kind={kind} data-new={fresh ? 'true' : 'false'}>
                  {fresh && <Chip size="xs" tone="info">New</Chip>}
                  <Stack gap="none" className="min-w-0 flex-1">
                    <InlineEditableText value={n.text} label={`Edit ${kind}: ${n.text}`} size="sm" required maxLength={300} onCommit={(text) => { if (text !== n.text) void patch(n.id, { text }); }} />
                    {kind === 'action' && (
                      <Inline gap="xs" align="center" wrap={false}>
                        <InlineEditableText value={n.ownerName ?? ''} placeholder="No owner" label={`Owner of: ${n.text}`} size="sm" tone="muted" fitContent
                          onCommit={(name) => { const owner = ownerFrom(name); if (owner !== undefined) void patch(n.id, { ownerUserId: owner }); else setError(`${name} is not in this call.`); }} />
                        <T size="xs" tone="tertiary">·</T>
                        <InlineEditableText value={n.due ?? ''} placeholder="No due date" label={`Due date of: ${n.text}`} size="sm" tone="muted" fitContent maxLength={40}
                          onCommit={(due) => { if (due !== (n.due ?? '')) void patch(n.id, { due: due || null }); }} />
                      </Inline>
                    )}
                  </Stack>
                  <IconButton variant="ghost" size="sm" icon={<CloseIcon size={14} />} aria-label={`Remove: ${n.text}`} title="Remove" onClick={() => void patch(n.id, { struck: true })} />
                </Inline>
              );
            })}
          </Stack>
        );
      })}
    </Stack>
  );
}
