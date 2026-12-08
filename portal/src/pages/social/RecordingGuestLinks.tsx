// Guest links on the recording page (ledger S-12, audit AU-12): beside an open recording, someone who may manage
// recordings makes a link for a person outside, sees the links that still work, and revokes any of them.
//
// The link opens one page (/shared/recording#<token>, pages/SharedRecordingPage.tsx) with this recording and its
// transcript and nothing else; it needs no account. Its token is shown once, right after it is made, because the
// server keeps only a hash. Everything sits in the page: the length choice, the fresh link and the table, no dialog.

import { useState } from 'react';
import {
  Button, Card, CardHeader, DataTable, EmptyState, IconButton, Inline, InlineAlert, Input, MetaLine, SegmentedControl, Stack, T, TrashIcon,
} from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import { writeJson } from '../../lib/writeJson';
import { toastSuccess } from '../../lib/toastStore';

export interface GuestLink { id: string; createdAt: string; createdByName: string; expiresAt: string; openCount: number; lastOpenedAt: string | null }

const LENGTHS = [
  { value: '1', label: '1 day' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
];

const dayLabel = (iso: string) => new Date(iso).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

/** "Not opened yet", "Opened once", "Opened 3 times". */
export const openedLabel = (n: number): string => (n === 0 ? 'Not opened yet' : n === 1 ? 'Opened once' : `Opened ${n} times`);

export default function RecordingGuestLinks({ api, recordingId }: { api: string; recordingId: string }) {
  const base = `${api}/recordings/${encodeURIComponent(recordingId)}/shares`;
  const { data, error, refresh } = useFetch<{ shares: GuestLink[] }>(base);
  const [days, setDays] = useState('7');
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const links = data?.shares ?? [];

  async function create() {
    setBusy(true); setProblem(null);
    const res = await writeJson<{ link: string }>(base, 'POST', { days: Number(days) });
    setBusy(false);
    if (!res.ok || !res.data) { setProblem(res.error ?? 'The link could not be made.'); return; }
    setFresh(`${window.location.origin}${res.data.link}`);
    refresh();
  }

  async function revoke(link: GuestLink) {
    setProblem(null);
    const res = await writeJson(`${base}/${encodeURIComponent(link.id)}`, 'DELETE');
    if (!res.ok) { setProblem(res.error ?? 'The link could not be revoked.'); return; }
    toastSuccess(null, 'Link revoked', 'Whoever has it can no longer open this recording.');
    refresh();
  }

  return (
    <Card padding="none" data-testid="social-recording-guest-links">
      <CardHeader as="h3" title="Guest links" inset
        subtitle="A link opens this recording and its transcript for someone without an account, and nothing else."
        action={(
          <Inline gap="sm">
            <SegmentedControl aria-label="How long the link works" options={LENGTHS} value={days} onChange={setDays} />
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => void create()} data-testid="social-recording-share-create">Create link</Button>
          </Inline>
        )} />
      <Stack gap="sm" className="p-3">
        {problem && <InlineAlert tone="error" onDismiss={() => setProblem(null)}>{problem}</InlineAlert>}
        {fresh && (
          <Stack gap="xs" data-testid="social-recording-share-fresh">
            <T size="sm" weight="semibold">Copy the link now</T>
            <MetaLine size="xs" items={['It is shown only this once: the server keeps a hash, not the link. Make a new one if you lose it.']} />
            <Inline gap="sm">
              <Input readOnly mono size="sm" className="flex-1" value={fresh} onFocus={(e) => e.target.select()} aria-label="Guest link" />
              <Button variant="primary" size="sm" onClick={() => { void navigator.clipboard.writeText(fresh); toastSuccess(null, 'Copied', 'The link is on your clipboard.'); }}>Copy</Button>
              <Button variant="ghost" size="sm" onClick={() => setFresh(null)}>Done</Button>
            </Inline>
          </Stack>
        )}
        {error && !data ? <InlineAlert tone="error">{error}</InlineAlert> : links.length === 0 ? (
          <EmptyState align="start" testId="social-recording-guest-links-empty" title="No live links"
            description="Nobody outside can open this recording." />
        ) : (
          <DataTable
            data={links}
            keyField={(l) => l.id}
            rowTestId={(l) => `social-recording-guest-link-${l.id}`}
            columns={[
              { key: 'by', header: 'Shared by', render: (l) => <Inline gap="xs" align="baseline" wrap={false}><T size="sm">{l.createdByName}</T><T size="xs" tone="secondary">{dayLabel(l.createdAt)}</T></Inline> },
              { key: 'expires', header: 'Works until', render: (l) => <T size="sm" tone="secondary">{dayLabel(l.expiresAt)}</T> },
              { key: 'opened', header: 'Opened', render: (l) => <T size="sm" tone="secondary">{openedLabel(l.openCount)}</T> },
            ]}
            rowActions={(l) => <IconButton variant="ghost" size="sm" icon={<TrashIcon size={14} />} title="Revoke"
              aria-label={`Revoke the link ${l.createdByName} shared ${dayLabel(l.createdAt)}`} onClick={() => void revoke(l)} data-testid="social-recording-share-revoke" />}
          />
        )}
      </Stack>
    </Card>
  );
}
