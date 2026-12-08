// AT-2 (audit AS-2, AS-3): the team's "Rounds & reports" tab. The round it is
// in (open or signed off and locked), publishing its result with a note
// (confirmed in place, never a dialog), a lead's sign-off, and the
// publication history: every report as published, each opened read-only and
// unchanged by later scoring. Tables first. AT-6 (AS-37): the round's notes,
// where an accepted evidence summary is kept, and each publication keeps them
// as they stood.

import { useState } from 'react';
import {
  Button, DataTable, ErrorState, EyeIcon, EyeOffIcon, FormField, IconButton, Inline, InlineAlert, KeyValue, LoadingState, PageSection, Stack, T, Textarea,
} from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../../hooks/useFetch';
import { useCapabilities } from '../../../lib/capabilities';
import { toastSuccess } from '../../../lib/toastStore';
import { sendJson } from '../../../lib/writeJson';
import type { AssessmentRound, RoundNote, TeamPublication } from '../types';
import { lifecycleDate } from './teamLifecycleModel';
import { PUBLICATION_KIND_LABELS, frozenLevel, isLocked, nextRoundConfirmLine, publishConfirmLine, roundLine } from './roundsModel';

interface RoundsPanelProps {
  teamId: string;
  teamName: string;
  dimensionTitle: (dimensionId: string) => string;
  /** A publish or sign-off changed the team: refetch the scorecard. */
  onChanged: () => void;
  /** AT-2: the publication a bell item linked to (`?publication=`), opened on arrival. */
  linkedPublicationId?: string | null;
}

type Pending = null | 'publish' | 'sign_off' | 'next_round';

export function RoundsPanel({ teamId, teamName, dimensionTitle, onChanged, linkedPublicationId = null }: RoundsPanelProps) {
  const url = `/api/assessment/teams/${encodeURIComponent(teamId)}/publications`;
  const { data, isLoading, error, refresh } = useFetch<{ round: AssessmentRound; publications: TeamPublication[]; notes?: RoundNote[] }>(url);
  const { can, ready } = useCapabilities();
  const mayPublish = ready && can('PublishReport');
  const maySignOff = mayPublish && can('ManageTeamLifecycle');
  const [note, setNote] = useState('');
  const [pending, setPending] = useState<Pending>(null);
  const [busy, setBusy] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(linkedPublicationId);
  const [reason, setReason] = useState('');
  const mayStartRound = ready && can('ManageTeamLifecycle');

  if (isLoading && !data) return <LoadingState label="Loading rounds and reports…" />;
  if (error || !data) return <ErrorState title="Couldn't load this team's reports" description="The assessment API did not answer." actionLabel="Retry" onAction={refresh} />;

  const { round, publications } = data;
  const notes = data.notes ?? [];
  const locked = isLocked(round);
  const opened = publications.find((p) => p.id === openId) ?? null;

  async function publish(signOff: boolean) {
    setBusy(true);
    setRefusal(null);
    try {
      const out = await sendJson<{ publication: TeamPublication }>(url, 'POST', { note: note.trim() || undefined, sign_off: signOff });
      toastSuccess(null, signOff ? `Round ${round.number} signed off` : 'Report published',
        signOff ? `${teamName}'s round ${round.number} is published and locked.` : `${teamName}'s result is kept as published.`);
      setNote('');
      setPending(null);
      setOpenId(out?.publication?.id ?? null);
      refresh();
      onChanged();
    } catch (err) {
      // The server's refusal is the sentence the page shows (a run in flight, a pending N/A request, a locked round).
      setRefusal((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function startNextRound() {
    setBusy(true);
    setRefusal(null);
    try {
      await sendJson(`/api/assessment/teams/${encodeURIComponent(teamId)}/rounds`, 'POST', { reason: reason.trim() });
      toastSuccess(null, `Round ${round.number + 1} started`, `${teamName}'s round ${round.number} result is kept in the history.`);
      setReason('');
      setPending(null);
      refresh();
      onChanged();
    } catch (err) {
      setRefusal((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Stack gap="lg" data-testid="team-rounds">
      <PageSection title={`Round ${round.number}`} description={roundLine(round)} data-testid="team-round">
        <KeyValue layout="row" items={[
          { label: 'State', value: locked ? 'Signed off, locked' : 'Open' },
          { label: 'Opened', value: `${lifecycleDate(round.opened_at)} by ${round.opened_by}` },
          ...(round.signed_off_at ? [{ label: 'Signed off', value: `${lifecycleDate(round.signed_off_at)} by ${round.signed_off_by ?? 'a lead'}` }] : []),
          { label: 'Publications', value: String(publications.length) },
        ]} />
      </PageSection>

      <PageSection title={`Round ${round.number} notes`} description="Accepted evidence summaries and other notes kept on this round. A publication keeps them as they stand." data-testid="team-round-notes">
        <NotesTable notes={notes} dimensionTitle={dimensionTitle} emptyMessage="No notes on this round yet. Save an evidence summary from a dimension's Assistant drafts." />
      </PageSection>

      <PageSection title="Publication history" data-testid="team-publications">
        <DataTable<TeamPublication>
          narrow
          striped
          data-testid="team-publications-table"
          data={publications}
          keyField={(p) => p.id}
          emptyMessage="Nothing published for this team yet."
          columns={[
            { key: 'published_at', header: 'Published', render: (p) => lifecycleDate(p.published_at) },
            { key: 'round_number', header: 'Round', render: (p) => `Round ${p.round_number}` },
            { key: 'kind', header: 'Kind', render: (p) => PUBLICATION_KIND_LABELS[p.kind] },
            { key: 'published_by_name', header: 'By', render: (p) => p.published_by_name },
            { key: 'note', header: 'Note', render: (p) => <T size="sm" tone="secondary" className="truncate">{p.note ?? '—'}</T> },
            { key: 'open', header: '', render: (p) => (
              <IconButton size="sm" variant="ghost" icon={openId === p.id ? <EyeOffIcon size={14} /> : <EyeIcon size={14} />}
                onClick={() => setOpenId(openId === p.id ? null : p.id)} aria-pressed={openId === p.id}
                aria-label={`${openId === p.id ? 'Close' : 'Open'} the publication of ${lifecycleDate(p.published_at)}`}
                title={openId === p.id ? 'Close' : 'Open'} data-testid="team-publication-open" />
            ) },
          ]}
        />
      </PageSection>

      {mayPublish && !locked && (
        <PageSection title="Publish this round's result" data-testid="team-publish">
          <Stack gap="sm">
            <FormField label="Note (optional)" hint="Kept with the publication, for whoever reads it later.">
              {(wiring) => <Textarea {...wiring} value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={2000} data-testid="team-publish-note" />}
            </FormField>
            {refusal && pending !== 'next_round' && <InlineAlert tone="warning" onDismiss={() => setRefusal(null)} data-testid="team-publish-refusal">{refusal}</InlineAlert>}
            {pending ? (
              <Stack gap="sm" data-testid="team-publish-confirm">
                <T size="sm" tone="primary" wrap>{publishConfirmLine(teamName, round, pending === 'sign_off')}</T>
                <Inline gap="sm">
                  <Button variant="primary" size="sm" disabled={busy} onClick={() => void publish(pending === 'sign_off')} data-testid="team-publish-confirm-button">
                    {busy ? 'Publishing…' : pending === 'sign_off' ? 'Publish and sign off' : 'Publish'}
                  </Button>
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => setPending(null)}>Cancel</Button>
                </Inline>
              </Stack>
            ) : (
              <Inline gap="sm">
                <Button variant="secondary" size="sm" onClick={() => setPending('publish')} data-testid="team-publish-button">Publish report</Button>
                {maySignOff && (
                  <Button variant="primary" size="sm" onClick={() => setPending('sign_off')} data-testid="team-sign-off-button">Publish and sign off</Button>
                )}
              </Inline>
            )}
          </Stack>
        </PageSection>
      )}

      {mayStartRound && (
        <PageSection title={`Start round ${round.number + 1}`} data-testid="team-next-round">
          <Stack gap="sm">
            <FormField label="Why a new round" hint="Kept with the round and in each dimension's history.">
              {(wiring) => <Textarea {...wiring} value={reason} onChange={(e) => setReason(e.target.value)} rows={2} maxLength={500} data-testid="team-next-round-reason" />}
            </FormField>
            {refusal && pending === 'next_round' && <InlineAlert tone="warning" onDismiss={() => setRefusal(null)}>{refusal}</InlineAlert>}
            {pending === 'next_round' ? (
              <Stack gap="sm" data-testid="team-next-round-confirm">
                <T size="sm" tone="primary" wrap>{nextRoundConfirmLine(teamName, round)}</T>
                <Inline gap="sm">
                  <Button variant="primary" size="sm" disabled={busy} onClick={() => void startNextRound()} data-testid="team-next-round-confirm-button">
                    {busy ? 'Starting…' : `Start round ${round.number + 1}`}
                  </Button>
                  <Button variant="ghost" size="sm" disabled={busy} onClick={() => setPending(null)}>Cancel</Button>
                </Inline>
              </Stack>
            ) : (
              <Inline gap="sm">
                <Button variant="secondary" size="sm" disabled={!reason.trim()} onClick={() => setPending('next_round')} data-testid="team-next-round-button">
                  Start round {round.number + 1}
                </Button>
              </Inline>
            )}
          </Stack>
        </PageSection>
      )}

      {opened && (
        <PageSection
          title={`${PUBLICATION_KIND_LABELS[opened.kind]}, round ${opened.round_number}, ${lifecycleDate(opened.published_at)}`}
          description={`Published by ${opened.published_by_name} against target Level ${opened.target_level}. This is the result as published; later scoring does not change it.${opened.note ? ` Note: ${opened.note}` : ''}`}
          data-testid="team-publication-detail"
        >
          <Stack gap="md">
            <DataTable<TeamPublication['dimensions'][number]>
              narrow
              striped
              data={opened.dimensions}
              keyField={(d) => d.dimension_id}
              columns={[
                { key: 'dimension_id', header: 'Dimension', render: (d) => dimensionTitle(d.dimension_id) },
                { key: 'level', header: 'Level', render: (d) => frozenLevel(d.level, d.is_na) },
                { key: 'verified_level', header: 'Verified', render: (d) => (d.verified_level === null ? '—' : `Level ${d.verified_level}`) },
                { key: 'claimed_level', header: 'Claimed', render: (d) => (d.claimed_level === null ? '—' : `Level ${d.claimed_level}`) },
                { key: 'evidence_counted', header: 'Evidence counted', render: (d) => String(d.evidence_counted) },
              ]}
            />
            <DataTable<TeamPublication['exceptions'][number]>
              narrow
              striped
              data={opened.exceptions}
              keyField={(e) => e.dimension_id}
              emptyMessage="No open or denied N/A requests when this was published."
              columns={[
                { key: 'dimension_id', header: 'N/A request', render: (e) => dimensionTitle(e.dimension_id) },
                { key: 'status', header: 'State', render: (e) => (e.status === 'requested' ? 'Open' : 'Denied') },
                { key: 'requested_by_name', header: 'Asked by', render: (e) => e.requested_by_name ?? '—' },
                { key: 'reason', header: 'Reason', render: (e) => <T size="sm" tone="secondary" wrap>{e.decision_reason ?? e.reason}</T> },
              ]}
            />
            <NotesTable notes={opened.notes ?? []} dimensionTitle={dimensionTitle} emptyMessage="No round notes when this was published." />
          </Stack>
        </PageSection>
      )}
    </Stack>
  );
}

/** AT-6 (AS-37): a round's notes, each with who saved it and when. */
function NotesTable({ notes, dimensionTitle, emptyMessage }: { notes: RoundNote[]; dimensionTitle: (id: string) => string; emptyMessage: string }) {
  return (
    <DataTable<RoundNote>
      narrow
      striped
      data-testid="round-notes-table"
      data={notes}
      keyField={(n) => n.id}
      emptyMessage={emptyMessage}
      columns={[
        { key: 'saved_at', header: 'Saved', render: (n) => lifecycleDate(n.saved_at) },
        { key: 'dimension_id', header: 'Dimension', render: (n) => (n.dimension_id ? dimensionTitle(n.dimension_id) : '—') },
        { key: 'saved_by_name', header: 'By', render: (n) => n.saved_by_name },
        { key: 'text', header: 'Note', render: (n) => <T size="sm" tone="primary" wrap className="whitespace-pre-line">{n.text}</T> },
      ]}
    />
  );
}
