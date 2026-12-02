// A team's members (ledger S-2, audit CM-31): who is on it and, for the team's
// owner, Add and Remove. Remove asks in its own row (no dialog): an optional
// reason, then Remove or Keep. The server refuses removing the team's only owner,
// so that row offers no Remove; the removed person is told by the server.

import { Button, Chip, DataTable, Inline, Input, Stack, T } from '@connorhoehn/ui-components/shared';
import { useState } from 'react';
import { teamMemberRemovable } from './socialPlatform';

export interface TeamMemberRow { userId: string; displayName: string; role: 'owner' | 'member'; addedAt?: string }

export interface TeamMembersPaneProps {
  teamName: string;
  members: readonly TeamMemberRow[];
  me: string;
  /** The viewer owns the team: Add and Remove show. */
  canManage: boolean;
  onAdd: () => void;
  /** Resolves once the server took it; the pane closes the row's question either way. */
  onRemove: (userId: string, reason: string) => Promise<void>;
}

export function TeamMembersPane({ teamName, members, me, canManage, onAdd, onRemove }: TeamMembersPaneProps) {
  const [asking, setAsking] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const close = () => { setAsking(null); setReason(''); };

  async function confirm(userId: string) {
    setBusy(true);
    try { await onRemove(userId, reason.trim()); } finally { setBusy(false); close(); }
  }

  return (
    <Stack gap="sm" data-testid="social-team-members">
      <Inline gap="sm" justify="between">
        <T size="sm" weight="semibold">{`${members.length} ${members.length === 1 ? 'member' : 'members'} of ${teamName}`}</T>
        {canManage && <Button variant="secondary" size="sm" onClick={onAdd} data-testid="social-team-add-people">Add people</Button>}
      </Inline>
      <DataTable data={[...members]} keyField={(m) => m.userId} staticRows="Each row's own buttons act on that person."
        columns={[
          { key: 'name', header: 'Person', render: (m) => <Inline gap="xs"><T size="sm">{m.userId === me ? `${m.displayName} (you)` : m.displayName}</T>
            {m.role === 'owner' && <Chip size="sm">Owner</Chip>}</Inline> },
          { key: 'actions', header: '', render: (m) => {
            if (!teamMemberRemovable(members, me, canManage, m.userId)) return null;
            if (asking !== m.userId) {
              return <Inline gap="xs" justify="end">
                <Button variant="ghost" size="sm" onClick={() => { setAsking(m.userId); setReason(''); }}
                  data-testid={`social-team-member-remove-${m.userId}`}>Remove</Button>
              </Inline>;
            }
            return <Inline gap="xs" justify="end" role="group" aria-label={`Remove ${m.displayName} from ${teamName}?`} data-action-kind="delete"
              data-testid={`social-team-member-confirm-${m.userId}`}>
              <T size="sm">{`Remove ${m.displayName} from ${teamName}?`}</T>
              <Input size="sm" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (optional)" maxLength={500}
                aria-label="Reason (optional)" data-testid={`social-team-member-reason-${m.userId}`} />
              <Button variant="danger-solid" size="sm" disabled={busy} onClick={() => void confirm(m.userId)}
                data-testid={`social-team-member-confirm-remove-${m.userId}`}>Remove</Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={close}>Keep</Button>
            </Inline>;
          } },
        ]}
        emptyMessage="Nobody is on this team." />
    </Stack>
  );
}
