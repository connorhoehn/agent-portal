// VIEW 3 — team scorecard: one header in rows, the tab strip (Certification ·
// Improvement Plan · Stories · Evidence & Intake · Documents · Activity) in
// it, all panes kept MOUNTED (toggled via `hidden`) so dimension selection,
// expanded plan entries, and intake form state survive round-trips between
// tabs — exactly the source's TeamScorecard.tsx behaviour.
//
// The page is the portal's record frame in its full-height form
// (`CollectionRecordFrame fill`, S-13): the teams are its list rail, grouped
// by motion; the trail comes first; the scorecard's header is folded into the
// frame's title band; and the dimension list, the record with its tabs and the
// docked composer keep their own scrollers in the column under it.
//
// The header (the user, 2026-10-07: "get things into rows together so I can
// have more space for the content and then the chat") is the frame's library
// `PageHeader`: row 1 the title, the cohort pill, status · updated, the info
// card, the collapse chevron and the actions; row 2 (comfortable only) the
// coverage as ONE `StatStrip variant="line" size="sm"` — the verified level
// with its progress toward the target drawn inline, assessed, open
// follow-ups, workflow step; then the tabs. The certification sentences, the
// six-step workflow and the evidence-coverage strip — what the retired
// "Assessment progress & evidence coverage" bar held — live in the title's
// info card. Rich content (the Activity graph) takes the compact header, the
// facts moving into that card too.
//
// The team's realtime context (realtime-parity gap 3): its discussion and its
// huddle share one family, `assessment:team:<id>`, which the BFF gateway admits
// with GET /teams/:id's own authority (ViewAssessment in the active assessment
// tenant, and the team row now). The page registers it with the shell's call
// host, so the footer reads "<team> huddle". The discussion is the shell's
// right pane (the library `SidePane`, as on the initiative page), open by
// default and not a tab; `?tab=discussion` lands on Certification with the
// pane revealed. The pane draws the thread only (the user, 2026-10-07: "keep
// the chat in the main content… just keep the dialogue thread there"): on
// Certification the dimension composer in the content column is the thread's
// one input; on the other tabs a team composer is docked at the bottom of the
// content column instead.

import { useCrumbLabel } from '../../../lib/crumbLabels';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { SidePane, useSidePane } from '@connorhoehn/ui-components';
import {
  InlineAlert,
  Button,
  Chip,
  MetaLine,
  DropdownMenu,
  T,
  ErrorState,
  HeaderDescriptionInfo,
  Inline,
  Link,
  LoadingState,
  DetailSection,
  Stack,
  StatStrip,
  WorkflowStepper,
  useHeaderDensity,
  type StatStripItem,
} from '@connorhoehn/ui-components/shared';
import { usePageHuddleComposer } from '../../../components/shell/HuddleComposerDock';
import { ConversationPaneBody, useConversationPane } from '../../../components/shell/ConversationPane';
import { WorkGraphActivity } from '../../../components/work-graph/WorkGraphActivity';
import { ASSESSMENT_WORK_GRAPH_KIND_LABELS } from '../../../lib/workGraph';
import { CollectionRecordFrame } from '../../../components/collections/CollectionRecordFrame';
import { Can, WithholdActions, useCapabilities, type Action } from '../../../lib/capabilities';
import { ConversationOwner, ConversationThread, type ConversationRuntime } from '../../../components/chat/ConversationThread';
import { ConversationComposer } from '../../../lib/conversationComposer';
import { useCallBlock } from '../../../lib/conversationCall';
import { DimensionMasterDetail } from './DimensionMasterDetail';
import { renderDimensionReference } from './DimensionReferenceCard';
import { teamDiscussionChannel } from './dimensionComposerModel';
import { EvidenceCoverage } from './EvidenceCoverage';
import { EvidenceIntake } from './EvidenceIntake';
import { ExceptionsSection } from './ExceptionsSection';
import { ImprovementPlan } from './ImprovementPlan';
import { ScoringLogsSection } from './ScoringLogsSection';
import { StoriesPanel } from './StoriesPanel';
import { TeamActionsMenu } from './TeamActionsMenu';
import { ChangeLeadSection } from './ChangeLeadSection';
import { useTeamIdentityEdit } from './useTeamIdentityEdit';
import { ArchiveTeamSection } from './ArchiveTeamSection';
import { previousLevels, previousResultCounts, previousResultLine } from './teamLifecycleModel';
import { TeamFiles } from './TeamFiles';
import { RoundsPanel } from './RoundsPanel';
import { roundChipLabel, roundLine, isLocked } from './roundsModel';
import { useScorecardLive, useTeamDetail } from './useTeamDetail';
import { SCORECARD_TABS, scorecardFacts, type ScorecardTab } from './scorecardHeaderModel';
import { useTeams } from './useTeams';
import { MOTIONS, fmtDate, teamCertificationHeadline, teamCertificationSubline } from '../types';
import { formatTeamStatus } from '../assessmentFormat';
import { relativeTime } from '../../../lib/relativeTime';

export type { ScorecardTab } from './scorecardHeaderModel';

/** The team page's realtime family: its discussion and its huddle lobby. */
export const teamChannel = teamDiscussionChannel;
/** AT-2: what a signed-off (locked) round takes off the page; the server refuses the same writes. */
const LOCKED_ACTIONS: readonly Action[] = ['ScoreAssessment', 'ApproveException'];
const READER_REASON = 'Your current role cannot read this team — ask an assessment lead for access';

interface TeamScorecardProps {
  teamId: string;
  tab: ScorecardTab;
  onTabChange: (tab: ScorecardTab) => void;
  /** The URL asked for the retired Discussion tab: reveal the right pane (then the host drops the param). */
  revealDiscussion?: boolean;
}

export function TeamScorecard({ teamId, tab, onTabChange, revealDiscussion = false }: TeamScorecardProps) {
  const navigate = useNavigate();
  const { data, isLoading, isError, notFound, refresh } = useTeamDetail(teamId);
  // AT-5 (audit AS-36): someone else's change, or a finished run, refetches this page.
  const live = useScorecardLive(teamId, refresh);
  // `?dimension=<id>` opens that dimension (a dimension reference card's Open lands here).
  const [searchParams] = useSearchParams();
  const linkedDimension = searchParams.get('dimension');
  const [selectedDimId, setSelectedDimId] = useState<string | null>(linkedDimension);
  const [detailsOpen, setDetailsOpen] = useState(false);
  // AT-10: Change lead opens a section under the header.
  const [leadEditing, setLeadEditing] = useState(false);
  const [archiving, setArchiving] = useState(false);
  const [exceptionsOpen, setExceptionsOpen] = useState(false);
  const [scoringLogsOpen, setScoringLogsOpen] = useState(false);
  // Certification ('scorecard') is always mounted; the other panes mount on
  // FIRST selection and stay mounted afterward (never unmounted once
  // visited), so a team open costs only the certification pane's reads
  // (ImprovementPlan/StoriesPanel/EvidenceIntake each fetch on mount) instead
  // of all of them, while tab-switch state (e.g. EvidenceIntake's form) still
  // survives round-trips exactly as it did when every pane stayed mounted.
  const [visited, setVisited] = useState<Set<ScorecardTab>>(() => new Set<ScorecardTab>(['scorecard', tab]));
  // The header's density (library useHeaderDensity): the Activity graph is
  // rich content — the one-row compact header, the facts and certification
  // lines moving into the title's info card; the other tabs keep the
  // comfortable header. The chevron is remembered per device.
  const headerDensity = useHeaderDensity({ contentKind: tab === 'activity' ? 'graph' : 'detail', headerId: 'assessment-scorecard' });
  const compact = headerDensity.headerProps.density === 'compact';
  // The teams, as the frame's list rail: grouped by motion, the desk's one filter.
  const roster = useTeams();
  const [query, setQuery] = useState('');
  const railTeams = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? roster.teams.filter((t) => t.name.toLowerCase().includes(q) || t.assessment_lead.toLowerCase().includes(q)) : roster.teams;
  }, [roster.teams, query]);
  const refreshAll = () => { refresh(); roster.refresh(); };
  const { can } = useCapabilities();
  const mayRead = can('ViewAssessment');
  // AT-8 (AS-17): the name and cohort edit in place for whoever may score (PATCH /teams/:id).
  const identity = useTeamIdentityEdit(data?.team ?? null, can('ScoreAssessment'), refreshAll);
  const loaded = !!data && !isLoading && !notFound && !isError;
  const channel = loaded ? teamChannel(data.team.id) : null;
  // The right pane is the thread; its one input is in the content column — the
  // dimension composer on Certification, the team composer on the other tabs.
  const sidePane = useSidePane();
  const conversationPane = useConversationPane({ enabled: loaded });
  const huddleComposer = usePageHuddleComposer();
  const teamComposerShown = tab !== 'scorecard';
  // The team's huddle: its lobby is the team's channel (the footer's Huddle walks into it);
  // the team composer carries its call block off Certification.
  const { block: teamBlock } = useCallBlock(channel, { enabled: teamComposerShown,
    bind: { title: `${data?.team.name ?? teamId} huddle`, ...(mayRead ? {} : { blockedReason: READER_REASON }) } });
  // The team's ONE Discussion: the pane's thread and both composers share it.
  const [conversation, setConversation] = useState<ConversationRuntime | null>(null);
  // `?tab=discussion` (old links, bell items): Certification with the pane on screen.
  const tabChange = useRef(onTabChange);
  tabChange.current = onTabChange;
  useEffect(() => {
    if (!revealDiscussion) return;
    sidePane.reveal();
    tabChange.current('scorecard');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [revealDiscussion]);

  // Switching teams collapses any dimension selection back to the team level,
  // and resets which non-default panes have been opened for the new team.
  useEffect(() => { setSelectedDimId(null); setVisited(new Set<ScorecardTab>(['scorecard', tab]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teamId]);
  useEffect(() => { if (linkedDimension) setSelectedDimId(linkedDimension); }, [teamId, linkedDimension]);
  useEffect(() => {
    setVisited((prev) => (prev.has(tab) ? prev : new Set(prev).add(tab)));
  }, [tab]);

  // The trail reads the team, not TEAM-001 (before the early returns: a hook).
  useCrumbLabel(teamId, data?.team.name ?? null);

  // The record frame in its full-height form: the teams as the list rail, the
  // scorecard's own title band folded into the frame's (trail first), and the
  // record — dimension list, record with tabs, docked composer — keeping its own scrollers.
  const frame = (record: ReactNode, extra: Partial<Parameters<typeof CollectionRecordFrame>[0]> = {}) => (
    <CollectionRecordFrame
      fill
      title="Teams"
      listTitle="Teams"
      listLabel="teams"
      {...(roster.teams.length || !roster.isLoading ? { count: railTeams.length } : {})}
      search={{ value: query, onChange: setQuery, placeholder: 'Find a team' }}
      groups={MOTIONS.map((m) => ({ id: m.cohort, title: m.title, count: railTeams.filter((t) => t.cohort === m.cohort).length }))}
      rows={railTeams.map((t) => ({ id: t.id, groupId: t.cohort, title: t.name, subline: [formatTeamStatus(t.status), t.assessment_lead || 'No lead'].join(' · ') }))}
      currentId={teamId}
      onOpen={(next) => navigate(`/assessment/teams/${encodeURIComponent(next)}`)}
      loading={roster.isLoading}
      error={roster.isError && roster.teams.length === 0 ? 'The assessment API may be unavailable.' : null}
      onRetry={roster.refresh}
      railType="app"
      narrow={{ onBack: () => navigate('/assessment/teams'), backLabel: 'All teams' }}
      data-testid="assessment-team-record"
      {...extra}
    >
      {record}
    </CollectionRecordFrame>
  );
  const plain = (node: ReactNode) => frame(<Stack gap="md" className="h-full min-h-0 overflow-y-auto px-6 pb-6">{node}</Stack>);

  if (isLoading) return plain(<LoadingState label="Loading certification…" />);
  // A 404 is a wrong id (typed, stale link, deleted team) — say so and offer
  // the way back, rather than the outage copy a real failure gets below.
  if (notFound) {
    return plain(
      <ErrorState title="Team not found" body={`There is no team ${teamId}. It may have been deleted, or the link is out of date.`}
        actionLabel="Back to the dashboard" onAction={() => navigate('/assessment/teams')} />,
    );
  }
  if (isError || !data) {
    return plain(
      <ErrorState
        title="Couldn't load this team's certification"
        body="The assessment API may be unavailable — try refreshing."
      />,
    );
  }

  const { team, workflow_steps, dimensions } = data;
  const locked = isLocked(team.round);
  const certHeadline = teamCertificationHeadline(team.certification) ?? 'Not yet assessed';
  const certSubline = teamCertificationSubline(team.certification, team.dimensions_total);
  const activeStep = workflow_steps.find((s) => s.active);
  const dimensionTitle = (dimensionId: string) => dimensions.find((d) => d.id === dimensionId)?.title ?? dimensionId;
  // Short enough to share the title row with the actions; the full date is its tooltip.
  const updated = relativeTime(team.updated_at);
  const statusLine = [formatTeamStatus(team.status), updated].filter(Boolean).join(' · ');
  const facts = (
    <StatStrip
      variant="line"
      aria-label="Assessment coverage"
      data-testid="scorecard-facts"
      items={scorecardFacts(team, activeStep?.label).map((fact): StatStripItem => ({
        label: fact.label, value: fact.value, tone: fact.tone, title: fact.title, ...(fact.progress ? { progress: fact.progress } : {}),
      }))}
    />
  );

  // The scorecard's title band, folded into the frame's: the team's name
  // (renamed in place), the cohort pill, status · updated and the round; the
  // info card; the actions; row 2 (comfortable only) the facts; then the tabs.
  const badge = (
          <Inline gap="sm" align="center" wrap={false} className="min-w-0">
            {identity.cohortPill}
            <T size="xs" tone="secondary" className="truncate" title={`Updated ${fmtDate(team.updated_at)}`} data-testid="scorecard-status">{statusLine}</T>
            {team.round && (
              <Chip size="xs" tone={isLocked(team.round) ? 'warning' : 'neutral'} title={roundLine(team.round)} data-testid="scorecard-round">
                {roundChipLabel(team.round)}
              </Chip>
            )}
            {team.previous_result && (
              <Chip size="xs" tone="neutral" title={previousResultLine(team.previous_result)} data-testid="scorecard-previous-result">
                Previous result: {previousResultCounts(team.previous_result)}
              </Chip>
            )}
          </Inline>
  );
  // The why behind the row: the certification sentences, the workflow
        // and the evidence coverage (the retired coverage bar), and in compact
        // density the facts the row no longer shows.
  const info = (
          <HeaderDescriptionInfo
            title={team.name}
            width="xl"
            data-testid="page-header-description"
            description={
              <Stack gap="sm" className="whitespace-normal">
                {compact && facts}
                <T size="sm" tone="primary" wrap>{certHeadline}</T>
                {certSubline && <T size="xs" tone="secondary" wrap>{certSubline}</T>}
                <WorkflowStepper steps={workflow_steps} className="py-1" />
                <EvidenceCoverage dimensions={dimensions} />
                {team.previous_result && (
                  <Stack gap="xs" data-testid="scorecard-previous-result-detail">
                    <T size="sm" tone="primary" wrap>{previousResultLine(team.previous_result)}</T>
                    <MetaLine size="xs" tone="secondary" items={previousLevels(team.previous_result).map((d) => `${dimensionTitle(d.dimensionId)} ${d.label}`)} />
                  </Stack>
                )}
              </Stack>
            }
          />
  );
  const actions = (
          <Inline gap="sm" align="center" wrap>
            <Button variant="secondary" size="sm" onClick={() => setDetailsOpen((v) => !v)} aria-expanded={detailsOpen}>Team details</Button>
            <DropdownMenu trigger="Review" triggerClassName="text-xs px-2.5 py-1" triggerLabel="Assessment review actions" align="end" sections={[{ items: [
              { label: 'Exceptions', onSelect: () => setExceptionsOpen(true) },
              { label: 'How it was assessed', onSelect: () => setScoringLogsOpen(true) },
              { label: 'Printable report', onSelect: () => { window.open(`/assessment/reports?team=${encodeURIComponent(team.id)}`, '_blank', 'noopener,noreferrer'); } },
            ] }]} />
            <Can do="ScoreAssessment">
              <Button variant="primary" size="sm" onClick={() => onTabChange('evidence')}>
                + Add evidence
              </Button>
            </Can>
            <TeamActionsMenu
              teamId={team.id}
              teamName={team.name}
              onChangeLead={() => { setArchiving(false); setLeadEditing(true); }}
              openQuestions={team.followups_open}
              onStartRound={() => onTabChange('rounds')}
              onChanged={refresh}
              onArchive={() => { setLeadEditing(false); setArchiving(true); }}
            />
          </Inline>
  );

  // Under the title band, over the record: the sections the header's actions open, and the notices.
  const under = (
      <Stack gap="none" className="shrink-0 min-w-0">
      {/* AT-10: Change lead is edited here, under the header, not in a dialog. */}
      {leadEditing && (
        <ChangeLeadSection teamId={team.id} currentLead={team.assessment_lead} version={team.updated_at}
          onClose={() => setLeadEditing(false)} onChanged={refresh} />
      )}
      {/* S-7: Archive is confirmed here, under the header, with what it does spelled out — not in a dialog. */}
      {archiving && (
        <ArchiveTeamSection teamId={team.id} teamName={team.name} currentLead={team.assessment_lead}
          onClose={() => setArchiving(false)} onArchived={() => navigate('/assessment/teams')} />
      )}
      {/* S-7 (AS-13): Team details, Exceptions and How it was assessed open here, under the header, not in overlays. */}
      {detailsOpen && (
        <Stack gap="none" className="px-[var(--ui-page-gutter)] py-3 border-b border-border" data-testid="team-details-section">
        <DetailSection first title="Team details" hint={team.name} actions={<Button size="sm" variant="ghost" onClick={() => setDetailsOpen(false)}>Close</Button>}>
        <Stack gap="md">
          <DetailSection title="Assessment lead">
            <T>{team.assessment_lead || 'Unassigned'}</T>
          </DetailSection>
          <DetailSection title={`Repositories (${team.repos.length})`}>
            <Stack gap="sm" data-testid="team-repos">
              {team.repos.length === 0 && <T>No repositories on file</T>}
              {team.repos.map((repo) => <Link key={repo.gitlab_url || repo.name} href={repo.gitlab_url} external className="break-all">{repo.name}</Link>)}
            </Stack>
          </DetailSection>
          <DetailSection title="Contacts">
            <Stack gap="sm">
              {team.contacts.length === 0 && <T>No contacts on file</T>}
              {team.contacts.map((contact) => <T key={contact} size="sm" className="break-all">{contact}</T>)}
            </Stack>
          </DetailSection>
        </Stack>
        </DetailSection>
        </Stack>
      )}
      <ExceptionsSection
        open={exceptionsOpen}
        onClose={() => setExceptionsOpen(false)}
        teamId={team.id}
        dimensionTitle={dimensionTitle}
        onDecided={refresh}
      />
      <ScoringLogsSection
        open={scoringLogsOpen}
        onClose={() => setScoringLogsOpen(false)}
        teamId={team.id}
        dimensionTitle={dimensionTitle}
      />
      {/* AT-2: a signed-off round is locked; said under the header, with the way to the next round. */}
      {locked && (
        <Stack gap="none" className="px-[var(--ui-page-gutter)] py-2">
          <InlineAlert tone="warning" data-testid="scorecard-round-locked">
            {roundLine(team.round)}
          </InlineAlert>
        </Stack>
      )}
      {/* AT-5 (audit AS-36): said under the header, not in its info popover, so the other person sees it. */}
      {live.notice && (
        <Stack gap="none" className="px-[var(--ui-page-gutter)] py-2">
          <InlineAlert tone="info" onDismiss={live.dismiss} data-testid="scorecard-live-notice">{live.notice}</InlineAlert>
        </Stack>
      )}
      </Stack>
  );

  // Off Certification, the team discussion's one composer, docked at the
  // bottom of the content column (the pane beside it is the thread).
  const teamComposer = teamComposerShown && channel && conversation ? (
    <Stack gap="none" className="shrink-0 pt-2" data-testid="team-discussion-composer-dock">
      <ConversationComposer key={huddleComposer.editorKey} channel={channel} chat={conversation.chat} context={{ kind: 'conversation', id: team.id, title: team.name }}
        capabilities={{ maySend: mayRead, readOnlyReason: READER_REASON }} label="Team discussion composer"
        offline={conversation.connected ? null : 'The realtime gateway is not connected, so the discussion is unavailable.'}
        identity={{ userId: conversation.userId, displayName: conversation.displayName }} reply={conversation.quote}
        commands={conversation.commands} callBlock={teamBlock} modePlaceholders={{ chat: 'Message the team discussion…' }}
        recipients={[
          { id: 'discussion', label: 'Team discussion', channel,
            send: out => { conversation.chat.sendMessage(out.text, out.metadata); return true; } },
          ...(huddleComposer.recipient ? [huddleComposer.recipient] : []),
        ]}
        {...huddleComposer.composerProps}
        claim={{ label: 'the team composer', enabled: teamComposerShown }}
        answersFocus={mayRead} onReveal={() => sidePane.reveal()}
        data-testid="team-discussion-composer" />
    </Stack>
  ) : null;

  return (
    <WithholdActions actions={locked ? LOCKED_ACTIONS : []}>
    {frame(
    <Stack gap="none" className="h-full min-h-0 min-w-0" ref={headerDensity.contentRef}>
      {under}

      {/* Every pane stays mounted once visited — toggled with `hidden`, not
          unmounted — so selection/form state in each survives switching tabs. */}
      <Stack hidden={tab !== 'scorecard'} gap="none" className="flex-1 min-h-0">
        <DimensionMasterDetail dimensions={dimensions} selectedId={selectedDimId} onSelect={setSelectedDimId} teamId={team.id} teamName={team.name}
          onChanged={refreshAll} active={tab === 'scorecard'} conversation={conversation} />
      </Stack>

      {visited.has('plan') && (
        <Stack hidden={tab !== 'plan'} className="min-h-0 flex-1 overflow-y-auto px-6 pt-4 pb-6">
          <ImprovementPlan teamId={team.id} />
        </Stack>
      )}

      {visited.has('stories') && (
        <Stack hidden={tab !== 'stories'} className="min-h-0 flex-1 overflow-y-auto px-6 pt-4 pb-6">
          <StoriesPanel teamId={team.id} />
        </Stack>
      )}

      {visited.has('evidence') && (
        <Stack hidden={tab !== 'evidence'} className="min-h-0 flex-1 overflow-y-auto px-6 pt-4 pb-6">
          <EvidenceIntake teamId={team.id} round={team.round} onRoundChanged={refresh} />
        </Stack>
      )}

      {visited.has('rounds') && (
        <Stack hidden={tab !== 'rounds'} className="min-h-0 flex-1 overflow-y-auto px-6 pt-4 pb-6">
          <RoundsPanel teamId={team.id} teamName={team.name} dimensionTitle={dimensionTitle} onChanged={refresh}
            linkedPublicationId={searchParams.get('publication')} />
        </Stack>
      )}

      {visited.has('documents') && <Stack hidden={tab !== 'documents'} gap="none" className="min-h-0 flex-1">
        <TeamFiles key={team.id} teamId={team.id} teamName={team.name} />
      </Stack>}

      {/* The team's own activity graph (dimensions assessed, evidence, drafts, decks, agent runs): the same
          projection and stream as /assessment/activity, scoped to this team. Mounts on first visit. */}
      {visited.has('activity') && mayRead && (
        <Stack hidden={tab !== 'activity'} gap="none" className="flex-1 min-h-0 px-6 pt-3" data-testid="team-activity">
          <WorkGraphActivity subject={{ kind: 'team', id: team.id }} kindLabels={ASSESSMENT_WORK_GRAPH_KIND_LABELS} cursorChannel={teamChannel(team.id)} title={team.name} mode="full" className="h-full min-h-0 w-full" />
        </Stack>
      )}

      {channel && <ConversationOwner key={channel} channel={channel} maySend={mayRead} onChange={setConversation} />}

      {/* The right pane (the shell's fourth column, the library SidePane):
          the team discussion with its Chat / Pinned / Files / Calls views. */}
      <SidePane title={conversationPane.inHuddle ? 'Huddle dialogue' : 'Discussion'} subtitle={conversationPane.inHuddle ? conversationPane.huddle?.title : team.name} closeLabel="Collapse discussion" data-testid="team-pane">
        <ConversationPaneBody pane={conversationPane} pageLabel="Team discussion">
        <Stack gap="none" className="min-h-0 flex-1" data-testid="team-discussion">
          {conversation && <ConversationThread key={team.id} conversation={conversation} title="Team discussion" input="below" notices
            pins={{ canPin: mayRead }} attachments={mayRead} reactions renderMessageReferences={renderDimensionReference}
            data-testid="scope-discussion-panel" />}
        </Stack>
        </ConversationPaneBody>
      </SidePane>
    </Stack>,
    {
      title: team.name,
      badge,
      actions,
      titleBand: {
        onTitleChange: identity.onTitleChange, titleEditLabel: 'Team name', info,
        // Row 2, comfortable only: the coverage in one line.
        meta: facts,
        tabs: [...SCORECARD_TABS], activeTab: tab, onTabChange: (id: string) => onTabChange(id as ScorecardTab),
      },
      headerDensity: headerDensity.headerProps,
      ...(teamComposer ? { footer: teamComposer } : {}),
    })}
    </WithholdActions>
  );
}
