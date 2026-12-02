// /access/configuration — durations, steward rules and sensitive items
// (docs/access-tenant-design.md A4, A6; §6). access-admin only (rail, palette
// and route agree). Read from GET /api/access/configuration. The durations on
// offer and who stewards each kind of item are fixed by decisions A4 / A6 and
// shown as facts; each catalog item's default duration and sensitive flag are
// stored settings an access admin (ManageAccessPolicy) edits here and saves
// with PUT /api/access/configuration. A sensitive item adds the access-admin
// step to requests submitted after the save; requests already open keep the
// chain computed when they were submitted.
//
// Ledger AC-1: every save is in the audit trail with the settings before and
// after. A change that makes a sensitive item not sensitive, or gives it a
// standing default, is not saved: it waits, with its reason, for a second
// access admin, who approves or rejects it in place on this page.
//
// Ledger AC-2 (audit PA-9): the catalog can change. "Add item" opens a section
// in the page (workspace, then that workspace's roles the catalog does not hold
// yet, duration, sensitive); a sensitive or standing add waits for a second
// access admin like any held change. Retire is reason-then-confirm in the row; a
// retired item shows who retired it, when and why, and Restore. No modal.

import {
  Button,
  CheckIcon,
  Chip,
  ConfirmButton,
  DataTable,
  FormField,
  Inline,
  KeyValue,
  LoadingState,
  PageFrame,
  PageSection,
  Select,
  Stack,
  Switch,
  T,
  Textarea,
  type DataTableColumn,
} from '@connorhoehn/ui-components/shared';
import { useState } from 'react';
import { useFlushTrailItems } from '../../components/shell/FlushPage';
import { UnavailableNotice } from '../../components/UnavailableNotice';
import { useFetch } from '../../hooks/useFetch';
import { useCapabilities } from '../../lib/capabilities';
import { toastError, toastSuccess } from '../../lib/toastStore';
import { writeJson } from '../../lib/writeJson';
import { relativeTime } from '../../lib/relativeTime';
import { ACCESS_API, DURATION_LABELS, KIND_LABELS, STEWARD_LABELS, TENANT_LABELS, configurationPatch, roleLabel, loosensSensitive, type AccessConfiguration, type AccessDuration, type AccessTenant, type ConfigurationEdits as Edits } from '../../lib/accessRequests';
import { ACCESS_SURFACES } from './accessSurfaces';

type ConfigItem = AccessConfiguration['items'][number];

function stewardLine(s: AccessConfiguration['stewards'][number]): { label: string; value: string } {
  if (s.scope === 'initiative-membership') return { label: 'Initiatives', value: 'The initiative’s owner' };
  if (s.scope === 'sensitive') return { label: 'Sensitive items', value: 'An access admin, as a final step' };
  if (s.scope === 'capability') {
    const tenant = TENANT_LABELS[s.tenant as AccessTenant] ?? s.tenant ?? '';
    return { label: `${tenant} capabilities`, value: `The budget owner: holders of ${s.role} in ${tenant}` };
  }
  const tenant = TENANT_LABELS[s.tenant as AccessTenant] ?? s.tenant ?? '';
  return { label: `${tenant} roles`, value: `Holders of ${s.role} in ${tenant}` };
}

export default function ConfigurationPage() {
  const { can, ready } = useCapabilities();
  const mayEdit = ready && can('ManageAccessPolicy');
  const { data, error, isLoading, refresh } = useFetch<AccessConfiguration>(`${ACCESS_API}/configuration`);
  const [edits, setEdits] = useState<Edits>({});
  const [busy, setBusy] = useState(false);
  const page = ACCESS_SURFACES.configuration;
  const trail = useFlushTrailItems();
  const items = data?.items ?? [];
  const patch = configurationPatch(items, edits);
  const value = <K extends 'defaultDuration' | 'sensitive'>(i: ConfigItem, k: K): ConfigItem[K] => (edits[i.id]?.[k] ?? i[k]) as ConfigItem[K];
  const edit = (id: string, change: Edits[string]) => setEdits((e) => ({ ...e, [id]: { ...e[id], ...change } }));
  const [reason, setReason] = useState('');
  const [decideReason, setDecideReason] = useState<Record<string, string>>({});
  // The changes a second access admin must approve (the server's rule, mirrored so the reason field shows before Save).
  const held = patch.items.filter((p) => { const row = items.find((i) => i.id === p.id); return !!row && loosensSensitive(row, p); });
  const reasonMin = 20;
  const pending = items.filter((i) => i.pendingChange);
  // Ledger AC-2 (PA-9): the add section and the row being retired.
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState<{ tenant: AccessTenant | ''; role: string; defaultDuration: AccessDuration; sensitive: boolean; reason: string }>({ tenant: '', role: '', defaultDuration: '30d', sensitive: false, reason: '' });
  const [retiring, setRetiring] = useState<{ id: string; reason: string } | null>(null);
  const addable = data?.addable ?? {};
  const addHeld = draft.sensitive || draft.defaultDuration === 'standing';
  const addReady = !!draft.tenant && !!draft.role && (!addHeld || draft.reason.trim().length >= reasonMin);
  const closeAdd = () => { setAdding(false); setDraft({ tenant: '', role: '', defaultDuration: '30d', sensitive: false, reason: '' }); };

  async function addItem() {
    setBusy(true);
    const res = await writeJson<AccessConfiguration & { added?: string; proposed?: string }>(`${ACCESS_API}/configuration/items`, 'POST', {
      tenant: draft.tenant, role: draft.role, defaultDuration: draft.defaultDuration, sensitive: draft.sensitive, ...(addHeld ? { reason: draft.reason.trim() } : {}),
    });
    setBusy(false);
    const title = `${roleLabel(draft.role)} in ${TENANT_LABELS[draft.tenant as AccessTenant] ?? draft.tenant}`;
    if (res.ok) {
      toastSuccess(null, res.data?.proposed ? 'Item sent for approval' : 'Item added',
        res.data?.proposed ? `${title} waits for a second access admin before anyone can request it.` : `${title} can be requested now.`);
      closeAdd(); refresh();
    } else toastError(null, 'Could not add the item', res.error ?? undefined);
  }

  async function setRetired(i: ConfigItem, retire: boolean) {
    setBusy(true);
    const res = await writeJson<AccessConfiguration>(`${ACCESS_API}/configuration/items/${encodeURIComponent(i.id)}/${retire ? 'retire' : 'restore'}`, 'POST', retire ? { reason: retiring?.reason.trim() ?? '' } : {});
    setBusy(false);
    if (res.ok) {
      toastSuccess(null, retire ? 'Item retired' : 'Item restored', retire ? `${i.title} takes no new requests; grants already made stay until they expire or are revoked.` : `${i.title} can be requested again.`);
      setRetiring(null); refresh();
    } else toastError(null, retire ? 'Could not retire the item' : 'Could not restore the item', res.error ?? undefined);
  }

  async function save() {
    setBusy(true);
    const res = await writeJson<AccessConfiguration & { saved: string[]; proposed: string[] }>(`${ACCESS_API}/configuration`, 'PUT', held.length ? { ...patch, reason: reason.trim() } : patch);
    setBusy(false);
    if (res.ok) {
      const saved = res.data?.saved.length ?? patch.items.length - held.length;
      const proposed = res.data?.proposed.length ?? held.length;
      toastSuccess(null, saved ? 'Configuration saved' : 'Change sent for approval',
        [saved ? `${saved} catalog item${saved === 1 ? '' : 's'} updated; open requests keep their chain.` : '', proposed ? `${proposed} change${proposed === 1 ? '' : 's'} wait${proposed === 1 ? 's' : ''} for a second access admin.` : ''].filter(Boolean).join(' '));
      setEdits({}); setReason(''); refresh();
    } else toastError(null, 'Could not save the configuration', res.error ?? undefined);
  }

  async function decidePending(id: string, decision: 'approve' | 'reject') {
    setBusy(true);
    const why = decideReason[id]?.trim();
    const res = await writeJson<AccessConfiguration>(`${ACCESS_API}/configuration/items/${encodeURIComponent(id)}/decide`, 'POST', { decision, ...(why ? { reason: why } : {}) });
    setBusy(false);
    if (res.ok) { toastSuccess(null, decision === 'approve' ? 'Change approved' : 'Change rejected', decision === 'approve' ? 'It applies to requests submitted from now on.' : 'The item keeps its settings.'); setDecideReason((r) => ({ ...r, [id]: '' })); refresh(); }
    else toastError(null, decision === 'approve' ? 'Could not approve the change' : 'Could not reject the change', res.error ?? undefined);
  }

  const settingsLabel = (c: { defaultDuration?: AccessDuration; sensitive?: boolean }, row: ConfigItem): string =>
    `${DURATION_LABELS[c.defaultDuration ?? row.defaultDuration]}, ${(c.sensitive ?? row.sensitive) ? 'sensitive' : 'not sensitive'}`;
  const pendingColumns: DataTableColumn<ConfigItem>[] = [
    { key: 'title', header: 'Item', render: (i) => <T size="sm" title={i.title} className="block max-w-[16rem] truncate">{i.title}</T> },
    { key: 'change', header: 'Change', render: (i) => <T size="sm">{i.pendingChange!.added ? `New item: ${settingsLabel({}, i)}` : `${settingsLabel({}, i)} → ${settingsLabel(i.pendingChange!, i)}`}</T> },
    { key: 'proposedBy', header: 'Proposed by', render: (i) => <T size="sm">{`${i.pendingChange!.proposedBy?.displayName ?? 'Someone'} · ${relativeTime(i.pendingChange!.proposedAt)}`}</T> },
    { key: 'reason', header: 'Reason', render: (i) => <T as="p" size="sm" wrap className="m-0 block max-w-[20rem] whitespace-normal break-words">{i.pendingChange!.reason}</T> },
    {
      key: 'decide', header: 'Decision', width: '300px',
      render: (i) => i.pendingChange!.can.decide ? (
        <Stack gap="xs">
          <FormField label="Your reason" hint="Needed to reject; recorded in the trail.">
            {(wiring) => <Textarea {...wiring} rows={1} value={decideReason[i.id] ?? ''} disabled={busy} onChange={(e) => setDecideReason((r) => ({ ...r, [i.id]: e.target.value }))} data-testid={`access-config-pending-reason-${i.id}`} />}
          </FormField>
          <Inline gap="xs">
            <ConfirmButton label="Approve" question={i.pendingChange!.added ? `Add ${i.title} to the catalog?` : `Apply this change to ${i.title}?`} confirmLabel="Approve" cancelLabel="Not yet" actionKind="approve" busy={busy}
              onConfirm={() => decidePending(i.id, 'approve')} data-testid={`access-config-pending-approve-${i.id}`} />
            <ConfirmButton label="Reject" question={`Reject the change to ${i.title}?`} confirmLabel="Reject" cancelLabel="Not yet" tone="destructive" actionKind="reject" busy={busy}
              disabled={!decideReason[i.id]?.trim()} onConfirm={() => decidePending(i.id, 'reject')} data-testid={`access-config-pending-reject-${i.id}`} />
          </Inline>
        </Stack>
      ) : <T size="xs" tone="secondary">{mayEdit ? 'Another access admin decides it' : 'Waiting for an access admin'}</T>,
    },
  ];

  const columns: DataTableColumn<ConfigItem>[] = [
    { key: 'title', header: 'Item', render: (i) => <T size="sm" title={i.title} className="block max-w-[18rem] truncate">{i.title}</T> },
    { key: 'kind', header: 'Kind', render: (i) => KIND_LABELS[i.kind] },
    { key: 'tenant', header: 'Workspace', width: '120px', render: (i) => TENANT_LABELS[i.tenant] ?? i.tenant },
    { key: 'steward', header: 'Steward', render: (i) => STEWARD_LABELS[i.stewardRule].replace(/^the /, '').replace(/^./, (c) => c.toUpperCase()) },
    {
      key: 'defaultDuration', header: 'Default duration', width: '168px',
      render: (i) => mayEdit
        ? <Select size="sm" aria-label={`Default duration for ${i.title}`} value={value(i, 'defaultDuration')} disabled={busy || !!i.pendingChange}
            onChange={(e) => edit(i.id, { defaultDuration: e.target.value as AccessDuration })}
            options={(data?.durations.offered ?? []).map((d) => ({ value: d, label: DURATION_LABELS[d] }))} data-testid={`access-config-duration-${i.id}`} />
        : DURATION_LABELS[i.defaultDuration],
    },
    {
      key: 'sensitive', header: 'Sensitive', width: '104px',
      render: (i) => mayEdit
        ? <Switch size="sm" aria-label={`${i.title} is sensitive`} checked={value(i, 'sensitive')} disabled={busy || !!i.pendingChange}
            onChange={(v) => edit(i.id, { sensitive: v })} data-testid={`access-config-sensitive-${i.id}`} />
        : (i.sensitive ? <Chip tone="caution" size="xs">sensitive</Chip> : <T size="xs" tone="tertiary">—</T>),
    },
    {
      key: 'status', header: 'Status', width: '300px',
      render: (i) => i.retired ? (
        <Stack gap="xs" data-testid={`access-config-retired-${i.id}`}>
          <Inline gap="xs" align="center">
            <Chip tone="neutral" size="xs">retired</Chip>
            <T size="xs" tone="secondary">{`${i.retired.by?.displayName ?? 'Someone'} · ${relativeTime(i.retired.at)}`}</T>
          </Inline>
          <T size="xs" className="block max-w-[18rem]">{i.retired.reason}</T>
          {mayEdit && (
            <ConfirmButton label="Restore" question={`Let people request ${i.title} again?`} confirmLabel="Restore" cancelLabel="Not yet" busy={busy}
              onConfirm={() => setRetired(i, false)} data-testid={`access-config-restore-${i.id}`} />
          )}
        </Stack>
      ) : i.pendingChange?.added ? (
        <T size="xs" tone="secondary">Waiting for a second access admin</T>
      ) : mayEdit && retiring?.id === i.id ? (
        <Stack gap="xs">
          <FormField label="Why retire it" hint="Requesters and the trail read this. Grants already made stay.">
            {(wiring) => <Textarea {...wiring} rows={1} value={retiring.reason} disabled={busy} onChange={(e) => setRetiring({ id: i.id, reason: e.target.value })} data-testid={`access-config-retire-reason-${i.id}`} />}
          </FormField>
          <Inline gap="xs">
            <ConfirmButton label="Retire" question={`Stop new requests for ${i.title}?`} confirmLabel="Retire" cancelLabel="Not yet" tone="destructive" busy={busy}
              disabled={!retiring.reason.trim()} onConfirm={() => setRetired(i, true)} data-testid={`access-config-retire-confirm-${i.id}`} />
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setRetiring(null)} data-testid={`access-config-retire-cancel-${i.id}`}>Cancel</Button>
          </Inline>
        </Stack>
      ) : (
        <Inline gap="xs" align="center">
          <T size="xs" tone="secondary">Takes requests</T>
          {mayEdit && <Button size="sm" variant="ghost" disabled={busy || !!i.pendingChange} onClick={() => setRetiring({ id: i.id, reason: '' })} data-testid={`access-config-retire-${i.id}`}>Retire</Button>}
        </Inline>
      ),
    },
  ];

  return (
    <PageFrame title={page.title} description={page.description} breadcrumbs={trail} data-testid="access-configuration"
        {...(mayEdit ? {
          actions: <Button size="sm" variant="primary" disabled={busy || patch.items.length === 0 || (held.length > 0 && reason.trim().length < reasonMin)} onClick={() => void save()} data-testid="access-configuration-save"><CheckIcon />Save</Button>,
        } : { badge: <Chip tone="neutral" size="xs">Read-only</Chip> })}>
      {error ? (
        <UnavailableNotice error={error} what="the access configuration" source="Durations, stewards and catalog defaults are read from GET /api/access/configuration" onRetry={refresh} />
      ) : !data ? (
        <LoadingState label={isLoading ? 'Loading configuration…' : 'Loading…'} />
      ) : (
        <Stack gap="lg" data-testid="access-configuration-form">
          {pending.length > 0 && (
            <PageSection size="sm" title="Waiting for a second access admin" description="These add a sensitive or standing item to the catalog, take an access-admin step off future requests, or let them run without an end. They apply only when another access admin approves." data-testid="access-config-pending">
              <DataTable narrow data-testid="access-config-pending-table" data={pending} columns={pendingColumns} keyField={(i) => i.id}
                staticRows="Each waiting change is decided in its row; it has no page of its own." />
            </PageSection>
          )}
          {mayEdit && adding && (
            <PageSection size="sm" title="Add a catalog item" data-testid="access-config-add"
              description="A role its workspace already defines and the catalog does not offer yet. A sensitive item adds an access-admin step to its requests; a sensitive or standing item waits for a second access admin before anyone can request it.">
              <Stack gap="sm">
                <Inline gap="sm" align="start" wrap>
                  <FormField label="Workspace" required>
                    {(wiring) => <Select {...wiring} size="sm" value={draft.tenant} disabled={busy}
                      onChange={(e) => setDraft((d) => ({ ...d, tenant: e.target.value as AccessTenant, role: '' }))}
                      options={[{ value: '', label: 'Choose a workspace' }, ...(Object.keys(addable) as AccessTenant[]).map((t) => ({ value: t, label: `${TENANT_LABELS[t] ?? t}${addable[t]!.length ? '' : ' (all roles offered)'}`, disabled: addable[t]!.length === 0 }))]}
                      data-testid="access-config-add-tenant" />}
                  </FormField>
                  <FormField label="Role" required>
                    {(wiring) => <Select {...wiring} size="sm" value={draft.role} disabled={busy || !draft.tenant}
                      onChange={(e) => setDraft((d) => ({ ...d, role: e.target.value }))}
                      options={[{ value: '', label: 'Choose a role' }, ...(draft.tenant ? addable[draft.tenant] ?? [] : []).map((r) => ({ value: r, label: roleLabel(r) }))]}
                      data-testid="access-config-add-role" />}
                  </FormField>
                  <FormField label="Default duration">
                    {(wiring) => <Select {...wiring} size="sm" value={draft.defaultDuration} disabled={busy}
                      onChange={(e) => setDraft((d) => ({ ...d, defaultDuration: e.target.value as AccessDuration }))}
                      options={data.durations.offered.map((d) => ({ value: d, label: DURATION_LABELS[d] }))} data-testid="access-config-add-duration" />}
                  </FormField>
                  <FormField label="Sensitive">
                    {() => <Switch size="sm" aria-label="The new item is sensitive" checked={draft.sensitive} disabled={busy} onChange={(v) => setDraft((d) => ({ ...d, sensitive: v }))} data-testid="access-config-add-sensitive" />}
                  </FormField>
                </Inline>
                {addHeld && (
                  <FormField label="Why add it" required hint={`A sensitive or standing item waits for a second access admin. At least ${reasonMin} characters; they read it before deciding.`}>
                    {(wiring) => <Textarea {...wiring} rows={2} value={draft.reason} disabled={busy} onChange={(e) => setDraft((d) => ({ ...d, reason: e.target.value }))} data-testid="access-config-add-reason" />}
                  </FormField>
                )}
                <Inline gap="sm">
                  <Button size="sm" variant="primary" disabled={busy || !addReady} onClick={() => void addItem()} data-testid="access-config-add-submit">{addHeld ? 'Send for approval' : 'Add item'}</Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={closeAdd} data-testid="access-config-add-cancel">Cancel</Button>
                </Inline>
              </Stack>
            </PageSection>
          )}
          <PageSection size="sm" title="Catalog items"
            {...(mayEdit && !adding ? { actions: <Button size="sm" variant="secondary" disabled={busy} onClick={() => setAdding(true)} data-testid="access-config-add-open">Add item</Button> } : {})}
            description={mayEdit ? 'Each item’s default duration and whether it is sensitive (adds an access-admin step). Saved changes apply to requests submitted afterwards. A retired item takes no new requests; its grants stay.' : 'Each item’s default duration and whether it is sensitive. Only an access admin changes them.'}>
            <DataTable narrow data-testid="access-config-items" data={items} columns={columns} keyField={(i) => i.id} emptyMessage="The catalog offers no items."
              staticRows="Each item's settings are edited in its row and saved together below; an item has no page of its own." />
          </PageSection>
          {mayEdit && held.length > 0 && (
            <FormField label="Why this change" required
              hint={`${held.map((h) => items.find((i) => i.id === h.id)?.title ?? h.id).join(', ')}: making a sensitive item standing or not sensitive waits for a second access admin. At least ${reasonMin} characters; they read it before deciding.`}>
              {(wiring) => <Textarea {...wiring} rows={2} value={reason} disabled={busy} onChange={(e) => setReason(e.target.value)} data-testid="access-configuration-reason" />}
            </FormField>
          )}
          {mayEdit && patch.items.length > 0 && (
            <Inline gap="sm" align="center">
              <T size="xs" tone="secondary">{`${patch.items.length} unsaved change${patch.items.length === 1 ? '' : 's'}.`}</T>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => { setEdits({}); setReason(''); }} data-testid="access-configuration-discard">Discard</Button>
            </Inline>
          )}
          <PageSection size="sm" title="Durations" description="Every request is time-bound unless the requester chooses standing access and gives a second reason. Expiry revokes through the same path as provisioning. Set by the product, not edited here.">
            <KeyValue layout="grid" items={[
              { label: 'Offered', value: <T size="sm">{data.durations.offered.map((d) => DURATION_LABELS[d]).join(', ')}</T> },
              { label: 'Standing', value: <T size="sm">{`Needs its own reason of at least ${data.durations.standingReasonMin} characters`}</T> },
            ]} />
          </PageSection>
          <PageSection size="sm" title="Stewards" description="Who approves after the manager, resolved from the directory at decision time. Set by the product, not edited here.">
            <KeyValue layout="grid" items={data.stewards.map((s) => { const l = stewardLine(s); return { label: l.label, value: <T size="sm">{l.value}</T> }; })} />
          </PageSection>
          {data.escalation && (
            <PageSection size="sm" title="Escalation and delegation" description="A step nobody decides in time reaches the next tier of deciders; its own deciders keep the right. Approvers hand their decisions on while away under Settings. The wait is set when the service is deployed.">
              <KeyValue layout="grid" data-testid="access-configuration-escalation" items={[
                { label: 'Time limit', value: <T size="sm">{`${data.escalation.stepSlaHours} hours per step, counted from when it starts waiting`}</T> },
                { label: 'Then', value: <T size="sm">{`The access admins, then after another ${data.escalation.stepSlaHours} hours the platform admins (an access-admin step goes straight to the platform admins)`}</T> },
                ...(data.delegation ? [{ label: 'Delegation', value: <T size="sm">{`Up to ${data.delegation.maxDays} days, to another approver; never on their own requests, and an access-admin step only to an access admin`}</T> }] : []),
              ]} />
            </PageSection>
          )}
        </Stack>
      )}
    </PageFrame>
  );
}
