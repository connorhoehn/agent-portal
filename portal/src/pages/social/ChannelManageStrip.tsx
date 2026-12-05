// Managing a channel in place, under its header (ledger S-2, audit CM-7): its
// owner or a Social admin renames it, edits its description, archives it with a
// reason, or restores an archived one. No dialog: the name and description edit
// where they sit, and Archive asks its question in the same spot once a reason
// is written. A channel is never deleted.

import {
  Button, ConfirmButton, EditableHeading, FormField, Inline, InlineAlert, Stack, Textarea,
} from '@connorhoehn/ui-components/shared';
import { InlineEditableText } from '@connorhoehn/ui-components';
import { useState } from 'react';
import { writeJson } from '../../lib/writeJson';
import { channelLabel, type SocialChannel } from './socialChat';

/** The server's limit on a channel description (middleware routes/social.ts DESCRIPTION_MAX). */
const DESCRIPTION_MAX = 280;

export interface ChannelManageStripProps {
  channel: SocialChannel;
  /** `/api/social` or the plane's base. */
  api: string;
  /** Who archived it, by name. */
  nameOf: (userId: string) => string;
  /** The edit fields are open (the header menu's "Edit channel"). */
  editing: boolean;
  onDone: () => void;
  /** After any change the server took: refetch the channel list. */
  onChanged: () => void;
}

export function ChannelManageStrip({ channel, api, nameOf, editing, onDone, onChanged }: ChannelManageStripProps) {
  const [problem, setProblem] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const base = `${api}/channels/${encodeURIComponent(channel.slug)}`;

  async function send(path: string, method: 'PATCH' | 'POST', body?: Record<string, unknown>): Promise<boolean> {
    setProblem(null);
    const res = await writeJson<{ channel: SocialChannel }>(`${base}${path}`, method, body);
    if (!res.ok) { setProblem(res.error ?? 'The channel could not be changed.'); return false; }
    onChanged();
    return true;
  }

  if (channel.archivedAt) {
    return (
      <Stack gap="xs" data-testid="social-channel-archived">
        <InlineAlert tone="info">
          {/* Who and why only: the composer says it is read-only (socialChat.ts ARCHIVED_READ_ONLY), so the sentence appears once (ledger S-2). */}
          {`Archived by ${nameOf(channel.archivedBy ?? '')}${channel.archiveReason ? `: ${channel.archiveReason}` : ''}.`}
        </InlineAlert>
        {channel.mayManage && (
          <Inline gap="sm">
            <ConfirmButton label="Restore channel" question={`Restore ${channelLabel(channel)} so people can post again?`} confirmLabel="Restore" cancelLabel="Keep archived"
              size="sm" onConfirm={() => send('/restore', 'POST')} data-testid="social-channel-restore" />
          </Inline>
        )}
        {problem && <InlineAlert tone="error" onDismiss={() => setProblem(null)}>{problem}</InlineAlert>}
      </Stack>
    );
  }
  if (!editing || !channel.mayManage) return null;
  return (
    <Stack gap="sm" data-testid="social-channel-manage">
      <EditableHeading as="span" value={channel.name} editLabel="Rename channel"
        onCommit={(next) => { if (next.trim() && next.trim() !== channel.name) void send('', 'PATCH', { name: next.trim() }); }}
        data-testid="social-channel-rename" />
      {/* The description is body text, not a second heading (ledger S-2); it may be cleared. */}
      <InlineEditableText label="Channel description" tone="muted" multiline rows={2} maxLength={DESCRIPTION_MAX}
        value={channel.description ?? ''} placeholder="Add a description"
        onCommit={(next) => { if (next.trim() !== (channel.description ?? '')) void send('', 'PATCH', { description: next.trim() }); }}
        data-testid="social-channel-describe" />
      <FormField label="Archive this channel" hint="Archived, it is read-only and moves to the Archived group; its members can still read it, and it can be restored. Say why.">
        {(wiring) => <Textarea {...wiring} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} data-testid="social-channel-archive-reason" />}
      </FormField>
      <Inline gap="sm">
        <ConfirmButton label="Archive channel" question={`Archive ${channelLabel(channel)}? Nobody can post in it until it is restored.`} confirmLabel="Archive" cancelLabel="Keep it"
          tone="destructive" size="sm" disabled={reason.trim().length < 3}
          onConfirm={async () => { if (await send('/archive', 'POST', { reason: reason.trim() })) { setReason(''); onDone(); } }}
          data-testid="social-channel-archive" />
        <Button variant="ghost" size="sm" onClick={onDone} data-testid="social-channel-manage-done">Done</Button>
      </Inline>
      {problem && <InlineAlert tone="error" onDismiss={() => setProblem(null)}>{problem}</InlineAlert>}
    </Stack>
  );
}
