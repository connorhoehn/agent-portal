// /interviews/candidates/:id — one candidate (docs/interviews-tenant-plan.md
// "Pages", row I1.2): the header (who, the opening, the stage, when they
// applied and where they came from), the stage tracker with the history of
// each move, and the rounds list. Reads only: GET /api/interviews/candidates/:id
// answers 404 for a candidate the viewer may not open (a recruiter reads all, a
// hiring manager their own openings, an interviewer the people they interview),
// and that shows the usual not-found page, never an error. Résumé, recordings
// and the activity log arrive with their own rows.
//
// Row I1.6: a "Résumé" section below the rounds. Everyone who can open the profile reads the PDF in ResumeViewer;
// the recruiter also sees its name, size, when and by whom, can upload or replace it (PDF, 10 MB, the server's
// own sentence on a refusal) and remove it through a prompt in the composer's deck, never a dialog.
//
// Row I1.4: the recruiter assigns a round from the rounds list ("Assign a
// round", its own form) and reassigns one that has not started. Who declined a
// seat and why shows on its round for the recruiter and the hiring manager (the
// server sends declines to nobody else); the hiring manager's view is read-only.
//
// Row I6.3: a "Deletions" section at the end of the profile for the recruiter and the opening's hiring manager (when, what
// was removed and what is left, by whom). The recruiter's "Delete recordings and transcripts" and "Delete personal data" are two actions, each asked through its own
// prompt in the composer's deck (what goes and what stays), never a dialog, and neither is offered once done. Afterwards the résumé section
// shows its no-file line and the contact fields show what the redaction left.

import {
  Avatar, Button, Chip, ConfirmButton, DataTable, DetailSection, DropdownMenu, FileUploadDrop, Inline, InlineAlert, KeyValue, LoadingState, PageHeader, Stack, T, Tabs, WorkflowStepper,
  type DataTableColumn,
} from '@connorhoehn/ui-components/shared';
import type { ComposerPrompt } from '@connorhoehn/ui-components/social/rich-composer';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useParams } from 'react-router';
import { canAssignAgain, canWithdraw, cancelledLine, withdrawApplication } from '../../lib/interviewsCancel';
import { RoundCloseSection, roundCloseItems, type RoundCloseMode } from './RoundCloseSection';
import { StageMoveAction } from './StageMoveDialog';
import { CollectionRecordFrame } from '../../components/collections/CollectionRecordFrame';
import { CollectionCommandHost } from '../../components/collections/CollectionCommandHost';
import { collectionCommandAdapter } from '../../components/collections/collectionCommands';
import { RecordNotFound, UnavailableNotice, isNotFoundError } from '../../components/UnavailableNotice';
import { useFetch } from '../../hooks/useFetch';
import { useSession } from '../../lib/auth';
import { useCrumbLabel } from '../../lib/crumbLabels';
import { DebriefLink } from './interviewsCells';
import { plural } from '../../lib/plural';
import {
  INTERVIEWS_API, candidateHref, dateLabel, RECOMMENDATION_LABELS, ROUND_TYPE_LABELS, STAGE_LABELS, recommendationTone, roundStatus, stageSteps, whenLabel,
  type ApplicationStage, type CandidateProfile, type CandidateRow, type ItemsResponse, type OpeningRow, type ProfileApplication, type ProfileRound, type StageMove,
} from '../../lib/interviews';
import { candidateCrumbLabel, entriesFromCandidates, entriesFromOpenings, railKindFor, railModel, railNames } from '../../lib/interviewsCandidateRail';
import { assignHref, canReassign, declineLines } from '../../lib/interviewsAssign';
import { isFinishedRound } from '../../lib/interviewsDesk';
import { hasRecord, recordPath } from '../../lib/interviewsRecord';
import { AppLink } from './interviewsCells';
import { downloadFile } from '../../lib/downloadFile';

const candidateExportPath = (id: string): string => `${INTERVIEWS_API}/candidates/${encodeURIComponent(id)}/export`;
import { RESUME_MAX_BYTES, removeResume, resumeFilePath, resumePath, sizeLabel, uploadResume, type ResumeRecord } from '../../lib/interviewsResume';
import {
  REDACTED_NAME, askedByLine, deletionDone, deletionQuestion, deletionState, personalDeletionQuestion, deletionsPath, lateLine, leftLines, removedLine, requestDeletion,
  type DeletionView, type RetentionPeriods,
} from '../../lib/interviewsRetention';
import { CantMakeCell, Dash, OpeningStateChip, PanelCell, StageChip } from './interviewsCells';
import { openingTakesWork } from '../../lib/interviewsKit';
import { CLEAR_CANT_MAKE_LABEL, clearCantMake } from '../../lib/interviewsUpcoming';
import ResumeViewer from './ResumeViewer';
import ProfileConsents from './ProfileConsents';
import { CandidateDetailsSection } from './CandidateDetailsSection';
import { InlineEditableText } from '@connorhoehn/ui-components';
import { notesChangedLine, saveCandidateNotes, type NotesChanged } from '../../lib/interviewsCandidates';
import { readsConsents } from '../../lib/interviewsRecords';
import { useMiloDrafts } from '../../lib/interviewsMiloDrafts';
import { profileCommandPhrases, profileScopeNote, profileTabFor, type ProfileTab } from '../../lib/interviewsProfileCommands';

const ROUND_COLUMNS: DataTableColumn<ProfileRound>[] = [
  {
    key: 'round', header: 'Round', sortable: true, compare: (a, b) => (a.scheduledAt ?? '9999').localeCompare(b.scheduledAt ?? '9999'),
    render: (r) => <T size="sm" title={`${ROUND_TYPE_LABELS[r.round.type]}, ${r.round.minutes} minutes`} data-testid="interviews-profile-round">{r.round.name}</T>,
  },
  { key: 'who', header: 'Interviewers', render: (r) => <PanelCell lead={r.lead} panel={r.panel} /> },
  {
    key: 'when', header: 'When', numeric: true,
    render: (r) => (r.scheduledAt ? <T size="sm" title={new Date(r.scheduledAt).toLocaleString()}>{whenLabel(r.scheduledAt)}</T> : <Dash />),
  },
  {
    key: 'status', header: 'Status', width: '136px',
    render: (r) => {
      const s = roundStatus(r.state, r.missed);
      const why = cancelledLine(r);
      return (
        <Inline gap="xs" align="center" wrap={false} className="min-w-0">
          <Chip tone={s.tone} size="sm" data-testid="interviews-profile-round-status">{s.label}</Chip>
          {why && <T size="sm" tone="secondary" truncate title={why} data-testid="interviews-profile-round-cancelled">{why}</T>}
          <CantMakeCell notice={r.cantMake} ago={(iso) => dateLabel(iso)} />
        </Inline>
      );
    },
  },
  {
    key: 'result', header: 'Result',
    render: (r) => (r.results.length
      ? (
        <Inline gap="xs" wrap>
          {r.results.map((x) => (
            <Chip key={x.interviewer.id} tone={recommendationTone(x.recommendation)} size="sm"
              title={`${RECOMMENDATION_LABELS[x.recommendation]} from ${x.interviewer.name}`}>
              {r.results.length > 1 ? `${RECOMMENDATION_LABELS[x.recommendation]} · ${x.interviewer.name.split(' ')[0]}` : RECOMMENDATION_LABELS[x.recommendation]}
            </Chip>
          ))}
        </Inline>
      )
      : <Dash />),
  },
  {
    key: 'declined', header: 'Declined',
    render: (r) => {
      const lines = declineLines(r);
      return lines.length
        ? <T size="sm" tone="secondary" wrap data-testid="interviews-profile-round-declined">{lines.join(' ')}</T>
        : <Dash />;
    },
  },
  {
    key: 'record', header: 'Record',
    render: (r) => (hasRecord(r.state)
      ? <AppLink to={recordPath(r.id)} data-testid="interviews-profile-round-record">Open the record</AppLink>
      : <Dash />),
  },
];

const MOVE_COLUMNS: DataTableColumn<StageMove>[] = [
  { key: 'stage', header: 'Stage', width: '176px', render: (m) => <StageChip stage={m.stage} /> },
  { key: 'at', header: 'Reached', numeric: true, width: '144px', render: (m) => <T size="sm" title={new Date(m.at).toLocaleString()}>{dateLabel(m.at)}</T> },
  { key: 'by', header: 'By', render: (m) => (m.byName ? <T size="sm">{m.byName}</T> : <T size="sm" tone="secondary">The candidate</T>) },
  { key: 'reason', header: 'Note', render: (m) => (m.reason ? <T size="sm" tone="secondary" wrap>{m.reason}</T> : <Dash />) },
];

export default function CandidateProfilePage() {
  const { id } = useParams();
  const { session } = useSession();
  return <CandidateProfile key={`${session?.sub}:${session?.tenant}:${session?.role}:${id}`} id={id ?? ''} />;
}

/** The viewer's own list: where "back" goes from a candidate they cannot open. */
function homeFor(role: string | undefined): { to: string; label: string } {
  if (role === 'hiring-manager') return { to: '/interviews/my-openings', label: 'My openings' };
  if (role === 'interviewer') return { to: '/interviews/my-interviews', label: 'My interviews' };
  return { to: '/interviews/candidates', label: 'Candidates' };
}

/**
 * The profile beside the viewer's own candidates list (the layout cascade): a recruiter or admin reads every
 * candidate, a hiring manager the candidates on their openings. An interviewer has no candidates list (theirs is
 * rounds) and My interviews' read names no candidates, so they keep the page without a rail.
 */
function ProfileFrame({ id, role, footer, listVersion = 0, head, children }: { id: string; role: string; footer?: ReactNode; listVersion?: number; head?: { name: string; headline: string; stage: ApplicationStage | undefined }; children: ReactNode }) {
  const navigate = useNavigate();
  const kind = railKindFor(role);
  const [query, setQuery] = useState('');
  const mine = useFetch<ItemsResponse<CandidateRow>>(kind === 'candidates' ? `${INTERVIEWS_API}/candidates` : null);
  const openings = useFetch<ItemsResponse<OpeningRow>>(kind === 'openings' ? `${INTERVIEWS_API}/openings` : null);
  const source = kind === 'openings' ? openings : mine;
  // A deletion renames the candidate on the server: the rail re-reads so it shows what the breadcrumb shows.
  const refreshRail = source.refresh;
  useEffect(() => { if (listVersion > 0) refreshRail(); }, [listVersion, refreshRail]);
  const entries = useMemo(
    () => (kind === 'candidates' ? entriesFromCandidates(mine.data?.items ?? []) : kind === 'openings' ? entriesFromOpenings(openings.data?.items ?? []) : []),
    [kind, mine.data, openings.data],
  );
  const model = useMemo(() => railModel(entries, query, id), [entries, query, id]);
  if (!kind) return <Stack gap="md" className="h-full min-h-0 min-w-0 overflow-auto">{children}</Stack>;
  const names = railNames(kind);
  return (
    <CollectionRecordFrame
      title={head?.name ?? names.title} {...(head ? (head.headline ? { description: head.headline } : {}) : { description: names.description })}
      {...(head?.stage ? { badge: <StageChip stage={head.stage} /> } : {})} listTitle={names.listTitle} listLabel={names.listLabel}
      {...(source.data ? { count: model.total } : {})}
      search={{ value: query, onChange: setQuery, placeholder: names.placeholder }}
      groups={model.groups} rows={model.rows} currentId={id}
      onOpen={(next) => void navigate(candidateHref(next))}
      loading={source.isLoading && !source.data} error={source.error} onRetry={source.refresh}
      {...(footer ? { footer } : {})}
      // At phone width the rail folds away and the record takes the width, under a way back to the list (CA-8).
      narrow={{ onBack: () => void navigate(kind === 'openings' ? '/interviews/my-openings' : '/interviews/candidates'), backLabel: kind === 'openings' ? 'My openings' : 'All candidates' }}
      railType="app" data-testid="interviews-candidate-frame">
      {children}
    </CollectionRecordFrame>
  );
}

function CandidateProfile({ id }: { id: string }) {
  const navigate = useNavigate();
  const { session } = useSession();
  const { data, error, isLoading, refresh } = useFetch<{ candidate: CandidateProfile }>(id ? `${INTERVIEWS_API}/candidates/${encodeURIComponent(id)}` : null);
  const profile = data?.candidate;
  useCrumbLabel(id, candidateCrumbLabel(profile?.candidate.name, profile ? null : error));
  const role = String(session?.role);
  const manages = role === 'recruiter' || role === 'admin';
  const [exportProblem, setExportProblem] = useState<string | null>(null);
  // An interviewer's page has no list rail, so it keeps its own h1 (the name); beside a rail the frame's title is the h1.
  const framed = railKindFor(role) !== null;
  const deletions = useDeletionPrompt(id, role, profile?.candidate.name ?? 'This candidate', refresh);
  const readsActivity = readsHistory(role) || readsConsents(role) || deletions.reads;
  const resume = useResumeState(id, profile?.candidate.name ?? '', manages);
  const [tab, setTab] = useState<ProfileTab>('rounds');
  const [editing, setEditing] = useState(false);

  // CO-8 (AG-16): every role that opens the profile has its composer: show a tab, or refresh (lib/interviewsProfileCommands).
  // The latest refreshers ride a ref so the adapter, and the composer's draft, survive a render.
  const refreshers = useRef({ refresh, reread: resume.reread, manages });
  refreshers.current = { refresh, reread: resume.reread, manages };
  const adapter = useMemo(() => collectionCommandAdapter({ noun: 'candidate', extra: profileCommandPhrases(readsActivity) }, {
    id: 'interviews-profile-commands', label: 'Candidate', placeholder: 'Show rounds, résumé or recordings, or refresh…',
    setQuery: () => { throw new Error('This page has nothing to search. No changes were made.'); },
    refresh: () => { const r = refreshers.current; r.refresh(); if (r.manages) r.reread(); },
    extra: (phrase) => {
      const hit = profileTabFor(phrase, readsActivity);
      if (!hit) throw new Error('This profile has no such tab. No changes were made.');
      setTab(hit.tab);
      return { message: `Showing ${hit.label}.` };
    },
    scopeNote: profileScopeNote(manages),
  }), [readsActivity, manages]);
  // The dock floats over the foot of the column: the room under the last section lets the rows and a prompt's receipt scroll clear of it (pb-56 below).
  // The résumé's and the deletion's prompts live in the page's dock, whichever tab is open.
  // Milo's drafts by instruction (candidates lane): round questions, a summary, a decline note, each applied here.
  const milo = useMiloDrafts(adapter, { candidateId: id, scope: 'interviews-profile' }, () => { const r = refreshers.current; r.refresh(); });
  const prompts = [...milo.prompts, ...(manages ? [...resume.prompts, ...deletions.prompts] : deletions.prompts)];
  const dock = <CollectionCommandHost inPlace={framed} adapter={milo.adapter} prompts={prompts} />;

  if (error && !profile) {
    const home = homeFor(session?.role);
    return (
      <ProfileFrame id={id} role={role}>
        {isNotFoundError(error) || /404|not found/i.test(error) ? (
          <RecordNotFound heading="Candidate" title="Candidate not found" {...(framed ? { size: 'md' as const } : {})}
            body="There is no candidate here that you can open. You can open the candidates you hire for or interview."
            backLabel={home.label} onBack={() => navigate(home.to)} />
        ) : (
          <UnavailableNotice error={error} what="this candidate" source="Candidates are read from the interviews tenant's applications" onRetry={refresh} />
        )}
      </ProfileFrame>
    );
  }
  if (!profile) return <ProfileFrame id={id} role={role}><LoadingState label={isLoading ? 'Loading candidate…' : 'Loading…'} /></ProfileFrame>;

  const { candidate, applications } = profile;
  const first = applications[0];
  const redacted = candidate.name === REDACTED_NAME;
  const rounds = applications.flatMap((a) => a.interviews);
  const recorded = recordedRounds(applications);
  return (
    <ProfileFrame id={id} role={role} {...(framed ? { footer: dock } : {})} listVersion={deletions.done} head={{ name: candidate.name, headline: candidate.headline, stage: first?.stage }}>
      {!framed && <PageHeader density="compact" title={candidate.name} description={candidate.headline} badge={first ? <StageChip stage={first.stage} /> : undefined} />}
      <Stack gap="md" className={framed ? 'pb-56' : 'px-[var(--ui-page-gutter)] pb-4'} data-testid="interviews-candidate-profile">
        <ProfileHead>
          <Inline gap="md" align="start" wrap={false} data-testid="interviews-profile-header">
            <Avatar name={candidate.name} size={48} />
            <KeyValue layout="grid" items={[
              { label: 'Applied for', value: <T size="sm" data-testid="interviews-profile-opening">{applications.length ? applications.map((a) => `${a.opening.title}, ${a.opening.team}`).join(' · ') : '—'}</T> },
              { label: 'Applied', value: <T size="sm" data-testid="interviews-profile-applied" title={first?.history[0] ? new Date(first.history[0].at).toLocaleString() : undefined}>{first?.history[0] ? dateLabel(first.history[0].at) : '—'}</T> },
              { label: 'Came from', value: <T size="sm" data-testid="interviews-profile-source">{candidate.source || '—'}</T> },
              { label: 'Based in', value: <T size="sm" data-testid="interviews-profile-location">{redacted ? 'Removed' : candidate.location || '—'}</T> },
              // Only a contact reader's record carries the address (scope.ts mayReadCandidateContact): never an interviewer's.
              ...(candidate.email !== undefined ? [{ label: 'Email', value: <T size="sm" data-testid="interviews-profile-email">{redacted ? 'Removed' : candidate.email || '—'}</T> }] : []),
            ]} />
          </Inline>
          {(role === 'recruiter' || (manages && !redacted && candidate.version && !editing)) && (
            <Inline gap="xs" align="center">
              {manages && !redacted && candidate.version && !editing
                && <Button size="sm" variant="secondary" data-testid="interviews-profile-edit" onClick={() => setEditing(true)}>Edit details</Button>}
              {/* CA-28: the candidate's whole file as one document, for a request to see what is held about them. */}
              {role === 'recruiter' && <Button size="sm" variant="ghost" data-testid="interviews-profile-export"
                onClick={() => void downloadFile(candidateExportPath(candidate.id), `candidate-file-${candidate.name.replace(/[^\p{L}\p{N}]+/gu, '-')}.json`, 'The candidate\'s file')
                  .then((out) => setExportProblem(out.ok ? null : out.error))}>Export this candidate's file</Button>}
              {exportProblem && <T size="sm" tone="danger" role="alert" data-testid="interviews-profile-export-problem">{exportProblem}</T>}
            </Inline>
          )}
        </ProfileHead>
        {/* Ledger C-40: the details are edited here, under the profile's head, not in a dialog. */}
        {manages && !redacted && editing && <CandidateDetailsSection candidate={candidate} onClose={() => setEditing(false)} onSaved={refresh} />}
        {redacted && (
          <T size="sm" tone="secondary" data-testid="interviews-profile-redacted">
            This candidate's contact details were removed. Their interview records stay for their period without them.
          </T>
        )}
        {manages && !redacted && candidate.notes !== undefined && (
          <NotesSection candidateId={candidate.id} notes={candidate.notes} notesVersion={candidate.notesVersion ?? null} changed={profile.notesChanged ?? null} onSaved={refresh} />
        )}
        {applications.length === 0 && <T size="sm" tone="secondary">This candidate has no application you can read.</T>}
        {applications.map((a) => <StageSection key={a.applicationId} app={a} several={applications.length > 1} candidateId={candidate.id} manages={manages} onChanged={refresh} />)}
        <Tabs idPrefix="interviews-profile" aria-label="Candidate" variant="underline" size="sm" value={tab} onValueChange={(v) => setTab(v as ProfileTab)}
          getItemTestId={(item) => `interviews-profile-tab-${item.id}`}
          items={[
            { id: 'rounds', label: 'Rounds', badge: rounds.length || undefined },
            { id: 'resume', label: 'Résumé' },
            { id: 'recordings', label: 'Recordings', badge: recorded.length || undefined },
            // An interviewer reads no stage history, consents or deletions (E4 #29), so an Activity tab would be empty.
            ...(readsActivity ? [{ id: 'activity', label: 'Activity' }] : []),
          ]} />
        {tab === 'rounds' && applications.map((a) => (
          <RoundsSection key={a.applicationId} app={a} several={applications.length > 1} candidateId={candidate.id} assigns={manages} viewerId={String(session?.sub ?? '')} onChanged={refresh} />
        ))}
        {tab === 'resume' && <ResumeSection candidateId={candidate.id} manages={manages} state={resume} />}
        {tab === 'recordings' && <RecordingsSection rows={recorded} />}
        {tab === 'activity' && readsActivity && (
          <Stack gap="md" data-testid="interviews-profile-activity">
            {readsHistory(role) && applications.map((a) => <HistorySection key={a.applicationId} app={a} several={applications.length > 1} />)}
            {readsConsents(role) && <ProfileConsents candidateId={candidate.id} />}
            {deletions.reads && <DeletionsSection rows={deletions.rows} asks={deletions.asks} onAsk={deletions.ask} />}
          </Stack>
        )}
        {!framed && dock}
      </Stack>
    </ProfileFrame>
  );
}

/** The candidate's facts. The name and the stage are the title above (the frame's beside the rail, the page header's without one). */
function ProfileHead({ children }: { children: ReactNode }) {
  return <>{children}</>;
}


/** Stages that take no more rounds (the server refuses them too). */
const CLOSED_STAGES = new Set(['rejected', 'withdrawn', 'hired']);

/** The recruiter's "Mark withdrawn": asks once in place, then cancels the application's rounds not yet live (server side). */
function WithdrawAction({ app, onDone }: { app: ProfileApplication; onDone: () => void }) {
  const [error, setError] = useState<string | null>(null);
  if (!canWithdraw(app.stage, app.interviews)) return null;
  const withdraw = async () => {
    const out = await withdrawApplication(app.applicationId, app.history.length, '');
    if (out.ok) { setError(null); onDone(); } else setError(out.error);
  };
  return (
    <Inline gap="sm">
      {error && <T size="sm" tone="danger" data-testid="interviews-profile-withdraw-error">{error}</T>}
      <ConfirmButton size="sm" variant="secondary" tone="destructive" label="Mark withdrawn" question="Mark withdrawn? Rounds not yet held are cancelled." confirmLabel="Mark withdrawn"
        onConfirm={withdraw} data-testid="interviews-profile-withdraw" />
    </Inline>
  );
}

/** The stage tracker, above the tabs: where the application stands, the recruiter's "Move stage" and "Mark withdrawn", and the way to its debrief. */
function StageSection({ app, several, candidateId, manages, onChanged }: { app: ProfileApplication; several: boolean; candidateId: string; manages: boolean; onChanged: () => void }) {
  const steps = stageSteps(app.stage, app.history, dateLabel);
  return (
    <DetailSection variant="heading" as="h2" title={several ? `Stage, ${app.opening.title}` : 'Stage'} hint={STAGE_LABELS[app.stage]} data-testid="interviews-profile-stage" actions={manages ? <Inline gap="sm"><StageMoveAction app={app} onDone={onChanged} /><WithdrawAction app={app} onDone={onChanged} /><DebriefLink candidateId={candidateId} show={app.interviews.some((r) => isFinishedRound(r))} /></Inline> : <DebriefLink candidateId={candidateId} show={app.interviews.some((r) => isFinishedRound(r))} />}>
      <WorkflowStepper size="compact" steps={steps} aria-label={`${app.opening.title}: ${STAGE_LABELS[app.stage]}`} data-testid="interviews-profile-tracker" />
    </DetailSection>
  );
}

/**
 * A round that lost an interviewer (declined, or a seat declined) needs a new one: that stays a button. A cancelled
 * round offers "Assign again" as a button (gap audit 2026-11-20 §1). Every other move sits in the row's menu: Reassign,
 * and the recruiter's End, "Did not take place" and Cancel (RoundCloseSection), or the lead's "Did not take place".
 */
function RoundActions({ round: r, candidateId, applicationId, manages, viewerId, onClose, onChanged, takesNew = true }: {
  round: ProfileRound; candidateId: string; applicationId: string; manages: boolean; viewerId: string; /** false on a paused or closed opening (C-33, CA-24) */ takesNew?: boolean; onClose: (r: ProfileRound, mode: RoundCloseMode) => void; onChanged: () => void;
}) {
  const navigate = useNavigate();
  if (manages && takesNew && canAssignAgain(r.state)) {
    return <Button size="sm" variant="secondary" data-testid="interviews-profile-assign-again" onClick={() => navigate(assignHref(candidateId, { application: applicationId }))}>Assign again</Button>;
  }
  const reassign = () => navigate(assignHref(candidateId, { round: r.id }));
  if (manages && canReassign(r.state) && (r.state === 'declined' || declineLines(r).length > 0)) {
    return <Button size="sm" variant="primary" data-testid="interviews-profile-reassign" onClick={reassign}>Reassign</Button>;
  }
  const items = [
    // The candidate's "I can't make this time": cleared once the recruiter has been in touch (a new time clears it too).
    ...(manages && r.cantMake ? [{ label: CLEAR_CANT_MAKE_LABEL, onSelect: () => { void clearCantMake(r.id, r.revision).then(onChanged); }, 'data-testid': 'interviews-round-cant-make-clear' }] : []),
    ...(manages && canReassign(r.state) ? [{ label: 'Reassign…', onSelect: reassign }] : []),
    ...roundCloseItems(r, { asRecruiter: manages, isLead: r.lead.id === viewerId }, (mode) => onClose(r, mode)),
  ];
  if (!items.length) return null;
  return <DropdownMenu trigger="Actions ▾" triggerLabel={`Actions for ${r.round.name}`} align="end" triggerTestId="interviews-profile-round-actions" sections={[{ items }]} />;
}

function RoundsSection({ app, several, candidateId, assigns, viewerId, onChanged }: { app: ProfileApplication; several: boolean; candidateId: string; assigns: boolean; viewerId: string; onChanged: () => void }) {
  const navigate = useNavigate();
  const [closing, setClosing] = useState<{ round: ProfileRound; mode: RoundCloseMode } | null>(null);
  const acts = assigns || app.interviews.some((r) => r.lead.id === viewerId);
  const rounds = [...app.interviews].sort((a, b) => (a.scheduledAt ?? '9999').localeCompare(b.scheduledAt ?? '9999'));
  return (
    <DetailSection variant="heading" as="h2" first title={several ? `Rounds, ${app.opening.title}` : 'Rounds'} hint={plural(rounds.length, 'round')} data-testid="interviews-profile-rounds-section"
      // A paused or closed opening takes no new round: its state stands where Assign would be, shown at all times (C-33, CA-24).
      actionsVisibility={openingTakesWork(app.opening.state) ? undefined : 'always'}
      actions={!openingTakesWork(app.opening.state) ? (
        <Inline gap="xs" wrap={false} data-testid="interviews-profile-opening-state">
          <OpeningStateChip state={app.opening.state} />
          <T size="xs" tone="secondary">{`${app.opening.title} takes no new rounds; these go ahead`}</T>
        </Inline>
      ) : assigns && !CLOSED_STAGES.has(app.stage) ? (
        <Button size="sm" variant="secondary" data-testid="interviews-profile-assign"
          onClick={() => navigate(assignHref(candidateId, { application: app.applicationId }))}>Assign a round</Button>
      ) : undefined}>
      {/* Asked above the rounds, not in a modal (S-7, CA-12). */}
      <RoundCloseSection round={closing?.round ?? null} mode={closing?.mode ?? null} onClose={() => setClosing(null)} onDone={onChanged} />
      <DataTable narrow rowHeight="content" data-testid="interviews-profile-rounds" aria-label="Rounds" data={rounds}
        columns={rounds.some((r) => declineLines(r).length > 0) ? ROUND_COLUMNS : ROUND_COLUMNS.filter((c) => c.key !== 'declined')}
        keyField={(r) => r.id} staticRows="Each round with its status and result; its record opens from the Record column" emptyMessage="No round has been assigned yet."
        {...(acts ? {
          rowActionsHeader: 'Actions', rowActionsHeaderHidden: true,
          rowActions: (r: ProfileRound) => <RoundActions round={r} candidateId={candidateId} applicationId={app.applicationId} manages={assigns} takesNew={openingTakesWork(app.opening.state)} viewerId={viewerId} onClose={(round, mode) => setClosing({ round, mode })} onChanged={onChanged} />,
        } : {})} />
    </DetailSection>
  );
}

/** The server answers an interviewer an empty history (scope.ts mayReadStageHistory): the section is not drawn for them. */
const readsHistory = (role: string): boolean => role !== 'interviewer';

function HistorySection({ app, several }: { app: ProfileApplication; several: boolean }) {
  const moves = [...app.history].sort((a, b) => b.at.localeCompare(a.at));
  return (
    <DetailSection variant="heading" as="h2" first title={several ? `Stage history, ${app.opening.title}` : 'Stage history'} hint={plural(moves.length, 'move')} data-testid="interviews-profile-history-section">
      <DataTable narrow rowHeight="content" data-testid="interviews-profile-history" aria-label="Stage history" data={moves} columns={MOVE_COLUMNS}
        keyField={(m) => `${m.stage}:${m.at}`} staticRows="Each move between stages, read in place" emptyMessage="No stage changes yet." />
    </DetailSection>
  );
}

/** One row per finished round that has a record, from what the profile read already answers. */
export interface RecordedRound { id: string; round: string; opening: string; when: string | null; lead: string }
export function recordedRounds(applications: readonly ProfileApplication[]): RecordedRound[] {
  return applications
    .flatMap((a) => a.interviews.filter((r) => hasRecord(r.state)).map((r) => ({ id: r.id, round: r.round.name, opening: a.opening.title, when: r.scheduledAt, lead: r.lead.name })))
    .sort((x, y) => (y.when ?? '').localeCompare(x.when ?? ''));
}

const RECORDING_COLUMNS: DataTableColumn<RecordedRound>[] = [
  { key: 'round', header: 'Round', render: (r) => <T size="sm">{r.round}</T> },
  { key: 'when', header: 'When', numeric: true, render: (r) => (r.when ? <T size="sm" title={new Date(r.when).toLocaleString()}>{whenLabel(r.when)}</T> : <Dash />) },
  { key: 'lead', header: 'Led by', render: (r) => <T size="sm">{r.lead}</T> },
  { key: 'record', header: 'Record', render: (r) => <AppLink to={recordPath(r.id)} data-testid="interviews-profile-recording-open">Open the record</AppLink> },
];

function RecordingsSection({ rows }: { rows: RecordedRound[] }) {
  return (
    <DetailSection variant="heading" as="h2" first title="Recordings" hint={plural(rows.length, 'recording')} data-testid="interviews-profile-recordings-section">
      <DataTable narrow rowHeight="content" data-testid="interviews-profile-recordings" aria-label="Recordings" data={rows} columns={RECORDING_COLUMNS}
        keyField={(r) => r.id} emptyMessage="No round has been recorded yet." />
    </DetailSection>
  );
}

/** The résumé's state, held by the page so its removal prompt (like the deletion's) stays in the dock whichever tab is open. */
function useResumeState(candidateId: string, name: string, manages: boolean) {
  const { data, error, refresh } = useFetch<{ resume: ResumeRecord }>(manages && candidateId ? resumePath(candidateId) : null);
  const [version, setVersion] = useState(0);
  const [asked, setAsked] = useState(0);
  const [removing, setRemoving] = useState(false);
  // After a removal the reread answers 404 while useFetch keeps the file it read before; the not-found answer wins.
  const resume = error && isNotFoundError(error) ? null : data?.resume ?? null;
  const reread = () => { setVersion((v) => v + 1); refresh(); };

  const prompts = useMemo<ComposerPrompt[]>(() => {
    if (!removing || !resume) return [];
    const scope = `interviews-resume:${candidateId}`;
    return [{
      id: `${scope}:remove-${asked}`, scope, kind: 'choice', eyebrow: 'Remove the résumé', title: name,
      fields: [{ label: 'File', value: resume.fileName }],
      question: 'Remove this résumé? Nobody will be able to read it here until a new one is added.',
      options: [{ id: 'remove', label: 'Remove', emphasis: 'danger' }, { id: 'keep', label: 'Keep it', emphasis: 'primary' }],
      onAnswer: async (a) => {
        if (!('optionId' in a) || a.optionId !== 'remove') { setRemoving(false); return { receipt: 'Kept. The résumé did not change.' }; }
        const out = await removeResume(candidateId);
        if (!out.ok) return { error: out.error };
        setRemoving(false); setAsked((n) => n + 1); reread();
        return { receipt: 'The résumé is removed.' };
      },
    }];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [removing, resume, candidateId, name, asked]);


  return { resume, version, reread, prompts, remove: () => { setAsked((n) => n + 1); setRemoving(true); } };
}
type ResumeState = ReturnType<typeof useResumeState>;

/** The résumé: the file for everyone who can open the profile; its facts and the three actions for the recruiter. */
function ResumeSection({ candidateId, manages, state }: { candidateId: string; manages: boolean; state: ResumeState }) {
  const { resume, version, reread, remove } = state;
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const download = async () => {
    if (!resume) return;
    const out = await downloadFile(resumeFilePath(candidateId), resume.fileName, 'The résumé');
    setProblem(out.ok ? null : out.error);
  };

  const send = async (files: File[]) => {
    const file = files[0];
    if (!file || busy) return;
    setProblem(null); setBusy(true);
    const out = await uploadResume(candidateId, file);
    setBusy(false);
    if (!out.ok) { setProblem(out.error); return; }
    setReplacing(false);
    reread();
  };

  return (
    <Stack gap="md" className="pb-4" data-testid="interviews-profile-resume-section">
      <DetailSection variant="heading" as="h2" first title="Résumé" hint={manages && resume ? `${resume.fileName}, ${sizeLabel(resume.sizeBytes)}` : undefined}
        actions={manages && resume ? (
          <Inline gap="xs">
            <Button size="sm" variant="ghost" data-testid="interviews-resume-download" onClick={() => void download()}>Download</Button>
            {!replacing && <Button size="sm" variant="ghost" data-testid="interviews-resume-replace" onClick={() => setReplacing(true)}>Replace</Button>}
            <Button size="sm" variant="ghost" data-testid="interviews-resume-remove" onClick={remove}>Remove</Button>
          </Inline>
        ) : undefined}>
        <Stack gap="sm">
          {manages && (
            <Stack gap="xs">
              {resume && (
                <T size="sm" tone="secondary" data-testid="interviews-resume-facts">
                  {`Added ${dateLabel(resume.uploadedAt)}${resume.uploadedBy ? ` by ${resume.uploadedBy.name}` : ''}.`}
                </T>
              )}
              {/* Replace is a header action; the drop zone shows only when asked, so the document sits at the top (CA-34). */}
              {(!resume || replacing) && <FileUploadDrop accept=".pdf" maxSize={RESUME_MAX_BYTES} disabled={busy} data-testid="interviews-resume-upload"
                compact={!!resume} hint={`A PDF, up to ${Math.round(RESUME_MAX_BYTES / (1024 * 1024))} MB`}
                label={busy ? 'Uploading…' : resume ? 'Replace the résumé: drop it here, or click to choose' : 'Upload a résumé: drop it here, or click to choose'}
                onFiles={(files) => void send(files)} onError={setProblem} />}
              {problem && <T size="sm" tone="danger" role="alert" data-testid="interviews-resume-problem">{problem}</T>}
            </Stack>
          )}
          <Stack gap="none" className="h-[70vh] min-h-[28rem]" data-testid="interviews-resume-frame">
            <ResumeViewer candidateId={candidateId} version={version} />
          </Stack>
        </Stack>
      </DetailSection>
    </Stack>
  );
}

const DELETION_COLUMNS: DataTableColumn<DeletionView>[] = [
  { key: 'at', header: 'When', numeric: true, width: '144px', render: (r) => <T size="sm" title={new Date(r.requestedAt).toLocaleString()}>{dateLabel(r.requestedAt)}</T> },
  {
    key: 'what', header: 'Removed',
    render: (r) => <T size="sm" wrap data-testid="interviews-deletion-removed">{removedLine(r)}</T>,
  },
  {
    key: 'left', header: 'Not removed',
    render: (r) => {
      const late = lateLine(r);
      const lines = late ? [late, ...leftLines(r)] : leftLines(r);
      if (late) return <T size="sm" tone={r.overdue ? 'danger' : 'secondary'} wrap data-testid="interviews-deletion-late">{lines.join(' ')}</T>;
      return lines.length
        ? <T size="sm" tone="secondary" wrap data-testid="interviews-deletion-left">{lines.join(' ')}</T>
        : <Dash />;
    },
  },
  { key: 'by', header: 'By', render: (r) => <T size="sm">{askedByLine(r)}</T> },
  { key: 'state', header: 'Status', width: '120px', render: (r) => { const s = deletionState(r); return <Chip tone={s.tone} size="sm">{s.label}</Chip>; } },
];

type DeletionKind = 'recordings' | 'personal';

/** The deletion log and, for the recruiter, the two prompts that ask for one (the recordings, the personal data). Hooks only; the section draws it. */
function useDeletionPrompt(candidateId: string, role: string, name: string, refreshProfile: () => void) {
  const reads = role === 'recruiter' || role === 'hiring-manager';
  const asks = role === 'recruiter';
  const { data, refresh } = useFetch<{ items: DeletionView[]; periods: RetentionPeriods }>(reads && candidateId ? deletionsPath(candidateId) : null);
  const [asking, setAsking] = useState<{ kind: DeletionKind; n: number } | null>(null);
  const [asked, setAsked] = useState(0);
  const [done, setDone] = useState(0);
  const periods = data?.periods ?? null;
  const prompts = useMemo<ComposerPrompt[]>(() => {
    if (!asks || !asking || !periods) return [];
    const personal = asking.kind === 'personal';
    const scope = `interviews-deletion:${candidateId}`;
    return [{
      id: `${scope}:ask-${asking.kind}-${asking.n}`, scope, kind: 'choice', eyebrow: personal ? 'Delete personal data' : 'Delete recordings and transcripts', title: name,
      question: personal ? personalDeletionQuestion(periods, deletionDone(data?.items ?? null, 'recordings')) : deletionQuestion(periods),
      options: [{ id: 'delete', label: personal ? 'Delete personal data' : 'Delete recordings', emphasis: 'danger' }, { id: 'keep', label: 'Keep it', emphasis: 'primary' }],
      onAnswer: async (a) => {
        if (!('optionId' in a) || a.optionId !== 'delete') { setAsking(null); return { receipt: 'Kept. Nothing was removed.' }; }
        const out = await requestDeletion(candidateId, asking.kind);
        setAsking(null); refresh();
        if (!out.ok) return { error: out.error };
        setDone((n) => n + 1); refreshProfile();
        return { receipt: out.created ? `${removedLine(out.deletion)}` : 'This was already deleted. Nothing changed.' };
      },
    }];
  }, [asks, asking, periods, data, candidateId, name, refresh, refreshProfile]);
  return { reads, asks, rows: data?.items ?? null, prompts, done, ask: (kind: DeletionKind) => { setAsked((n) => n + 1); setAsking({ kind, n: asked + 1 }); } };
}

function DeletionsSection({ rows, asks, onAsk }: { rows: DeletionView[] | null; asks: boolean; onAsk: (kind: DeletionKind) => void }) {
  const recordingsDone = deletionDone(rows, 'recordings');
  const personalDone = deletionDone(rows, 'personal');
  return (
    <Stack gap="md" className="pb-4" data-testid="interviews-profile-deletions-section">
      <DetailSection variant="heading" as="h2" title="Deletions" hint={rows ? plural(rows.length, 'deletion') : undefined}
        actions={asks && rows ? (
          <Inline gap="xs" wrap={false}>
            {!recordingsDone && <Button size="sm" variant="ghost" data-testid="interviews-deletion-ask-recordings" onClick={() => onAsk('recordings')}>Delete recordings and transcripts…</Button>}
            {!personalDone && <Button size="sm" variant="ghost" data-testid="interviews-deletion-ask-personal" onClick={() => onAsk('personal')}>Delete personal data…</Button>}
          </Inline>
        ) : undefined}>
        {rows === null
          ? <LoadingState label="Loading deletions…" />
          : (
            <DataTable narrow rowHeight="content" data-testid="interviews-profile-deletions" aria-label="Deletions" data={rows} columns={DELETION_COLUMNS}
              keyField={(r) => r.id} staticRows="Each deletion, read in place" emptyMessage="Nothing has been deleted for this candidate." />
          )}
      </DetailSection>
    </Stack>
  );
}

/**
 * The recruiter's notes on the candidate (ledger C-37), for those who may edit the candidate: the text reads as text,
 * a click edits it in place over several lines (Enter starts a new line), and Cmd/Ctrl+Enter or leaving the field saves it
 * under the editor's name. No form under the page.
 */
function NotesSection({ candidateId, notes, notesVersion, changed, onSaved }: {
  candidateId: string; notes: string; notesVersion: string | null; changed: NotesChanged | null; onSaved: () => void;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const commit = async (next: string) => {
    if (next === notes) return;
    setSaving(true); setError(null);
    const r = await saveCandidateNotes(candidateId, next, notesVersion);
    setSaving(false);
    if (!r.ok) setError(r.error);
    onSaved();
  };
  return (
    <DetailSection variant="heading" as="h2" title="Notes" hint={notesChangedLine(changed)} data-testid="interviews-profile-notes">
      <Stack gap="xs">
        <InlineEditableText label="Notes" multiline value={notes} placeholder="Add notes for the hiring team" maxLength={4000} disabled={saving}
          onCommit={(v) => void commit(v)} data-testid="interviews-profile-notes-text" />
        {error && <InlineAlert tone="error" onDismiss={() => setError(null)}>{error}</InlineAlert>}
      </Stack>
    </DetailSection>
  );
}
