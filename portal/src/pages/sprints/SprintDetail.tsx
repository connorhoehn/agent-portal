// The panel under the picker: one sprint, in full.
//
// Three concerns used to sit stacked in a single undifferentiated slab —
// four money tiles, then the board, then the grants list, separated by nothing
// but a margin. The money tiles in particular read as a duplicate of the
// page-level rollup thirty pixels above them ("Points", "Envelope granted",
// "Initiative spend in window" appear in both), which is most of why the page
// looked cluttered. Tabs give the three a hierarchy and put only one of them on
// screen at a time; the default is Work, because that is what the SME the page
// was written for opens it to see.

import { ofTotal, plural } from '../../lib/plural';
import { useState } from 'react';
import { Link } from 'react-router';
import {
  Card,
  Chip,
  DetailHeader,
  InlineAlert,
  MetaLine,
  Stack,
  StatStrip,
  TabPanel,
  Tabs,
} from '@connorhoehn/ui-components/shared';
import { SprintBoard } from './SprintBoard';
import { GrantsPanel } from './GrantsPanel';
import { SprintControls, SprintGoal, SprintTitle } from './SprintManage';
import { sprintManageView } from './sprintManageModel';
import { dateRange, isOverEnvelope, sprintWindow, STATUS_TONE, timeLeftLabel, usd } from './sprintFormat';
import type { Sprint } from './types';

function SprintMoney({ s }: { s: Sprint }) {
  const overEnvelope = isOverEnvelope(s);
  return (
    <Stack gap="sm">
      {/* mdColumns: this panel is rendered inside an 880px Drawer (SprintsLens),
          narrower than a full-width page at the same viewport — four tiles at
          the md band would cram. */}
      <StatStrip
        aria-label="Sprint money"
        variant="line"
        items={[
          { label: 'points', value: `${s.pointsDone} / ${s.pointsTotal}`, title: `${ofTotal(s.doneItemCount, s.itemCount, 'item')} done` },
          { label: 'planned', value: usd(s.estimatedCostUsd), title: "Sum of the sprint's work-item dollar estimates" },
          {
            label: 'envelope granted',
            value: s.grantCount > 0 ? usd(s.grantedUsd) : '—',
            title: s.grantCount > 0
              ? `${s.grantCount} grant${s.grantCount === 1 ? '' : 's'} to ${s.stewardName ?? 'the steward'}`
              : 'No budget grant scoped to this sprint',
          },
          {
            label: 'initiative spend in window',
            value: usd(s.initiativeSpendInWindowUsd),
            // Load-bearing label: bot_runs record the initiative and the bot that
            // paid, never the person whose envelope authorized it, so this is not
            // a personal burn figure.
            title: `All agent spend attributed to this initiative ${dateRange(s)} — not a personal burn figure`,
            ...(overEnvelope ? { tone: 'danger' as const } : {}),
          },
        ]}
      />
      {overEnvelope ? (
        <InlineAlert tone="warning">
          The initiative spent more inside this window than the sprint's envelope holds. That
          spend is the initiative's, not necessarily this sprint's — cron maintenance on the
          same repos lands in the same window.
        </InlineAlert>
      ) : null}
    </Stack>
  );
}

export function SprintDetail({ s, personId, canManageSprints, canManageBudgets, onChanged, frameless }: {
  s: Sprint; personId: string | null;
  canManageSprints: boolean; canManageBudgets: boolean; onChanged: () => void;
  /** Skip the Card wrapper — for hosts that already frame the detail (the
      Initiatives page renders it inside a Drawer). */
  frameless?: boolean;
}) {
  const [selectedTab, setTab] = useState('work');
  // Losing ManageBudgets while the Envelopes tab is open would otherwise leave
  // the detail showing tabs with nothing under them.
  const tab = selectedTab === 'grants' && !canManageBudgets ? 'work' : selectedTab;
  const span = sprintWindow(s);

  const tabs = [
    { id: 'work', label: 'Work', badge: s.itemCount },
    { id: 'money', label: 'Money' },
    ...(canManageBudgets
      ? [{ id: 'grants', label: 'Envelopes', badge: s.grantCount }]
      : []),
  ];

  const body = (
      <Stack gap="md">
        <DetailHeader
          title={<SprintTitle s={s} onChanged={onChanged} />}
          badge={<Chip tone={STATUS_TONE[s.status] ?? 'neutral'} size="sm">{s.status}</Chip>}
          description={s.goal || sprintManageView(s).edit ? <SprintGoal s={s} onChanged={onChanged} /> : undefined}
          meta={
            <Stack gap="xs">
            <MetaLine
              size="sm"
              items={[
                <Link key="init" to={`/iq/projects/${encodeURIComponent(s.orgProjectId)}`}>
                  {s.orgProjectName ?? s.orgProjectId}
                </Link>,
                // The steward is the SME accountable for the sprint; the
                // envelope on the Money tab is granted to them.
                `Steward: ${s.stewardName ?? 'unassigned'}`,
                dateRange(s),
                s.status !== 'done' ? timeLeftLabel(s.endsOn) : null,
              ]}
            />
            {/* Ledger W-4: change dates, start, complete — for those the read allows. */}
            <SprintControls s={s} onChanged={onChanged} />
            </Stack>
          }
          // One compact readout in the header row, drawn with the same
          // line-stat primitive as the page rollup and the initiative
          // overview ("5 / 16 points delivered" + its bar), so the two
          // figures align as text with a thin fill under each — not two
          // grey progress tracks stacked in a box of their own. The window
          // is end-date inclusive (sprintWindow): on its last day a sprint
          // reads "Day 15 of 15", never 100% elapsed.
          aside={
            // One strip per figure, stacked: each reads as one aligned row,
            // with no line-wrap separator left dangling between them.
            <Stack gap="xs" aria-label="Sprint progress">
              <StatStrip
                variant="line"
                aria-label="Points done"
                items={[{
                  label: 'points done',
                  value: `${s.pointsDone} / ${s.pointsTotal}`,
                  title: `${ofTotal(s.doneItemCount, s.itemCount, 'item')} done`,
                  progress: s.pointsTotal > 0 ? { value: s.pointsDone, max: s.pointsTotal } : null,
                }]}
              />
              {span && s.status === 'active' ? (
                <StatStrip
                  variant="line"
                  aria-label="Sprint window"
                  items={[{
                    label: `of ${plural(span.days, 'day')}`,
                    value: `Day ${span.day}`,
                    title: `${Math.round(span.progress * 100)}% of the window elapsed`,
                    progress: { value: span.progress, max: 1 },
                  }]}
                />
              ) : null}
            </Stack>
          }
          asideWidth={320}
        />

        <Tabs
          items={tabs}
          value={tab}
          onValueChange={setTab}
          variant="underline"
          badgeStyle="plain"
          idPrefix="sprint-detail"
          aria-label="Sprint detail sections"
        />

        <TabPanel id="work" when={tab} idPrefix="sprint-detail">
          <SprintBoard
            sprintId={s.id}
            orgProjectId={s.orgProjectId}
            personId={personId}
            canManageSprints={canManageSprints}
            onChanged={onChanged}
          />
        </TabPanel>
        <TabPanel id="money" when={tab} idPrefix="sprint-detail">
          <SprintMoney s={s} />
        </TabPanel>
        {canManageBudgets ? (
          <TabPanel id="grants" when={tab} idPrefix="sprint-detail">
            <GrantsPanel sprint={s} onChanged={onChanged} />
          </TabPanel>
        ) : null}
      </Stack>
  );

  return frameless ? body : <Card padding="md">{body}</Card>;
}
