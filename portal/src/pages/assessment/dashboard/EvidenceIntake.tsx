// Team → Evidence & Intake tab: a text/link intake form plus the read-only
// lineage ledger for a team. Reproduces the working slice of the source's
// EvidenceIntake.tsx (touchpoint / text intake) — the transcript & document
// drop paths stay file-path callouts, exactly as upstream, since neither app
// has a real upload pipeline behind them yet.

import { useState } from 'react';
import {
  Button,
  Card,
  CardHeader,
  Chip,
  DataTable,
  FileUploadDrop,
  FormField,
  IconButton,
  CheckIcon,
  Inline,
  Input,
  MetaLine,
  Stack,
  T,
  Textarea,
  type DataTableColumn,
} from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../../hooks/useFetch';
import { UnavailableNotice } from '../../../components/UnavailableNotice';
import { toastError, toastSuccess } from '../../../lib/toastStore';
import { sendJson } from '../../../lib/writeJson';
import { useCapabilities } from '../../../lib/capabilities';
import { useOptionalSession } from '../../../lib/auth';
import { fmtDate, type AssessmentRound, type ProvenanceLedgerResponse, type SourceType } from '../types';
import { evidenceRound, mayConfirmForRound } from './roundsModel';
import { useTeamDetail } from './useTeamDetail';

interface EvidenceIntakeProps {
  teamId: string;
  /** AT-2: the team's current round, to say which round each entry is from. */
  round?: AssessmentRound;
  /** AT-8: a confirmation changed the round (it lives on the team): refetch the team. */
  onRoundChanged?: () => void;
}

type LedgerItem = ProvenanceLedgerResponse['items'][number];

const SOURCE_LABEL: Record<SourceType, string> = {
  transcript: 'Transcript',
  codebase: 'Repo URL',
  document: 'Document',
  screenshot: 'Screenshot',
  teams_chat: 'Teams chat',
  web: 'Web link',
  survey: 'Survey',
  touchpoint: 'Touchpoint',
};

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Log a 1:1 / discussion note — the one intake path the source app fully
 *  wires up. POSTs to `/api/assessment/teams/:id/intake/text`. */
function TouchpointForm({ teamId, onSaved }: { teamId: string; onSaved: () => void }) {
  const { can } = useCapabilities();
  // The note is recorded under the signed-in person; the server takes the
  // name from the session and ignores any other (AT-4, audit AS-40).
  const recorder = useOptionalSession()?.name ?? 'you';
  const [meetingDate, setMeetingDate] = useState(todayIso());
  const [title, setTitle] = useState('');
  const [attendees, setAttendees] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);

  if (!can('ScoreAssessment')) return null;

  const canSubmit = text.trim() !== '' && !busy;

  const submit = async () => {
    setBusy(true);
    try {
      await sendJson(`/api/assessment/teams/${encodeURIComponent(teamId)}/intake/text`, 'POST', {
        source_type: 'touchpoint',
        text,
        title: title || undefined,
        captured_at: meetingDate || undefined,
        // AT-9: who else was there; the server splits the line on commas.
        attendees: attendees.trim() || undefined,
      });
      toastSuccess(null, 'Touchpoint note saved.');
      setTitle('');
      setAttendees('');
      setText('');
      setMeetingDate(todayIso());
      onSaved();
    } catch (err) {
      toastError(null, 'Failed to save touchpoint note', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card padding="md">
      <CardHeader
        title="Log a 1:1 / discussion note"
        subtitle="Capture a quick note from a 1:1 assessment review or team discussion — paste a transcript or write a summary."
      />
      <Stack gap="sm" className="mt-3">
        <MetaLine items={[`Recorded by ${recorder}`]} data-testid="touchpoint-recorder" />
        <FormField label="Meeting date">
          {(wiring) => (
            <Input {...wiring} type="date" value={meetingDate} onChange={(e) => setMeetingDate(e.target.value)} />
          )}
        </FormField>
        <FormField label="Title" hint="Optional">
          {(wiring) => (
            <Input {...wiring} type="text" value={title} onChange={(e) => setTitle(e.target.value)} />
          )}
        </FormField>
        <FormField label="Attendees" hint="Optional. Who else was there, separated by commas">
          {(wiring) => (
            <Input {...wiring} type="text" value={attendees} onChange={(e) => setAttendees(e.target.value)}
              data-testid="touchpoint-attendees" />
          )}
        </FormField>
        <FormField label="Note">
          {(wiring) => (
            <Textarea {...wiring} minRows={5} autoResize placeholder="Paste transcript or write a discussion summary…"
              value={text} onChange={(e) => setText(e.target.value)} />
          )}
        </FormField>
        <Stack gap="none" className="text-xs text-text-tertiary">
          Personal conversation — participant names will be scrubbed to role labels during processing; your name is
          kept as the recorder. Saved to the team's project folder (repo) with provenance.
        </Stack>
        <Inline>
          <Button variant="primary" size="sm" disabled={!canSubmit} onClick={submit}>
            {busy ? 'Saving…' : 'Save note'}
          </Button>
        </Inline>
      </Stack>
    </Card>
  );
}

/** File / document drop — real intake through the shared FileUploadDrop
 *  primitive, POSTing to the same text-intake route (base64-free, so a
 *  reasonably small document rides as text) rather than the workspace
 *  filesystem paths the source app callouts out to. */
function DocumentDropForm({ teamId, onSaved }: { teamId: string; onSaved: () => void }) {
  const { can } = useCapabilities();
  const [busy, setBusy] = useState(false);

  if (!can('ScoreAssessment')) return null;

  const onFiles = async (files: File[]) => {
    const file = files[0];
    if (!file) return;
    setBusy(true);
    try {
      const text = await file.text();
      await sendJson(`/api/assessment/teams/${encodeURIComponent(teamId)}/intake/text`, 'POST', {
        source_type: 'document', text, title: file.name, captured_by: 'upload',
      });
      toastSuccess(null, `${file.name} ingested.`);
      onSaved();
    } catch (err) {
      toastError(null, 'Failed to ingest document', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card padding="md">
      <CardHeader
        title="Document drop"
        subtitle="Drop a plain-text or markdown artifact (design doc, runbook, postmortem) to link as evidence."
        className="mb-3"
      />
      <FileUploadDrop
        accept=".md,.txt,.json"
        multiple={false}
        disabled={busy}
        onFiles={onFiles}
        onError={(msg) => toastError(null, 'Upload failed', msg)}
        label={busy ? 'Ingesting…' : 'Drop a document, or click to choose one'}
      />
    </Card>
  );
}

/** Point at one of the team's own repos as evidence — the SDLC surface every
 *  dimension is assessed against.
 *  Reuses the same text-intake route as the other two forms; a repo Chip's
 *  "Use" button just fills the URL field, it never submits by itself. */
function CodebaseIntakeForm({ teamId, onSaved }: { teamId: string; onSaved: () => void }) {
  const { can } = useCapabilities();
  const { data } = useTeamDetail(teamId);
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);

  if (!can('ScoreAssessment')) return null;

  const repos = data?.team.repos ?? [];
  const canSubmit = url.trim() !== '' && !busy;

  const submit = async () => {
    const ref = url.trim();
    const matched = repos.find((r) => r.gitlab_url === ref);
    setBusy(true);
    try {
      await sendJson(`/api/assessment/teams/${encodeURIComponent(teamId)}/intake/text`, 'POST', {
        source_type: 'codebase',
        text: ref,
        title: matched?.name ?? ref,
        captured_by: 'repo',
      });
      toastSuccess(null, 'Repository linked as evidence.');
      setUrl('');
      onSaved();
    } catch (err) {
      toastError(null, 'Failed to link repository', err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card padding="md">
      <CardHeader title="Point at a repo" subtitle="Link one of the team's own repositories as evidence." className="mb-3" />
      {repos.length === 0 ? (
        <MetaLine size="xs" items={['No repositories on file']} />
      ) : (
        <Inline gap="sm" wrap className="mb-3">
          {repos.map((r) => (
            <Inline key={r.gitlab_url || r.name} gap="xs" align="center">
              <Chip size="xs" mono>{r.name}</Chip>
              <Button variant="ghost" size="sm" onClick={() => setUrl(r.gitlab_url)}>Use</Button>
            </Inline>
          ))}
        </Inline>
      )}
      <Stack gap="sm">
        <FormField label="Repo URL">
          {(wiring) => (
            <Input
              {...wiring}
              type="text"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://gitlab.example.com/team/repo"
            />
          )}
        </FormField>
        <Inline>
          <Button variant="primary" size="sm" disabled={!canSubmit} onClick={submit}>
            {busy ? 'Linking…' : 'Link repository'}
          </Button>
        </Inline>
      </Stack>
    </Card>
  );
}

/** AT-2: the round each entry is from; evidence from an earlier round says it does not count in this one. */
const roundColumn = (round: AssessmentRound | undefined): DataTableColumn<LedgerItem> => ({
  key: 'round',
  header: 'Round',
  render: (item) => {
    const r = evidenceRound(item.captured_at, round, item.provenance_id);
    return (
      <Inline gap="xs" align="center" wrap={false} className="min-w-0" data-testid="evidence-round" data-counts={r.counts ? 'yes' : 'no'}>
        <Chip size="xs" tone={r.counts ? 'neutral' : 'warning'}>{r.label}</Chip>
        {r.note && <T size="xs" tone="tertiary" truncate title={r.note}>{r.note}</T>}
      </Inline>
    );
  },
});

/** Where a web source lives, for its second line; null for an upload, a
 * transcript or a note, whose URI is an internal capture path (team and
 * evidence ids) and whose name already says what it is. */
function sourcePlace(uri: string): string | null {
  if (/^https?:\/\//.test(uri)) return uri;
  if (uri.startsWith('confluence://')) return `Confluence · ${uri.slice('confluence://'.length)}`;
  return null;
}

const LEDGER_COLUMNS: DataTableColumn<LedgerItem>[] = [
  {
    key: 'source_type',
    header: 'Source',
    render: (item) => <Chip size="xs" uppercase>{SOURCE_LABEL[item.source_type] ?? item.source_type}</Chip>,
  },
  {
    key: 'name',
    header: 'Item',
    // AT-8: the source is the item's second line, and only when it is a place
    // a person can recognise (a web page). A note's `touchpoint://TEAM-…/EV-…`
    // is an internal id, so it is not shown; the separate Path column of raw
    // URIs made the ledger scroll sideways.
    render: (item) => {
      const path = sourcePlace(item.source_uri);
      return (
        <Inline gap="xs" align="baseline" wrap={false} className="min-w-0">
          <T size="sm" weight="medium" className="shrink-0">{item.name}</T>
          {path && <T size="xs" tone="tertiary" truncate className="max-w-[24rem]" title={path}>{path}</T>}
        </Inline>
      );
    },
  },
  {
    key: 'captured_at',
    header: 'When',
    numeric: true,
    render: (item) => fmtDate(item.captured_at),
  },
  {
    key: 'captured_by',
    header: 'Via',
    render: (item) => item.attendees?.length
      ? `${item.captured_by || '—'}, with ${item.attendees.join(', ')}`
      : item.captured_by || '—',
  },
  {
    key: 'coverage',
    header: 'Coverage',
    render: (item) => (
      <>
        {item.evidence_count} evidence item{item.evidence_count === 1 ? '' : 's'}
        {item.dimensions_touched.length > 0 ? ` · ${item.dimensions_touched.length} dimension${item.dimensions_touched.length === 1 ? '' : 's'}` : ''}
      </>
    ),
  },
];

export function EvidenceIntake({ teamId, round, onRoundChanged }: EvidenceIntakeProps) {
  const { can } = useCapabilities();
  const mayScore = can('ScoreAssessment');
  const [confirming, setConfirming] = useState<string | null>(null);
  // AT-8: an earlier round's entry is carried into this round by the person
  // confirming it still holds, not by recording it again.
  async function confirmForRound(item: LedgerItem) {
    setConfirming(item.provenance_id);
    try {
      await sendJson(`/api/assessment/teams/${encodeURIComponent(teamId)}/rounds/current/confirmations`, 'POST', { provenance_id: item.provenance_id });
      toastSuccess(null, `Confirmed for round ${round?.number ?? ''}`.trim(), `${item.name} counts in this round.`);
      onRoundChanged?.();
    } catch (err) {
      toastError(null, 'Could not confirm', (err as Error).message);
    } finally {
      setConfirming(null);
    }
  }
  const { data, isLoading, error, refresh } = useFetch<ProvenanceLedgerResponse>(
    `/api/assessment/teams/${encodeURIComponent(teamId)}/provenance`,
  );
  const items = data?.items ?? [];

  return (
    <Stack gap="lg">
      <Card padding="md">
        <CardHeader as="h2" title="Add evidence" subtitle="Where new evidence for this team comes from." className="mb-4" />
        <Inline gap="md" wrap align="start">
          <Stack gap="none" className="min-w-[280px] flex-1">
            <TouchpointForm teamId={teamId} onSaved={refresh} />
          </Stack>
          <Stack gap="none" className="min-w-[280px] flex-1">
            <DocumentDropForm teamId={teamId} onSaved={refresh} />
          </Stack>
          <Stack gap="none" className="min-w-[280px] flex-1">
            <CodebaseIntakeForm teamId={teamId} onSaved={refresh} />
          </Stack>
        </Inline>
      </Card>

      <Card padding="md">
        <CardHeader as="h2"
          title="Lineage ledger"
          subtitle="Every input ingested for this team, with provenance back to its source."
          className="mb-4"
        />
        {error ? (
          // A failed read used to fall through to DataTable's own
          // emptyMessage prop as a one-line swap ("Could not load the
          // ledger.") — the same row shape, same tone, as the honest "no
          // evidence yet" message, with no way to tell them apart and no
          // retry action. Swapping the whole ledger region for
          // UnavailableNotice on error is the same treatment every other
          // scorecard tab already uses.
          <UnavailableNotice
            error={error}
            what="the lineage ledger"
            source="Evidence provenance is read from the assessment database"
            onRetry={refresh}
          />
        ) : (
          <DataTable<LedgerItem>
            data={items}
            staticRows="Provenance entries summarize captured evidence; they have no separate record page."
            columns={[...LEDGER_COLUMNS.slice(0, 3), roundColumn(round), ...LEDGER_COLUMNS.slice(3)]}
            keyField={(item) => item.provenance_id}
            loading={isLoading}
            emptyMessage="No evidence ingested yet. Add evidence above to start this team’s lineage ledger."
            frameless
            // A ledger accumulates for as long as the team is assessed — 25
            // keeps a long history navigable instead of growing the page
            // without bound.
            pageSize={25}
            rowActions={mayScore ? (item) => (mayConfirmForRound(item.captured_at, round, item.provenance_id) ? (
              <IconButton
                size="sm"
                icon={<CheckIcon />}
                aria-label={`Confirm ${item.name} still holds for round ${round?.number}`}
                title={`Still holds: count it in round ${round?.number}`}
                disabled={confirming !== null}
                onClick={() => void confirmForRound(item)}
                data-testid="evidence-confirm-round"
              />
            ) : null) : undefined}
          />
        )}
      </Card>
    </Stack>
  );
}
