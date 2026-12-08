// W-13 (WB-56): starting a lab machine is a section of the Computers page, not one click.
//
// It asks which initiative pays, says who will see the machine, and only then starts it. The
// server checks the initiative claim on its own (POST /api/devbox/boxes refuses an initiative
// the caller is not on), so the list here is a convenience, not the authority.

import { useState } from 'react';
import { Button, DetailSection, Inline, MetaLine, Select, Stack } from '@connorhoehn/ui-components/shared';
import type { ProjectRollup } from '@connorhoehn/ui-components/compute';
import { startLabWho } from './computersModel';

export interface StartLabSectionProps {
  open: boolean;
  projects: ProjectRollup[];
  starting: boolean;
  onStart: (projectId: string | null) => void;
  onClose: () => void;
}

const NO_INITIATIVE = '';

export function StartLabSection({ open, projects, starting, onStart, onClose }: StartLabSectionProps) {
  const [projectId, setProjectId] = useState<string>(NO_INITIATIVE);
  if (!open) return null;
  const chosen = projects.find((p) => p.id === projectId) ?? null;
  const options = [
    { value: NO_INITIATIVE, label: 'No initiative (yours alone)' },
    ...projects.filter((p) => p.id).map((p) => ({ value: p.id, label: p.name })),
  ];
  return (
    <DetailSection
      data-testid="start-lab-section"
      title="Start a lab machine"
      actions={(
        <Inline gap="sm" className="justify-end">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={starting}>Cancel</Button>
          <Button variant="primary" size="sm" onClick={() => onStart(projectId || null)} disabled={starting} data-testid="start-lab-confirm">
            {starting ? 'Starting…' : 'Start'}
          </Button>
        </Inline>
      )}
    >
      <Stack gap="sm">
        <Select
          aria-label="Initiative this machine is charged to"
          options={options}
          value={projectId}
          onChange={(e) => setProjectId(e.target.value)}
          data-testid="start-lab-initiative"
        />
        <MetaLine size="sm" tone="secondary" items={startLabWho(chosen)} />
      </Stack>
    </DetailSection>
  );
}
