// /social/configuration — how this workspace is set up
//
// Its first setting (S-2, CM-9): who may create a channel, changed in place
// by a community admin and enforced on the server. What else it shows is real — who holds which role here
// (`GET /api/social/summary`, counted from the identity store), what each role
// may do, and where each surface's data lives (the `source` each
// `/api/social/*` read reports: platform-api, or dev:mock's fixtures).
// ManageSocialConfig — community-admin only — is what editing will need.
//
// The capability table is one full-width DataTable: a row per capability, a
// column per role. The caller's own column is the session's capabilities (the
// same Cedar answer every control on these pages reads). The other roles'
// columns come from the role registry (`GET /api/identity/roles?tenant=social`,
// derived from the enforced Cedar seed files — there is no second list here),
// which only a holder of ManageUsers / ViewIdentityAdmin may read; anyone else
// sees their own column and a line saying who can see the rest.

import { useMemo, useState } from 'react';
import {
  Chip, DataTable, EmptyState, ErrorState, Inline, InlineAlert, KeyValue, LoadingState, PageHeader, PageSection, SegmentedControl, Stack, T,
  type DataTableColumn,
} from '@connorhoehn/ui-components/shared';
import { useFetch } from '../../hooks/useFetch';
import { writeJson } from '../../lib/writeJson';
import { useSession } from '../../lib/auth';
import { useCapabilities, type Action } from '../../lib/capabilities';
import { roleLabel, type SocialSource } from './socialPlatform';

interface Summary { tenant: string; members: { total: number; byRole: Record<string, number> } }

/** One moderation act (`GET /api/social/moderation`, Social admins): never a removed message's text. */
type ModerationKind = 'message-removed' | 'team-member-removed' | 'setting-changed' | 'recording-shared' | 'recording-share-revoked';
interface Removal { id: string; kind?: ModerationKind; where: string; subjectName: string; moderatorName: string; removedAt: string; reason: string }
const KIND_LABEL: Record<ModerationKind, string> = {
  'message-removed': 'Removed a message', 'team-member-removed': 'Removed from the team', 'setting-changed': 'Changed a setting',
  'recording-shared': 'Shared a recording', 'recording-share-revoked': 'Revoked a recording link',
};
const REMOVAL_COLUMNS: DataTableColumn<Removal>[] = [
  { key: 'removedAt', header: 'When', width: '180px', render: (r) => new Date(r.removedAt).toLocaleString() },
  { key: 'kind', header: 'What', width: '180px', render: (r) => KIND_LABEL[r.kind ?? 'message-removed'] },
  // The channel by its current name, the team by its name (S-2).
  { key: 'where', header: 'Where', width: '160px' },
  { key: 'subjectName', header: 'Whose / what', width: '200px' },
  { key: 'moderatorName', header: 'By', width: '160px' },
  { key: 'reason', header: 'Reason', render: (r) => r.reason || '—' },
];

/** Social's settings (`GET /api/social/settings`; S-2, CM-9). The first: who may create a channel. */
interface Settings { channelCreation: 'moderators' | 'admins'; updatedByName: string | null; updatedAt: string | null }
const CREATION_OPTIONS = [
  { value: 'moderators', label: 'Moderators and admins' },
  { value: 'admins', label: 'Community admins only' },
];

/** Changed in place by a community admin; everyone else reads it. The server refuses anyone else (403). */
function WorkspaceSettings({ mayConfigure, onChanged }: { mayConfigure: boolean; onChanged: () => void }) {
  const settings = useFetch<{ settings: Settings }>('/api/social/settings');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const current = settings.data?.settings;
  async function change(value: string) {
    if (!current || value === current.channelCreation) return;
    setBusy(true); setProblem(null);
    const res = await writeJson('/api/social/settings', 'PATCH', { channelCreation: value });
    setBusy(false);
    if (!res.ok) { setProblem(res.error ?? 'The setting was not changed.'); return; }
    settings.refresh(); onChanged();
  }
  return (
    <PageSection size="sm" title="Settings" data-testid="social-configuration-settings">
      {settings.isLoading && !current ? <LoadingState label="Loading the settings…" /> : settings.error && !current ? (
        <ErrorState title="The settings could not be loaded" description={settings.error} actionLabel="Try again" onAction={settings.refresh} />
      ) : current ? (
        <Stack gap="xs">
          <Inline gap="md" justify="between" wrap>
            <Stack gap="none">
              <T size="sm" weight="medium" id="social-setting-channel-creation">Who can create channels</T>
              <T size="sm" tone="secondary">
                {current.channelCreation === 'admins'
                  ? 'Only community admins start new channels; moderators ask one.'
                  : 'Moderators and community admins start new channels.'}
                {current.updatedByName && current.updatedAt ? ` Last changed by ${current.updatedByName}, ${new Date(current.updatedAt).toLocaleString()}.` : ''}
              </T>
            </Stack>
            <Stack gap="none" data-testid="social-setting-channel-creation" data-value={current.channelCreation}>
              <SegmentedControl size="sm" options={CREATION_OPTIONS} value={current.channelCreation} onChange={(v) => void change(v)}
                disabled={!mayConfigure || busy} aria-labelledby="social-setting-channel-creation" />
            </Stack>
          </Inline>
          {problem && <InlineAlert tone="error" onDismiss={() => setProblem(null)}>{problem}</InlineAlert>}
        </Stack>
      ) : null}
    </PageSection>
  );
}

/** The moderation log (ledger S-2, audit CM-25): each message a moderator removed, newest first. */
function ModerationLog({ version }: { version: number }) {
  const log = useFetch<{ removals: Removal[] }>(`/api/social/moderation${version ? `?v=${version}` : ''}`);
  return (
    <PageSection size="sm" title="Moderation" count={log.data?.removals.length} data-testid="social-configuration-moderation">
      {log.isLoading && !log.data ? <LoadingState label="Loading the moderation log…" /> : log.error && !log.data ? (
        <ErrorState title="The moderation log could not be loaded" description={log.error} actionLabel="Try again" onAction={log.refresh} />
      ) : (
        <DataTable data={log.data?.removals ?? []} columns={REMOVAL_COLUMNS} keyField={(r) => r.id} data-testid="social-moderation-log"
          aria-label="Moderation log" emptyMessage="Nothing has been moderated. A removed message, a person removed from a team and a changed setting are listed here with who, when and why." />
      )}
    </PageSection>
  );
}
interface RoleDefinition { id: string; tenant: string | null; capabilities: string[] }

const ACTIONS: Array<{ action: Action; label: string }> = [
  { action: 'ViewSocial', label: 'Read channels, rooms, teams and recordings' },
  { action: 'PostMessage', label: 'Post in channels and direct messages' },
  { action: 'StartCall', label: 'Start and join calls' },
  { action: 'ManageChannels', label: 'Create channels and rooms' },
  { action: 'ManageTeams', label: 'Create teams and change who is on them' },
  { action: 'ManageRecordings', label: 'Share and delete recordings' },
  { action: 'ManageSocialConfig', label: 'Change this workspace\'s configuration' },
];
/** The social tenant's roles in rank order, then the cross-tenant admin. */
const ROLE_ORDER = ['participant', 'moderator', 'community-admin', 'admin'];

const SOURCE_LABEL: Record<SocialSource, string> = { platform: 'platform-api', mock: 'demo data' };

function Source({ url }: { url: string }) {
  const { data, error } = useFetch<{ source: SocialSource }>(url);
  if (error) return <Chip tone="danger" size="xs">unreachable</Chip>;
  if (!data) return <Chip tone="neutral" size="xs">…</Chip>;
  return <Chip tone={data.source === 'platform' ? 'success' : 'info'} size="xs">{SOURCE_LABEL[data.source] ?? data.source}</Chip>;
}

const answer = (yes: boolean | null) => (yes === null
  ? <Chip tone="neutral" size="xs">…</Chip>
  : <Chip tone={yes ? 'success' : 'neutral'} size="xs">{yes ? 'Yes' : 'No'}</Chip>);

export default function ConfigurationPage() {
  const { can, ready } = useCapabilities();
  const role = useSession().session?.role ?? null;
  const mayConfigure = ready && can('ManageSocialConfig');
  const mayReadRoles = ready && (can('ManageUsers') || can('ViewIdentityAdmin'));
  const summary = useFetch<Summary>('/api/social/summary');
  const [logVersion, setLogVersion] = useState(0);
  const registry = useFetch<RoleDefinition[]>(mayReadRoles ? '/api/identity/roles?tenant=social' : null);

  // Columns: every social role (plus admin) when the registry is readable, else the caller's own.
  const roles = useMemo(() => {
    const known = (registry.data ?? []).filter((r) => r.tenant === 'social' || r.id === 'admin');
    const ids = known.length ? known.map((r) => r.id) : role ? [role] : [];
    return ids.sort((a, b) => (ROLE_ORDER.indexOf(a) + 1 || 99) - (ROLE_ORDER.indexOf(b) + 1 || 99))
      .map((id) => ({ id, caps: id === role ? null : new Set(known.find((r) => r.id === id)?.capabilities ?? []) }));
  }, [registry.data, role]);

  type Row = { action: Action; label: string };
  const columns: DataTableColumn<Row>[] = [
    { key: 'label', header: 'Capability' },
    ...roles.map(({ id, caps }): DataTableColumn<Row> => ({
      key: `role:${id}`,
      header: id === role ? `${roleLabel(id)} (you)` : roleLabel(id),
      width: '160px',
      align: 'center',
      // Your own column is the session's answer; another role's is its Cedar seed ('*' is admin's blanket permit).
      render: (r) => answer(caps === null ? (ready ? can(r.action) : null) : caps.has('*') || caps.has(r.action)),
    })),
  ];

  return (
    <Stack gap="lg" data-testid="social-configuration-page">
      <PageHeader title="Configuration" description="How this workspace is set up: who is in it, what each role may do, and where its data lives." />
      {!mayConfigure && (
        <InlineAlert tone="info" data-testid="social-configuration-readonly">
          Only a community admin can change this workspace's settings. You can see how it is set up.
        </InlineAlert>
      )}
      <WorkspaceSettings mayConfigure={mayConfigure} onChanged={() => setLogVersion((n) => n + 1)} />
      {summary.isLoading && !summary.data ? <LoadingState label="Loading the workspace…" /> : summary.error && !summary.data ? (
        <ErrorState title="The workspace could not be loaded" description={summary.error} actionLabel="Try again" onAction={summary.refresh} />
      ) : !summary.data || summary.data.members.total === 0 ? (
        <EmptyState align="start" testId="social-empty-configuration" title="Nobody holds a role here yet" description="An admin grants roles in this workspace from Identity." />
      ) : (
        <>
          <PageSection size="sm" title="What each role can do" data-testid="social-configuration-abilities">
            <Stack gap="sm">
              <DataTable data={ACTIONS} columns={columns} keyField={(r) => r.action} data-testid="social-configuration-matrix"
                staticRows="A permission matrix: each row is an action and each cell is the decision; there is no record behind a row." />
              {!mayReadRoles && (
                <InlineAlert tone="info" data-testid="social-configuration-own-column">
                  This is what your role may do. The other roles' permissions are shown to people who manage this workspace's users.
                </InlineAlert>
              )}
            </Stack>
          </PageSection>
          {mayConfigure && <ModerationLog version={logVersion} />}
          <PageSection size="sm" title="People" count={summary.data.members.total} data-testid="social-configuration-people">
            <Inline gap="sm" wrap>
              {Object.entries(summary.data.members.byRole)
                .sort(([a], [b]) => (ROLE_ORDER.indexOf(a) + 1 || 99) - (ROLE_ORDER.indexOf(b) + 1 || 99))
                .map(([r, n]) => <Chip key={r} tone={r === role ? 'info' : 'neutral'} size="sm">{roleLabel(r)} · {n} {n === 1 ? 'person' : 'people'}</Chip>)}
            </Inline>
          </PageSection>
          <PageSection size="sm" title="Where the data lives" data-testid="social-configuration-sources">
            <KeyValue items={[
              { label: 'Rooms', value: <Source url="/api/social/rooms" /> },
              { label: 'Teams', value: <Source url="/api/social/teams" /> },
              { label: 'Recordings', value: <Source url="/api/social/recordings" /> },
              { label: 'Call log', value: <Source url="/api/social/calls" /> },
            ]} />
          </PageSection>
        </>
      )}
    </Stack>
  );
}
