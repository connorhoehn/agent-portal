// Step 3 of the Submissions wizard: each linked evidence URL. AT-6 (AS-31):
// Fetch asks the server to read the page (never the browser) and keep its
// title, a short extract and the time on the link; a refused or failed fetch
// says why. A link can still be marked fetched by hand, or skipped. Trimmed from the source
// app's FetchLinksStep.tsx: no upload dropzone or reject-reason menu here, just the
// fetched/skipped PATCH the contract calls for.

import { useEffect, useState } from 'react';
import {
  Button, Card, CardHeader, CheckIcon, Chip, CloseIcon, DataTable, DownloadIcon, ExternalLinkIcon, IconButton, InlineAlert, Inline, Stack, T,
} from '@connorhoehn/ui-components/shared';
import type { CommitLinkRow, CommitResponse, LinkStatus } from '../secondaryTypes';
import { collectedLine, linkAddress, linksStepComplete, pendingLinksBanner, submissionLabel } from '../secondaryFormat';
import { useTeams } from '../dashboard/useTeams';
import { lifecycleDate } from '../dashboard/teamLifecycleModel';
import { useCapabilities } from '../../../lib/capabilities';

type CommitResult = CommitResponse['results'][number];
type CommitLink = CommitResult['links'][number];

interface FetchLinksStepProps {
  commit: CommitResponse;
  /** Fires whenever "every link fetched or skipped" flips. The wizard shell's
   * Back and Next are the step's only navigation (AS-32: the step used to draw
   * a second row of its own), and Next is gated by this. */
  onCompletionChange?: (complete: boolean) => void;
  /** On a submission's own page the team and envelope are already its header. */
  hideSubmissionHeader?: boolean;
}

export default function FetchLinksStep({ commit, onCompletionChange, hideSubmissionHeader = false }: FetchLinksStepProps) {
  const { can, ready } = useCapabilities();
  const canManage = ready && can('ManageSubmissions');

  // Local optimistic status per `${envelope_id}::${url}`, seeded from whatever the
  // commit response already recorded (a resumed/re-opened envelope may have some
  // links already resolved).
  const initial = new Map<string, LinkStatus>();
  commit.results.forEach((r) => r.links.forEach((l) => initial.set(`${r.envelope_id}::${l.url}`, l.status)));
  const [statuses, setStatuses] = useState<Map<string, LinkStatus>>(initial);
  const { teams } = useTeams(!hideSubmissionHeader);
  const teamName = (id: string) => teams.find((t) => t.id === id)?.name ?? id;
  const [errors, setErrors] = useState<Map<string, string>>(new Map());
  // AT-6 (AS-31): what the server collected per link, as each fetch answers.
  const [captured, setCaptured] = useState<Map<string, CommitLinkRow>>(new Map());
  const linkOf = (envelopeId: string, link: CommitLinkRow): CommitLinkRow => captured.get(`${envelopeId}::${link.url}`) ?? link;
  const [pending, setPending] = useState<Set<string>>(new Set());

  // Effective per-result link statuses (server-committed status overridden by
  // any optimistic local edit) — the single source both the InlineAlert banner
  // and the wizard's Next gating read from.
  const effectiveResults = commit.results.map((r) => ({
    links: r.links.map((l) => ({ status: statuses.get(`${r.envelope_id}::${l.url}`) ?? l.status })),
  }));
  const complete = linksStepComplete(effectiveResults);
  const unresolved = effectiveResults.reduce((n, r) => n + r.links.filter((l) => l.status === 'pending').length, 0);

  useEffect(() => {
    onCompletionChange?.(complete);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [complete]);

  async function setStatus(teamId: string, envelopeId: string, url: string, dimensionId: string | null, status: LinkStatus) {
    const key = `${envelopeId}::${url}`;
    setPending((prev) => new Set(prev).add(key));
    const prior = statuses.get(key);
    setStatuses((prev) => new Map(prev).set(key, status));
    try {
      const res = await fetch(
        `/api/assessment/submissions/${encodeURIComponent(teamId)}/${encodeURIComponent(envelopeId)}/links`,
        {
          method: 'PATCH',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url, dimension_id: dimensionId, status }),
        },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `Couldn't update this link (HTTP ${res.status}).`);
      }
      setErrors((prev) => {
        if (!prev.has(key)) return prev;
        const next = new Map(prev);
        next.delete(key);
        return next;
      });
    } catch (err) {
      setStatuses((prev) => new Map(prev).set(key, prior ?? 'pending'));
      setErrors((prev) => new Map(prev).set(key, (err as Error).message));
    } finally {
      setPending((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  }

  async function fetchLink(teamId: string, envelopeId: string, url: string) {
    const key = `${envelopeId}::${url}`;
    setPending((prev) => new Set(prev).add(key));
    try {
      const res = await fetch(
        `/api/assessment/submissions/${encodeURIComponent(teamId)}/${encodeURIComponent(envelopeId)}/links/fetch`,
        { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) },
      );
      const body = (await res.json().catch(() => ({}))) as { link?: CommitLinkRow; error?: string };
      if (body.link) {
        const link = body.link;
        setCaptured((prev) => new Map(prev).set(key, link));
        setStatuses((prev) => new Map(prev).set(key, link.status));
      }
      if (!res.ok) throw new Error(body.error ?? `Couldn't fetch this link (HTTP ${res.status}).`);
      setErrors((prev) => { if (!prev.has(key)) return prev; const next = new Map(prev); next.delete(key); return next; });
    } catch (err) {
      setErrors((prev) => new Map(prev).set(key, (err as Error).message));
    } finally {
      setPending((prev) => { const next = new Set(prev); next.delete(key); return next; });
    }
  }

  async function fetchAll() {
    for (const r of commit.results) {
      for (const l of r.links) {
        const status = statuses.get(`${r.envelope_id}::${l.url}`) ?? l.status;
        if (status === 'pending') await fetchLink(r.team_id, r.envelope_id, l.url);
      }
    }
  }

  const allLinks = commit.results.flatMap((r) => r.links.map((l) => ({ ...linkOf(r.envelope_id, l), status: statuses.get(`${r.envelope_id}::${l.url}`) ?? l.status })));

  return (
    <Stack gap="md">
      <Inline gap="sm" align="center" wrap>
        <T size="sm" tone="secondary" wrap data-testid="fetch-links-collected">{collectedLine(allLinks)}</T>
        {canManage && unresolved > 0 && (
          <Button size="sm" variant="secondary" disabled={pending.size > 0} onClick={() => void fetchAll()} data-testid="fetch-links-all">
            {pending.size > 0 ? 'Fetching…' : 'Fetch all links'}
          </Button>
        )}
      </Inline>

      {commit.results.map((result) => (
        <Card key={result.envelope_id} padding="md">
          {!hideSubmissionHeader && <CardHeader title={teamName(result.team_id)} subtitle={submissionLabel(result.envelope_id)} />}
          <DataTable<CommitLink>
            data={result.links}
            keyField={(link) => `${result.envelope_id}::${link.url}`}
            emptyMessage="No evidence links on this submission."
            // One submission's evidence links — small today, bounded
            // regardless of how many a form ends up carrying.
            pageSize={10}
            columns={[
              {
                key: 'link',
                header: 'Link',
                // By address: two links from one answer share a label.
                truncate: true,
                render: (link) => <T size="sm" title={`${link.label}: ${link.url}`}>{linkAddress(link.url)}</T>,
              },
              {
                key: 'dimension',
                header: 'Dimension',
                render: (link) => (link.dimension_id ? <Chip tone="neutral" size="xs">Dim {link.dimension_id}</Chip> : '—'),
              },
              {
                key: 'status',
                header: 'Status',
                render: (link) => {
                  const key = `${result.envelope_id}::${link.url}`;
                  const status = statuses.get(key) ?? link.status;
                  const err = errors.get(key);
                  if (err) return <Chip tone="danger" size="xs" title={err}>{err.length > 40 ? `${err.slice(0, 40)}…` : err}</Chip>;
                  return (
                    <Chip tone={status === 'fetched' ? 'success' : status === 'skipped' ? 'neutral' : 'warning'} size="xs">
                      {status}
                    </Chip>
                  );
                },
              },
            ]}
            rowActions={(link) => {
              const key = `${result.envelope_id}::${link.url}`;
              const status = statuses.get(key) ?? link.status;
              const busy = pending.has(key);
              return (
                <>
                  {canManage && status === 'pending' && (
                    <IconButton
                      size="sm"
                      icon={<DownloadIcon />}
                      aria-label={`Fetch ${linkAddress(link.url)}`}
                      title="Fetch the page on the server and keep what it says"
                      disabled={busy}
                      onClick={() => void fetchLink(result.team_id, result.envelope_id, link.url)}
                    />
                  )}
                  <IconButton
                    size="sm"
                    icon={<ExternalLinkIcon />}
                    aria-label={`Open ${linkAddress(link.url)}`}
                    title="Open the link in a new tab"
                    onClick={() => window.open(link.url, '_blank', 'noopener,noreferrer')}
                  />
                  {canManage && (
                    <>
                      <IconButton
                        size="sm"
                        icon={<CheckIcon />}
                        aria-label={status === 'fetched' ? `Mark ${linkAddress(link.url)} not fetched` : `Mark ${linkAddress(link.url)} fetched`}
                        title={status === 'fetched' ? 'Fetched — click to undo' : 'Mark fetched'}
                        disabled={busy}
                        onClick={() => void setStatus(result.team_id, result.envelope_id, link.url, link.dimension_id, status === 'fetched' ? 'pending' : 'fetched')}
                      />
                      <IconButton
                        size="sm"
                        icon={<CloseIcon />}
                        aria-label={status === 'skipped' ? `Unskip ${linkAddress(link.url)}` : `Skip ${linkAddress(link.url)}`}
                        title={status === 'skipped' ? 'Skipped — click to undo' : 'Skip'}
                        disabled={busy || status === 'fetched'}
                        onClick={() => void setStatus(result.team_id, result.envelope_id, link.url, link.dimension_id, status === 'skipped' ? 'pending' : 'skipped')}
                      />
                    </>
                  )}
                </>
              );
            }}
          />
          <CollectedPages links={result.links.map((l) => linkOf(result.envelope_id, l))} />
        </Card>
      ))}

      {unresolved > 0 && (
        <InlineAlert tone="info">
          {pendingLinksBanner(unresolved)}
        </InlineAlert>
      )}

    </Stack>
  );
}

/** AT-6 (AS-31): each page the server read, with its title, a short extract and when; or why it failed. */
function CollectedPages({ links }: { links: CommitLinkRow[] }) {
  const read = links.filter((l) => l.fetched || l.fetch_error);
  if (read.length === 0) return null;
  return (
    <DataTable<CommitLinkRow>
      narrow
      data-testid="fetch-links-captures"
      data={read}
      keyField={(l) => l.url}
      columns={[
        {
          key: 'page',
          header: 'Page',
          render: (l) => (
            <Inline gap="xs" align="baseline" wrap={false} className="min-w-0">
              <T size="sm" tone="primary" weight="medium" truncate>{l.fetched?.title ?? linkAddress(l.url)}</T>
              <T size="xs" tone="secondary" className="shrink-0">{l.fetched ? `Read ${lifecycleDate(l.fetched.fetched_at)}` : 'Not collected'}</T>
            </Inline>
          ),
        },
        {
          key: 'extract',
          header: 'What it says',
          render: (l) => (l.fetched
            ? <T size="sm" tone="secondary" wrap className="whitespace-normal">{l.fetched.extract}</T>
            : <T size="sm" tone="danger" wrap className="whitespace-normal">{l.fetch_error}</T>),
        },
      ]}
    />
  );
}
