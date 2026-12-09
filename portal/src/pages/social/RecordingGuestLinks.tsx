// Guest links on the recording page (ledger S-12, audit AU-12): beside an open recording, someone who may manage
// recordings makes a link for a person outside, sees the links that still work, and revokes any of them.
//
// The link opens one page (/shared/recording#<token>, pages/SharedRecordingPage.tsx) with this recording and its
// transcript and nothing else; it needs no account. Its token is shown once, right after it is made, because the
// server keeps only a hash. Everything sits in the page: the length choice, the fresh link and the table, no dialog.
//
// A direct call's recording (ledger B-13): the sharer says who the link is for, the other person is told in the direct
// message itself, and either person on the call sees the links and may revoke them, moderator or not.

import { useState } from 'react';
import {
  Button, Card, CardHeader, ConfirmButton, DataTable, EmptyState, Inline, InlineAlert, Input, LoadingState, MetaLine, SegmentedControl, Stack, T,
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

export default function RecordingGuestLinks({ api, recordingId, direct = false, otherName }: { api: string; recordingId: string; direct?: boolean; otherName?: string }) {
  const base = `${api}/recordings/${encodeURIComponent(recordingId)}/shares`;
  const { data, error, isLoading, refresh } = useFetch<{ shares: GuestLink[]; canCreate?: boolean }>(base);
  const canCreate = data?.canCreate ?? false;
  const [days, setDays] = useState('7');
  const [sharedWith, setSharedWith] = useState('');
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const links = data?.shares ?? [];

  async function create() {
    if (direct && !sharedWith.trim()) { setProblem(`Say who the link is for first: ${otherName ?? 'the other person on the call'} is told in your conversation.`); return; }
    setBusy(true); setProblem(null);
    const res = await writeJson<{ link: string }>(base, 'POST', { days: Number(days), ...(sharedWith.trim() ? { sharedWith: sharedWith.trim() } : {}) });
    setBusy(false);
    if (!res.ok || !res.data) { setProblem(res.error ?? 'The link could not be made.'); return; }
    setFresh(`${window.location.origin}${res.data.link}`);
    setSharedWith('');
    if (direct) toastSuccess(null, 'Link made', `${otherName ?? 'The other person on the call'} was told in your conversation.`);
    refresh();
  }

  async function revoke(link: GuestLink) {
    setProblem(null);
    const res = await writeJson(`${base}/${encodeURIComponent(link.id)}`, 'DELETE');
    if (!res.ok) { setProblem(res.error ?? 'The link could not be revoked.'); return; }
    toastSuccess(null, 'Link revoked', 'Whoever has it can no longer open this recording.');
    refresh();
  }

  async function copy(link: string) {
    try { await navigator.clipboard.writeText(link); toastSuccess(null, 'Copied', 'The link is on your clipboard.'); }
    catch { setProblem('The link could not be copied. Select it and copy it yourself.'); }
  }

  const subtitle = direct
    ? `A link opens this recording and its transcript for someone without an account, and nothing else. ${otherName ?? 'The other person on the call'} is told when one is made, and either of you can revoke it.`
    : 'A link opens this recording and its transcript for someone without an account, and nothing else.';

  return (
    <Card padding="none" data-testid="social-recording-guest-links">
      <CardHeader as="h3" title="Guest links" inset
        subtitle={subtitle}
        action={canCreate ? (
          <Inline gap="sm">
            {direct && <Input size="sm" value={sharedWith} onChange={(e) => setSharedWith(e.target.value)} maxLength={80} placeholder="Who is it for?" aria-label="Who the link is for" data-testid="social-recording-share-with" />}
            <SegmentedControl aria-label="How long the link works" options={LENGTHS} value={days} onChange={setDays} />
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => void create()} data-testid="social-recording-share-create">Create link</Button>
          </Inline>
        ) : undefined} />
      <Stack gap="sm" className="p-3">
        {problem && <InlineAlert tone="error" onDismiss={() => setProblem(null)}>{problem}</InlineAlert>}
        {fresh && (
          <Stack gap="xs" data-testid="social-recording-share-fresh">
            <T size="sm" weight="semibold">Copy the link now</T>
            <MetaLine size="xs" items={['It is shown only this once: the server keeps a hash, not the link. Make a new one if you lose it.']} />
            <Inline gap="sm">
              <Input readOnly mono size="sm" className="flex-1" value={fresh} onFocus={(e) => e.target.select()} aria-label="Guest link" />
              <Button variant="primary" size="sm" onClick={() => void copy(fresh)}>Copy</Button>
              <Button variant="ghost" size="sm" onClick={() => setFresh(null)}>Done</Button>
            </Inline>
          </Stack>
        )}
        {error && data && <InlineAlert tone="warning">The links could not be read again just now; this list may be out of date.</InlineAlert>}
        {!data && !error && isLoading ? <LoadingState label="Reading the guest links…" /> : error && !data ? <InlineAlert tone="error">The guest links could not be read, so it is not known who outside can open this recording. {error}</InlineAlert> : links.length === 0 ? (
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
            rowActions={(l) => <ConfirmButton label="Revoke" question="Revoke this link?" confirmLabel="Revoke" tone="destructive" actionKind="delete"
              onConfirm={() => revoke(l)} data-testid="social-recording-share-revoke" />}
          />
        )}
      </Stack>
    </Card>
  );
}
