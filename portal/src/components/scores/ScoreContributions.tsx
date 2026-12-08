// The "Why this score?" content — collaborators/projects/decisions that fed
// a person's composite. Renders as plain content inside a `CollapsibleSection`
// in PersonDetailCard.tsx, not its own surface.
//
// This used to be a `Drawer` (WhyDrawer.tsx) layered UNDER a `▾`/`▴`
// disclosure toggle on the same "Why this score?" label — one control whose
// icon promised an inline reveal but whose implementation popped a second,
// separate overlay surface with the same title, and that overlay's data was
// fetched lazily on open (`whyOpen && detail.id ? ... : ''`), so the first
// paint of every open was "Loading contributions…" and, whenever the
// contributions endpoint had nothing for a person, stayed empty for good
// (the unfiled note in the 2026-09-05 23:50 re-audit: "'Why this score?'
// opens BOTH an inline section and an empty drawer of the same name"). One
// control, one surface: this is now the entire "Why this score?" section —
// PersonDetailCard fetches `contributions` eagerly, the same way it already
// fetches `radar` and `history`, so the section has real content as soon as
// it's expanded instead of racing a fetch that only starts on open.
//
// WB-50: every row links to the record behind it (the initiative, the
// decision, the work item), and the work items the person was assigned are
// listed first, so a score traces to the work that produced it.
import { Inline, MetaLine, SectionLabel, T } from '@connorhoehn/ui-components/shared';
import { RecordLink } from '../../pages/decisions/RecordLink';
import { workItemHref } from '../../pages/project-detail/overviewModel';

export interface CollaboratorContribution {
  otherId: string;
  otherName: string;
  weight: number;
}

export interface ProjectContribution {
  projectId: string;
  projectName: string;
  role: string | null;
  weight: number;
}

export interface DecisionContribution {
  decisionId: string;
  topic: string;
  role: string | null;
  weight: number;
}

export interface WorkItemContribution {
  id: string;
  key: string | null;
  title: string;
  status: string;
  projectId: string;
  projectName: string;
}

export interface ContributionsResponse {
  personId: string;
  collaborators: CollaboratorContribution[];
  projects: ProjectContribution[];
  decisions: DecisionContribution[];
  /** Absent from a server older than WB-50. */
  workItems?: WorkItemContribution[];
}

const WORK_STATUS: Record<string, string> = {
  open: 'Open', in_progress: 'In progress', in_review: 'In review', done: 'Done', cancelled: 'Cancelled',
};

export interface ScoreContributionsProps {
  contributions: ContributionsResponse | null | undefined;
}

const SECTION_HEADER = 'mb-1 mt-2.5 first:mt-0';

/**
 * One `label — weight` line. All three sections below are the same shape, so
 * they share it rather than repeating a two-span row three times.
 */
interface Row { key: string; label: string; meta: string; to?: string }

function ContributionRow({ label, meta, to }: Omit<Row, 'key'>) {
  return (
    <Inline justify="between" align="center" gap="sm" className="py-[3px]">
      {to
        ? <RecordLink to={to} data-testid="score-contribution-link"><T size="sm">{label}</T></RecordLink>
        : <MetaLine size="sm" items={[label]} />}
      <MetaLine size="xs" items={[meta]} />
    </Inline>
  );
}

function Section({ title, rows, empty = 'No data yet' }: { title: string; rows: Row[]; empty?: string }) {
  return (
    <>
      <SectionLabel as="div" className={SECTION_HEADER}>{title}</SectionLabel>
      {rows.length === 0
        ? <MetaLine size="xs" items={[empty]} />
        : rows.map((r) => <ContributionRow key={r.key} label={r.label} meta={r.meta} to={r.to} />)}
    </>
  );
}

export function ScoreContributions({ contributions }: ScoreContributionsProps) {
  if (contributions === undefined) {
    return <MetaLine size="xs" items={['Loading contributions…']} />;
  }
  if (contributions === null) {
    return <MetaLine size="xs" items={['No contribution data for this person yet.']} />;
  }
  return (
    <>
      <Section
        title="Work"
        empty="No work items assigned"
        rows={(contributions.workItems ?? []).map((w) => ({
          key: w.id,
          label: w.key ? `${w.key} · ${w.title}` : w.title,
          meta: [WORK_STATUS[w.status] ?? w.status, w.projectName].filter(Boolean).join(' · '),
          to: workItemHref(w.projectId, w.id),
        }))}
      />
      <Section
        title="Collaborators"
        rows={contributions.collaborators.map((c) => ({
          key: c.otherId, label: c.otherName, meta: c.weight.toFixed(2),
        }))}
      />
      <Section
        title="Initiatives"
        rows={contributions.projects.map((pr, i) => ({
          key: `${pr.projectId}-${i}`,
          label: pr.projectName,
          to: pr.projectId ? `/iq/projects/${encodeURIComponent(pr.projectId)}` : undefined,
          meta: `${pr.role ? `${pr.role} · ` : ''}${pr.weight.toFixed(2)}`,
        }))}
      />
      <Section
        title="Decisions"
        rows={contributions.decisions.map((d, i) => ({
          key: `${d.decisionId}-${i}`,
          label: d.topic,
          to: d.decisionId ? `/iq/decisions/${encodeURIComponent(d.decisionId)}` : undefined,
          meta: `${d.role ? `${d.role} · ` : ''}${d.weight.toFixed(2)}`,
        }))}
      />
    </>
  );
}
