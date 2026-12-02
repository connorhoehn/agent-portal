// A channel's members, under its header (ledger S-2, audit CM-24, CM-36): who is
// in it, and for its owner or a Social admin the way to add a person, remove one
// and hand ownership to another member. Every act that takes something away
// asks in place first (no dialog). Leave lives here too, confirmed in place; the
// channel's only owner hands ownership over before they can leave.

import {
  Button, Chip, ConfirmButton, DataTable, FormField, Inline, InlineAlert, PersonPicker, Stack, T,
} from '@connorhoehn/ui-components/shared';
import { useState } from 'react';
import { useFetch } from '../../hooks/useFetch';
import { writeJson } from '../../lib/writeJson';
import { channelLabel, channelMemberRules, type SocialChannel, type SocialChannelMember, type SocialPeer } from './socialChat';

export interface ChannelMembersPaneProps {
  channel: SocialChannel;
  /** `/api/social` or the plane's base. */
  api: string;
  me: string;
  /** The tenant's people, to add from. */
  people: readonly SocialPeer[];
  onClose: () => void;
  /** After any change the server took: refetch the channel list. */
  onChanged: () => void;
  /** After the caller left. */
  onLeft: () => void;
}

export function ChannelMembersPane({ channel, api, me, people, onClose, onChanged, onLeft }: ChannelMembersPaneProps) {
  const base = `${api}/channels/${encodeURIComponent(channel.slug)}`;
  const detail = useFetch<{ members: SocialChannelMember[] }>(base);
  const [problem, setProblem] = useState<string | null>(null);
  const members = detail.data?.members ?? [];
  const mayManage = !!channel.mayManage && !channel.archivedAt;
  const rules = channelMemberRules(members, me, mayManage);
  const ruleOf = (userId: string) => rules.rows.find((r) => r.userId === userId);
  const label = channelLabel(channel);

  async function send(path: string, method: 'POST' | 'DELETE', body?: Record<string, unknown>): Promise<boolean> {
    setProblem(null);
    const res = await writeJson(`${base}${path}`, method, body);
    if (!res.ok) { setProblem(res.error ?? 'The change was not made.'); return false; }
    detail.refresh();
    onChanged();
    return true;
  }

  const inChannel = new Set(members.map((m) => m.userId));
  return (
    <Stack gap="sm" data-testid="social-channel-members">
      <Inline gap="sm" justify="between">
        <T size="sm" weight="semibold">{`${members.length} ${members.length === 1 ? 'member' : 'members'} of ${label}`}</T>
        <Button variant="ghost" size="sm" onClick={onClose} data-testid="social-channel-members-close">Close</Button>
      </Inline>
      <DataTable data={members} keyField={(m) => m.userId} staticRows="Each row's own buttons act on that person."
        columns={[
          { key: 'name', header: 'Person', render: (m) => <Inline gap="xs"><T size="sm">{m.userId === me ? `${m.displayName} (you)` : m.displayName}</T>
            {m.role === 'owner' && <Chip size="sm">Owner</Chip>}</Inline> },
          { key: 'actions', header: '', render: (m) => {
            const rule = ruleOf(m.userId);
            return <Inline gap="xs" justify="end">
              {rule?.mayMakeOwner && <ConfirmButton label="Make owner" size="sm" variant="ghost"
                question={m.role === 'member' && channel.role === 'owner' ? `Hand ${label} to ${m.displayName}? You stay as a member.` : `Make ${m.displayName} an owner of ${label}?`}
                confirmLabel="Hand over" cancelLabel="Keep" onConfirm={() => send('/owner', 'POST', { userId: m.userId })}
                data-testid={`social-channel-member-owner-${m.userId}`} />}
              {rule?.mayRemove && <ConfirmButton label="Remove" size="sm" variant="ghost" tone="destructive"
                question={`Remove ${m.displayName} from ${label}?${channel.privacy === 'private' ? ' They will no longer be able to read it.' : ''}`}
                confirmLabel="Remove" cancelLabel="Keep" onConfirm={() => send(`/members/${encodeURIComponent(m.userId)}`, 'DELETE')}
                data-testid={`social-channel-member-remove-${m.userId}`} />}
            </Inline>;
          } },
        ]}
        emptyMessage={detail.isLoading ? 'Loading members…' : 'Nobody is in this channel.'} />
      {mayManage && (
        <FormField label="Add a person">
          {(wiring) => <PersonPicker {...wiring} size="sm" value="" placeholder="Find a person to add"
            people={people.filter((p) => !inChannel.has(p.userId)).map((p) => ({ id: p.userId, name: p.displayName }))}
            onChange={(id) => { if (id) void send('/members', 'POST', { userIds: [id] }); }}
            data-testid="social-channel-member-add" />}
        </FormField>
      )}
      <Inline gap="sm">
        <ConfirmButton label={`Leave ${label}`} size="sm" variant="secondary" tone="destructive" disabled={!!rules.leaveBlocked}
          question={`Leave ${label}?${channel.privacy === 'private' ? ' Only a manager can add you back.' : ''}${members.length === 1 ? ' You are its last member, so it will be archived.' : ''}`}
          confirmLabel="Leave" cancelLabel="Stay"
          onConfirm={async () => { if (await send('/leave', 'POST')) onLeft(); }}
          data-testid="social-channel-leave" />
        {rules.leaveBlocked && <T size="sm" tone="secondary">{rules.leaveBlocked}</T>}
      </Inline>
      {problem && <InlineAlert tone="error" onDismiss={() => setProblem(null)}>{problem}</InlineAlert>}
    </Stack>
  );
}
