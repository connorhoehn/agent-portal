// W-7: the asset's workbench — author, try, evaluate, release and watch one
// Agent library asset from its own page. Every change is a click or an edit in
// place; the agent drafts (a new version from the last failures), the person
// applies. Release steps ask the same gate the checklist shows.
import { useState } from 'react';
import { InlineEditableText } from '@connorhoehn/ui-components';
import {
  Button, Chip, CodeBlock, DataTable, DetailSection, DiffViewer, Inline, InlineAlert, InlinePlaceholder, KeyValue, LoadingState, Select, Stack, T, Tabs, WorkflowStepper,
  type DataTableColumn,
} from '@connorhoehn/ui-components/shared';
import { sendJson } from '../../lib/writeJson';
import { useFetch } from '../../hooks/useFetch';
import { relativeTime } from '../../lib/relativeTime';
import type { GateCheck } from './types';

interface Variable { name: string; type: string; source: string; required: boolean; description?: string }
interface Version { version: string; template: string; note: string; author: string; createdAt: string; diff: string | null; live: boolean; wasLive: boolean }
interface Example { id: string; name: string; inputs: Record<string, string>; expected?: string; source: string }
interface Run { id: string; at: string; consumer: string; version: string; inputs: Record<string, string>; output: string; ok: boolean; expected?: string; why?: string; costUsd: number; latencyMs: number }
interface StoryEvent { id: string; at: string; by: string; kind: string; version: string | null; line: string }
interface Workbench {
  working: { template: string; variables: Variable[] };
  draft: { template: string; note: string | null; updatedAt: string; updatedBy: string; diff: string | null; proposedNote: string } | null;
  versions: Version[];
  samples: Record<string, string>;
  examples: Example[];
  evalSet: Array<{ id: string; name: string; source: string; variables: Record<string, string>; expects: string[] }>;
  release: {
    stage: 'draft' | 'saved' | 'candidate' | 'canary' | 'live'; line: string; live: string | null; candidate: string | null;
    canary: { version: string; share: number } | null; newest: string | null; signedOffBy: string[]; signoffRequestedFrom: string[]; rollbackTo: string | null;
  };
  story: StoryEvent[];
  usage: {
    consumers: Array<{ id: string; kind: string; name: string }>;
    recentRuns: Run[];
    week: { runs: number; failed: number; costUsd: number; avgLatencyMs: number | null };
    failuresToLearnFrom: number;
  };
}
interface PlayAnswer { inputs: Record<string, string>; output: string; simulated: boolean; costUsd: number; latencyMs: number; error?: string }
interface CompareRow { inputs: Record<string, string>; left: PlayAnswer; right: PlayAnswer; same: boolean }
interface EvalRunResult { passRate: number | null; passed: number; total: number; version: string; simulated: boolean; results: Array<{ caseId: string; passed: boolean; failures: string[]; output?: string }> }
interface Improve { failures: number; note: string; template: string | null; diff: string | null }

const TABS = [
  { id: 'author', label: 'Author' }, { id: 'try', label: 'Try it' }, { id: 'evals', label: 'Evals' },
  { id: 'release', label: 'Release' }, { id: 'usage', label: 'Usage' },
];
const inputLine = (i: Record<string, string>): string => Object.values(i).find((v) => v.trim())?.split('\n')[0]?.slice(0, 90) ?? '—';
const money = (n: number): string => (n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);

export function AssetWorkbench({ assetId, gate, canAuthor, me, onChanged }: {
  assetId: string;
  /** The release gate's rows for the asset's newest version (GET /api/library/:id). */
  gate: GateCheck[];
  canAuthor: boolean;
  me: string | null;
  onChanged: () => void;
}) {
  const base = `/api/library/${encodeURIComponent(assetId)}`;
  const { data, isLoading, error, refresh } = useFetch<Workbench>(`${base}/workbench`, 0);
  const [tab, setTab] = useState('author');
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [improve, setImprove] = useState<Improve | null>(null);
  const [playInputs, setPlayInputs] = useState<Array<Record<string, string>> | null>(null);
  const [left, setLeft] = useState<string>('');
  const [right, setRight] = useState<string>('draft');
  const [compared, setCompared] = useState<{ left: string; right: string; rows: CompareRow[] } | null>(null);
  const [evalRun, setEvalRun] = useState<EvalRunResult | null>(null);
  const [openVersion, setOpenVersion] = useState<string | null>(null);
  const [noteEdit, setNoteEdit] = useState<string | null>(null);

  async function act<T>(label: string, path: string, method: 'POST' | 'PUT', body?: unknown, after?: (out: T) => void): Promise<void> {
    setBusy(label); setProblem(null); setDone(null);
    try {
      const out = await sendJson<T>(`${base}${path}`, method, body);
      after?.(out);
      refresh(); onChanged();
    } catch (err) { setProblem(err instanceof Error ? err.message : 'That was refused.'); }
    finally { setBusy(null); }
  }

  if (error) return <InlineAlert tone="error">The workbench could not be read: {error}</InlineAlert>;
  if (isLoading || !data) return <LoadingState label="Loading the workbench…" />;

  const wb = data;
  const vars = wb.working.variables;
  const newest = wb.release.newest;
  const versionOptions = [
    ...(wb.draft || !newest ? [{ value: 'draft', label: 'Draft' }] : []),
    ...wb.versions.map((v) => ({ value: v.version, label: `v${v.version}${v.live ? ' (live)' : ''}` })),
  ];
  const leftChoice = left || wb.release.live || wb.versions[0]?.version || 'draft';
  const inputs = playInputs ?? [wb.samples, ...wb.examples.map((e) => e.inputs)].slice(0, 6);

  const runCompare = (rows: Array<Record<string, string>>) => act<{ left: string; right: string; rows: CompareRow[] }>(
    'compare', '/compare', 'POST', { left: leftChoice, right, inputs: rows }, (out) => setCompared(out));
  const tryCase = (variables: Record<string, string>) => { setPlayInputs([variables]); setCompared(null); setTab('try'); };

  // ── Author ──
  const author = (
    <Stack gap="lg">
      <DetailSection first title={wb.draft ? 'Draft' : newest ? `Template (v${newest})` : 'Template'} hint={wb.draft ? `edited by ${wb.draft.updatedBy} ${relativeTime(wb.draft.updatedAt)}` : canAuthor ? 'click the text to edit; a draft opens' : undefined}>
        {canAuthor ? (
          <InlineEditableText multiline rows={12} value={wb.working.template} label="Template" onCommit={(template) => { if (template !== wb.working.template) void act('draft', '/draft', 'PUT', { template }); }} data-testid="asset-template" />
        ) : <CodeBlock code={wb.working.template} language="template" wrap />}
        {wb.draft && (
          <Stack gap="sm" className="mt-3">
            {wb.draft.diff && <DiffViewer diff={wb.draft.diff} />}
            <Inline gap="sm" align="center" wrap>
              <T size="sm" className="text-text-tertiary">What changed:</T>
              {canAuthor
                ? <InlineEditableText value={noteEdit ?? wb.draft.proposedNote} label="What changed" onCommit={setNoteEdit} className="min-w-0 flex-1" />
                : <T size="xs">{wb.draft.proposedNote}</T>}
              {canAuthor && <Button size="sm" variant="primary" disabled={busy === 'save'} onClick={() => act('save', '/versions', 'POST', { note: noteEdit ?? wb.draft?.proposedNote }, () => { setNoteEdit(null); setDone(`Saved as v${Number(newest ?? 0) + 1}.`); })} data-testid="asset-save-version">Save as v{Number(newest ?? 0) + 1}</Button>}
            </Inline>
          </Stack>
        )}
      </DetailSection>

      <DetailSection title="Inputs and sample values" hint={vars.length ? 'variables follow the template: add {{name}} to add one' : undefined}>
        {vars.length === 0 ? <InlinePlaceholder>No inputs: the template runs as written.</InlinePlaceholder> : (
          <DataTable<Variable>
            data={vars} keyField={(v) => v.name} frameless
            columns={[
              { key: 'name', header: 'Input', width: '22%', render: (v) => <T size="sm" className="font-mono">{v.name}</T> },
              { key: 'source', header: 'From', width: '16%', render: (v) => <T size="sm" tone="secondary" title={v.description}>{v.source}{v.required ? '' : ' · optional'}</T> },
              {
                key: 'sample', header: 'Sample value', render: (v) => canAuthor
                  ? <InlineEditableText value={wb.samples[v.name] ?? ''} placeholder="Add a sample" label={`Sample for ${v.name}`} onCommit={(value) => void act('sample', '/draft', 'PUT', { samples: { [v.name]: value } })} />
                  : <T size="sm" tone="secondary">{wb.samples[v.name] || '—'}</T>,
              },
            ]}
          />
        )}
      </DetailSection>

      <DetailSection title="Versions" hint={`${wb.versions.length} saved`}>
        {wb.versions.length === 0 ? <InlinePlaceholder>No version saved yet. Edit the draft, then save it as v1.</InlinePlaceholder> : (
          <>
            <DataTable<Version>
              data={wb.versions} keyField={(v) => v.version} frameless onRowClick={(v) => setOpenVersion(openVersion === v.version ? null : v.version)}
              columns={[
                { key: 'version', header: 'Version', width: '14%', render: (v) => <Inline gap="xs"><T size="sm">v{v.version}</T>{v.live && <Chip tone="success" size="xs">live</Chip>}{!v.live && wb.release.candidate === v.version && <Chip tone="info" size="xs">candidate</Chip>}</Inline> },
                { key: 'note', header: 'What changed', render: (v) => <T size="sm" tone="secondary" className="block truncate" title={v.note}>{v.note}</T> },
                { key: 'author', header: 'By', width: '18%', render: (v) => <T size="sm" tone="secondary">{v.author}</T> },
                { key: 'createdAt', header: 'When', width: '14%', render: (v) => <T size="sm" tone="tertiary">{relativeTime(v.createdAt)}</T> },
              ]}
            />
            {openVersion && (() => {
              const v = wb.versions.find((x) => x.version === openVersion);
              return v ? (v.diff ? <DiffViewer diff={v.diff} className="mt-2" /> : <CodeBlock code={v.template} language="template" wrap className="mt-2" />) : null;
            })()}
          </>
        )}
      </DetailSection>

      {canAuthor && (
        <DetailSection title="Improve from its last failures" hint={wb.usage.failuresToLearnFrom ? `${wb.usage.failuresToLearnFrom} run${wb.usage.failuresToLearnFrom === 1 ? '' : 's'} marked wrong` : undefined}>
          {improve ? (
            <Stack gap="sm">
              <T size="sm">{improve.note}</T>
              {improve.diff && <DiffViewer diff={improve.diff} />}
              <Inline gap="sm">
                {improve.template && <Button size="sm" variant="primary" disabled={busy === 'improve'} onClick={() => act('improve', '/improve/apply', 'POST', undefined, () => { setImprove(null); setDone('The proposal is the draft now. Try it, then save it as a version.'); })}>Make it the draft</Button>}
                <Button size="sm" variant="ghost" onClick={() => setImprove(null)}>Keep it as it is</Button>
              </Inline>
            </Stack>
          ) : (
            <Inline gap="sm" align="center">
              <T size="sm" tone="tertiary">The agent reads failed runs and failed eval cases and drafts the next version; nothing changes until you apply it.</T>
              <Button size="sm" disabled={busy === 'propose'} onClick={() => act<Improve>('propose', '/improve/proposal', 'POST', undefined, setImprove)} data-testid="asset-improve">Propose the next version</Button>
            </Inline>
          )}
        </DetailSection>
      )}
    </Stack>
  );

  // ── Try it ──
  const exampleFor = (i: Record<string, string>) => wb.examples.find((e) => JSON.stringify(e.inputs) === JSON.stringify(i));
  const tryIt = (
    <Stack gap="lg">
      <DetailSection first title="Playground" hint={`${inputs.length} input set${inputs.length === 1 ? '' : 's'} · answers are simulated on a local run`}>
        <Inline gap="sm" align="center" wrap className="mb-3">
          <Select size="sm" aria-label="Version on the left" value={leftChoice} onChange={(e) => setLeft(e.target.value)} options={versionOptions} className="w-auto min-w-28" />
          <T size="sm" tone="tertiary">against</T>
          <Select size="sm" aria-label="Version on the right" value={right} onChange={(e) => setRight(e.target.value)} options={versionOptions} className="w-auto min-w-28" />
          {canAuthor && <Button size="sm" variant="primary" disabled={busy === 'compare'} onClick={() => runCompare(inputs)} data-testid="asset-compare">Run both on these inputs</Button>}
          {playInputs && <Button size="sm" variant="ghost" onClick={() => { setPlayInputs(null); setCompared(null); }}>Back to all examples</Button>}
          {canAuthor && <Button size="sm" variant="ghost" disabled={busy === 'examples'} onClick={() => act<{ added: number }>('examples', '/examples', 'POST', { examples: inputs.map((i) => ({ inputs: i })) }, (out) => setDone(out.added ? `Kept ${out.added} input set${out.added === 1 ? '' : 's'} as examples.` : 'These inputs are already examples.'))}>Keep these inputs as examples</Button>}
        </Inline>
        {!compared ? (
          <DataTable<Record<string, string>>
            data={inputs} keyField={(i) => JSON.stringify(i)} frameless
            columns={[
              { key: 'input', header: 'Input', render: (i) => <T size="sm" className="block truncate" title={JSON.stringify(i, null, 1)}>{inputLine(i)}</T> },
              { key: 'from', header: 'From', width: '22%', render: (i) => <T size="sm" tone="tertiary">{exampleFor(i)?.source ?? 'sample values'}</T> },
              { key: 'expected', header: 'Expect', width: '12%', render: (i) => <T size="sm" tone="secondary">{exampleFor(i)?.expected ?? '—'}</T> },
            ]}
          />
        ) : (
          <DataTable<CompareRow>
            data={compared.rows} keyField={(r) => JSON.stringify(r.inputs)} frameless
            columns={[
              { key: 'input', header: 'Input', width: '24%', render: (r) => <Stack gap="xs"><T size="xs">{inputLine(r.inputs)}</T>{exampleFor(r.inputs)?.expected && <T size="sm" tone="tertiary">expect {exampleFor(r.inputs)?.expected}</T>}</Stack> },
              { key: 'left', header: compared.left === 'draft' ? 'Draft' : `v${compared.left}`, render: (r) => <CodeBlock code={r.left.error ?? r.left.output} language="text" wrap /> },
              { key: 'right', header: compared.right === 'draft' ? 'Draft' : `v${compared.right}`, render: (r) => <Stack gap="xs"><CodeBlock code={r.right.error ?? r.right.output} language="text" wrap />{!r.same && <Chip tone="info" size="xs">changed</Chip>}</Stack> },
            ]}
          />
        )}
        {compared && <T size="sm" tone="tertiary" className="mt-2 block">{compared.rows.filter((r) => !r.same).length} of {compared.rows.length} answers changed · {compared.rows[0]?.left.simulated ? 'simulated by the offline model' : 'answered by the model'} · {money(compared.rows.reduce((s, r) => s + r.left.costUsd + r.right.costUsd, 0))}</T>}
      </DetailSection>
    </Stack>
  );

  // ── Evals ──
  const resultFor = (caseId: string) => evalRun?.results.find((r) => r.caseId === caseId);
  const evals = (
    <Stack gap="lg">
      <DetailSection first title="Eval set" hint={evalRun ? `v${evalRun.version}: ${evalRun.passed} of ${evalRun.total} passed${evalRun.simulated ? ' (simulated)' : ''}` : `${wb.evalSet.length} case${wb.evalSet.length === 1 ? '' : 's'}`}>
        {canAuthor && (
          <Inline gap="sm" className="mb-3" wrap>
            <Button size="sm" disabled={busy === 'build'} onClick={() => act<{ added: number; total: number }>('build', '/evalset/build', 'POST', undefined, (out) => setDone(out.added ? `Added ${out.added} case${out.added === 1 ? '' : 's'}; the set has ${out.total}.` : 'Nothing new to add: every example with an expected answer and every run marked wrong is already a case.'))} data-testid="asset-evalset-build">Add cases from examples and runs marked wrong</Button>
            {newest && <Button size="sm" variant="primary" disabled={busy === 'eval'} onClick={() => act<EvalRunResult>('eval', '/evalset/run', 'POST', { version: newest }, setEvalRun)} data-testid="asset-eval-run">Run on v{newest}</Button>}
            {wb.release.live && wb.release.live !== newest && <Button size="sm" variant="ghost" disabled={busy === 'eval-live'} onClick={() => act<EvalRunResult>('eval-live', '/evalset/run', 'POST', { version: wb.release.live }, setEvalRun)}>Run on live v{wb.release.live}</Button>}
          </Inline>
        )}
        {wb.evalSet.length === 0 ? <InlinePlaceholder>No cases yet. Examples with an expected answer and runs marked wrong become cases.</InlinePlaceholder> : (
          <DataTable<Workbench['evalSet'][number]>
            data={wb.evalSet} keyField={(c) => c.id} frameless
            columns={[
              { key: 'result', header: '', width: '4%', render: (c) => { const r = resultFor(c.id); return r ? <T className={r.passed ? 'text-success' : 'text-danger'}>{r.passed ? '✓' : '✕'}</T> : <T tone="tertiary">·</T>; } },
              { key: 'name', header: 'Case', width: '30%', render: (c) => <T size="sm" className="block truncate" title={c.name}>{c.name}</T> },
              { key: 'why', header: 'Expects / why it failed', render: (c) => { const r = resultFor(c.id); return <T size="sm" tone={r && !r.passed ? 'primary' : 'secondary'} className="block truncate" title={r?.failures.join('; ')}>{r && !r.passed ? r.failures[0] : c.expects.join('; ')}</T>; } },
              { key: 'source', header: 'From', width: '18%', render: (c) => <T size="sm" tone="tertiary">{c.source}</T> },
              { key: 'try', header: '', width: '10%', align: 'right', render: (c) => <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); tryCase(c.variables); }}>Try it</Button> },
            ]}
          />
        )}
      </DetailSection>
    </Stack>
  );

  // ── Release ──
  const stages = ['draft', 'saved', 'candidate', 'canary', 'live'] as const;
  const at = stages.indexOf(wb.release.stage);
  const unmet = gate.filter((g) => !g.met);
  const authorOfNewest = wb.versions.find((v) => v.version === newest)?.author;
  const fixFor = (g: GateCheck) => {
    if (!canAuthor) return null;
    if (g.id === 'owner') return <Button size="sm" onClick={() => act('owner', '/owner', 'POST')}>Take ownership</Button>;
    if (g.id === 'eval_recorded' || g.id === 'eval_bar') return newest ? <Button size="sm" onClick={() => act<EvalRunResult>('eval', '/evalset/run', 'POST', { version: newest }, (out) => { setEvalRun(out); setDone(`Evals ran on v${newest}: ${out.passed} of ${out.total} passed.`); })}>Run the evals</Button> : null;
    if (g.id === 'signoffs') return (
      <Inline gap="xs">
        {me && me !== authorOfNewest && !wb.release.signedOffBy.includes(me) && <Button size="sm" variant="primary" onClick={() => act('signoff', '/signoff', 'POST')}>Sign off v{newest}</Button>}
        <Button size="sm" onClick={() => act<{ requestedFrom: string[] }>('ask', '/signoff/request', 'POST', undefined, (out) => setDone(`Asked ${out.requestedFrom.join(' and ')} to sign off.`))}>Ask for a sign-off</Button>
      </Inline>
    );
    if (g.id === 'version_exists') return <Button size="sm" onClick={() => setTab('author')}>Save the draft as a version</Button>;
    if (g.id === 'contract_complete') return <Button size="sm" onClick={() => setTab('author')}>Open the template</Button>;
    return null;
  };
  const release = (
    <Stack gap="lg">
      <DetailSection first title="Release path" hint={wb.release.line}>
        <WorkflowStepper
          aria-label="Release path"
          steps={['Draft', 'Saved version', 'Candidate', 'Canary', 'Live'].map((label, n) => ({ step: n + 1, label, done: n < at || (n === at && wb.release.stage === 'live'), active: n === at && wb.release.stage !== 'live' }))}
        />
        <Inline gap="sm" wrap className="mt-3">
          {canAuthor && newest && newest !== wb.release.live && wb.release.candidate !== newest && <Button size="sm" variant="primary" disabled={unmet.length > 0 || busy === 'candidate'} onClick={() => act('candidate', '/release', 'POST', { step: 'candidate' })} data-testid="asset-release-candidate">Make v{newest} the candidate</Button>}
          {canAuthor && wb.release.candidate && [10, 25, 50].map((share) => (
            <Button key={share} size="sm" variant={wb.release.canary?.share === share ? 'primary' : 'secondary'} disabled={busy === `canary-${share}`} onClick={() => act(`canary-${share}`, '/release', 'POST', { step: 'canary', share })}>Canary {share}%</Button>
          ))}
          {canAuthor && wb.release.candidate && <Button size="sm" variant="primary" disabled={busy === 'promote'} onClick={() => act('promote', '/release', 'POST', { step: 'promote' })} data-testid="asset-release-promote">Promote v{wb.release.candidate}</Button>}
          {canAuthor && wb.release.canary && <Button size="sm" variant="ghost" onClick={() => act('stop', '/release', 'POST', { step: 'stop-canary' })}>Stop the canary</Button>}
          {canAuthor && wb.release.rollbackTo && <Button size="sm" variant="ghost" disabled={busy === 'rollback'} onClick={() => act('rollback', '/release', 'POST', { step: 'rollback' })} data-testid="asset-release-rollback">Roll back to v{wb.release.rollbackTo}</Button>}
        </Inline>
      </DetailSection>

      <DetailSection title={newest ? `Checklist for v${newest}` : 'Checklist'} hint={unmet.length ? `${unmet.length} unmet` : 'all met'}>
        <DataTable<GateCheck>
          data={gate} keyField={(g) => g.id} frameless
          columns={[
            { key: 'met', header: '', width: '4%', render: (g) => <T className={g.met ? 'text-success' : 'text-danger'}>{g.met ? '✓' : '✕'}</T> },
            { key: 'label', header: 'Check', width: '34%', render: (g) => <T size="sm">{g.label}</T> },
            { key: 'detail', header: 'Now', render: (g) => <T size="sm" tone="secondary">{g.id === 'signoffs' && wb.release.signoffRequestedFrom.length ? `${g.detail ?? ''} · asked ${wb.release.signoffRequestedFrom.join(', ')}` : g.detail ?? ''}</T> },
            { key: 'fix', header: '', width: '28%', align: 'right', render: (g) => (g.met ? null : fixFor(g)) },
          ]}
        />
      </DetailSection>

      <DetailSection title="Release history">
        {wb.story.length === 0 ? <InlinePlaceholder>Nothing has happened to this asset yet.</InlinePlaceholder> : (
          <DataTable<StoryEvent>
            data={wb.story} keyField={(e) => e.id} frameless pageSize={10}
            columns={[
              { key: 'at', header: 'When', width: '14%', render: (e) => <T size="sm" tone="tertiary" title={e.at}>{relativeTime(e.at)}</T> },
              { key: 'line', header: 'What happened', render: (e) => <T size="sm">{e.line}</T> },
            ]}
          />
        )}
      </DetailSection>
    </Stack>
  );

  // ── Usage ──
  const usage = (
    <Stack gap="lg">
      <DetailSection first title="Where it is used">
        {wb.usage.consumers.length === 0 ? <InlinePlaceholder>Nothing calls it yet. A bot, pipeline or runbook that names it will show here.</InlinePlaceholder> : (
          <DataTable<Workbench['usage']['consumers'][number]>
            data={wb.usage.consumers} keyField={(c) => c.id} frameless
            columns={[
              { key: 'kind', header: 'Kind', width: '16%', render: (c) => <T size="sm" tone="secondary">{c.kind}</T> },
              { key: 'name', header: 'Name', render: (c) => <T size="sm">{c.name}</T> },
            ]}
          />
        )}
      </DetailSection>
      <DetailSection title="Last seven days">
        <KeyValue layout="inline" items={[
          { label: 'Runs', value: String(wb.usage.week.runs) },
          { label: 'Marked wrong', value: String(wb.usage.week.failed) },
          { label: 'Cost', value: money(wb.usage.week.costUsd) },
          { label: 'Average time', value: wb.usage.week.avgLatencyMs == null ? '—' : `${(wb.usage.week.avgLatencyMs / 1000).toFixed(1)} s` },
        ]} />
      </DetailSection>
      <DetailSection title="Recent runs" hint={wb.usage.failuresToLearnFrom && canAuthor ? 'failed runs feed "Propose the next version" on Author' : undefined}>
        {wb.usage.recentRuns.length === 0 ? <InlinePlaceholder>No runs recorded.</InlinePlaceholder> : (
          <DataTable<Run>
            data={wb.usage.recentRuns} keyField={(r) => r.id} frameless
            columns={[
              { key: 'at', header: 'When', width: '12%', render: (r) => <T size="sm" tone="tertiary">{relativeTime(r.at)}</T> },
              { key: 'consumer', header: 'Called by', width: '18%', render: (r) => <T size="sm" tone="secondary">{wb.usage.consumers.find((c) => c.id === r.consumer)?.name ?? r.consumer}</T> },
              { key: 'version', header: 'Ver.', width: '7%', render: (r) => <T size="xs">v{r.version}</T> },
              { key: 'input', header: 'Input', width: '26%', render: (r) => <T size="sm" className="block truncate" title={inputLine(r.inputs)}>{inputLine(r.inputs)}</T> },
              { key: 'ok', header: 'Outcome', render: (r) => r.ok ? <T size="sm" tone="secondary">ok</T> : <T size="sm" className="block truncate text-danger" title={r.why}>wrong: should be {r.expected} · {r.why}</T> },
              { key: 'try', header: '', width: '9%', align: 'right', render: (r) => <Button size="sm" variant="ghost" onClick={(e) => { e.stopPropagation(); tryCase(r.inputs); }}>Try it</Button> },
            ]}
          />
        )}
      </DetailSection>
    </Stack>
  );

  return (
    <Stack gap="md" data-testid="asset-workbench">
      <Inline gap="sm" align="center" wrap>
        <Tabs items={TABS} value={tab} onValueChange={setTab} size="sm" aria-label="Asset workbench" />
        <T size="sm" tone="tertiary" className="ml-auto">{wb.release.line}</T>
        {canAuthor && <Button size="sm" variant="ghost" disabled={busy === 'dup'} onClick={() => act<{ id: string }>('dup', '/duplicate', 'POST', undefined, (out) => setDone(`Copied as a new draft asset (${out.id.replace(/^lib-/, '').replace(/-/g, ' ')}); find it in the library list.`))}>Duplicate</Button>}
      </Inline>
      {problem && <InlineAlert tone="error" onDismiss={() => setProblem(null)}>{problem}</InlineAlert>}
      {done && <InlineAlert tone="success" onDismiss={() => setDone(null)}>{done}</InlineAlert>}
      {tab === 'author' ? author : tab === 'try' ? tryIt : tab === 'evals' ? evals : tab === 'release' ? release : usage}
    </Stack>
  );
}
