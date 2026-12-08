import { Fragment, useState } from 'react';
import {
  Button, Card, CardHeader, CatalogGrid, Chip, CodeBlock, CollapsibleSection, EyeIcon, EyeOffIcon,
  IconButton, Inline, InlineAlert, InlinePlaceholder, LoadingState, MetaLine, PageSection,
  SectionLabel, Stack, StatStrip, T, Table, TableBody, TableHead, TableRow, TableTd, TableTh,
  Textarea,
} from '@connorhoehn/ui-components/shared';
import { useCapabilities } from '../../lib/capabilities';
import { UnavailableNotice, orUnknown } from '../../components/UnavailableNotice';
import { useFetch } from '../../hooks/useFetch';
import { relativeTime } from '../../lib/relativeTime';
import { toastError } from '../../lib/toastStore';
import { writeJson } from '../../lib/writeJson';

// ─── Types ────────────────────────────────────────────────────────────────────

interface CodeSession {
  sessionId: string;
  agentName: string;
  status: 'ACTIVE' | 'IDLE' | 'TERMINATED';
  startedAt: string;
  lastActivityAt: string;
  executionCount: number;
  lastCode: string;
  lastOutput: string;
  memoryUsageMb: number;
}

interface CodeCapabilityEvent {
  id: string;
  kind: 'code_execute';
  startedAt: string;
  durationMs: number;
  sessionId: string;
  detail: Record<string, string | number | boolean | undefined>;
  ok: boolean;
  error?: string;
}

interface SandboxExecutionRow {
  code: string;
  output: string;
  durationMs: number;
  sessionId: string;
  timestamp: string;
  error?: string;
}

interface InvocationWithSandbox {
  id: string;
  agentId: string;
  agentName: string;
  startedAt: string;
  durationMs: number;
  sandboxExecutions?: SandboxExecutionRow[];
}

// ─── Page ─────────────────────────────────────────────────────────────────────

function CodeInterpreterPage() {
  // Executions and session termination mutate /api/capabilities (ManageDevbox
  // — sandboxes spend real AWS resources). Reads stay open.
  const { can, ready } = useCapabilities();
  const canManage = ready && can('ManageDevbox');
  // The session list is a live AgentCore Data-Plane call. When it fails the
  // route answers `{ sessions: [], degraded, error }` — the stat strip then
  // reads "0 active / 0 lifetime", which is a claim about the fleet rather
  // than an admission that we could not ask it. (A stale CODE_INTERPRETER_ID
  // in .env.aws is the documented way to land here.)
  const {
    data, error: sessionsError, degraded: sessionsDegraded, refresh,
  } = useFetch<{ sessions: CodeSession[] }>('/api/capabilities/code-sessions', 10000);
  const sessionsFailure = sessionsError ?? sessionsDegraded;
  const { data: eventsData, isLoading: eventsLoading } = useFetch<{ events: CodeCapabilityEvent[] }>(
    '/api/observability/capability-events?kind=code_execute&limit=50',
    10000,
  );
  const { data: invData, isLoading: invLoading } = useFetch<{ invocations: InvocationWithSandbox[] }>(
    '/api/observability/recent-invocations?limit=50',
    10000,
  );
  const [expandedEvent, setExpandedEvent] = useState<string | null>(null);
  const [expandedExec, setExpandedExec] = useState<string | null>(null);
  const [code, setCode] = useState<string>(`# Sandbox starts fresh each run — no network, but has numpy/pandas.
import statistics
nums = [12, 47, 23, 91, 56, 34, 78, 19, 65, 88]
print(f"mean={statistics.mean(nums):.2f}, stdev={statistics.stdev(nums):.2f}")`);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<{ output: string; durationMs: number; sessionId: string; error?: string } | null>(null);

  async function runCode() {
    setRunning(true);
    // NB: don't clear result here — keep the previous output visible while we
    // wait so the panel doesn't flicker / appear to vanish between runs.
    const res = await writeJson<{ output: string; durationMs: number; sessionId: string; error?: string }>(
      '/api/capabilities/code-interpreter/execute', 'POST', { code, language: 'python' },
    );
    if (res.data) {
      setResult(res.data);
    } else {
      setResult({ output: '', durationMs: 0, sessionId: '', error: res.error ?? 'Request failed' });
    }
    setRunning(false);
    // We don't refresh() the sessions list here — the 10s poll picks it up
    // naturally, and a fast refresh just re-renders the Active Sessions
    // card right under the result, pushing it off-screen.
  }

  function clearResult() {
    setResult(null);
  }

  async function terminateSession(sessionId: string) {
    const res = await writeJson(`/api/capabilities/code-sessions/${sessionId}`, 'DELETE');
    if (!res.ok) {
      toastError(null, 'Could not terminate session', res.error ?? `HTTP ${res.status}`);
      return;
    }
    refresh();
  }

  const sessions = data?.sessions ?? [];
  const active = sessions.filter(s => s.status !== 'TERMINATED');
  const terminated = sessions
    .filter(s => s.status === 'TERMINATED')
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  const lastEverActive = sessions.length > 0
    ? sessions.slice().sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt))[0]
    : null;

  const codeEvents = eventsData?.events ?? [];
  // Flatten agent invocations → individual sandbox executions. Each invocation
  // can carry multiple sandboxExecutions; tag each with its parent agent so the
  // table can show "which agent ran what".
  const agentSandboxRows: Array<SandboxExecutionRow & { invocationId: string; agentName: string }> = [];
  for (const inv of invData?.invocations ?? []) {
    for (const exec of inv.sandboxExecutions ?? []) {
      agentSandboxRows.push({ ...exec, invocationId: inv.id, agentName: inv.agentName });
    }
  }

  return (
    <PageSection
      title="Code Interpreter"
      description="Run Python in isolated AgentCore sandboxes. Every execution is captured for replay."
    >
      {sessionsFailure && (
        <UnavailableNotice
          error={sessionsFailure}
          what="the sandbox session list"
          source="Sessions are listed live from the AgentCore Data Plane"
          onRetry={refresh}
          className="mb-4"
        />
      )}

      <StatStrip
        variant="line"
        className="mb-4"
        items={[
          // An em dash, not a zero: "0 active sessions" and "we could not ask
          // how many sessions are active" must not read the same.
          { label: 'active sessions', value: orUnknown(active.length, !!sessionsFailure), tone: 'accent' },
          // NOT "lifetime". This was `sessions.length` under that label, which
          // made it the length of one list rather than a total: the control
          // plane prunes terminated sessions, so the number it reported was
          // whatever ListCodeInterpreterSessions still remembered. With
          // nothing terminated yet it read identically to Active Sessions —
          // two tiles, one number, one of them claiming to count history.
          // Terminated comes off the same list and is a claim that list can
          // actually support.
          { label: 'terminated', value: orUnknown(terminated.length, !!sessionsFailure) },
          { label: 'last activity', value: sessionsFailure ? '—' : lastEverActive ? relativeTime(lastEverActive.lastActivityAt) : '—' },
        ]}
      />

      {canManage && (
        <Card padding="none" className="mb-4 overflow-hidden">
          <CardHeader inset
            title="Run Python"
            subtitle="isolated AgentCore sandbox · no network · ~$0.10/hr while running"
            action={(
              <Button variant="primary" size="sm" onClick={runCode} disabled={running || !code.trim()}>
                {running ? 'Running…' : 'Run'}
              </Button>
            )}
          />
          <Stack gap="sm" className="px-3.5 py-3">
            <Textarea
              value={code}
              onChange={e => setCode(e.target.value)}
              spellCheck={false}
              minRows={6}
              autoResize
              className="text-xs font-mono"
            />
            {result && (
              <Stack gap="xs">
                <MetaLine
                  items={[
                    result.error
                      ? <T className="text-danger">Error · {result.durationMs}ms</T>
                      : <>Output · {result.durationMs}ms{result.sessionId ? <> · <T className="font-mono">{result.sessionId}</T></> : null}</>,
                  ]}
                />
                {result.error ? (
                  <InlineAlert tone="error">{result.error}</InlineAlert>
                ) : (
                  <CodeBlock code={result.output || '(no output)'} language="text" theme="light" />
                )}
                <Button variant="ghost" size="sm" onClick={clearResult}>Clear</Button>
              </Stack>
            )}
          </Stack>
        </Card>
      )}

      {active.length > 0 && (
        <Card padding="md" className="mb-4">
          <SectionLabel as="div" className="mb-3">Active Sessions</SectionLabel>
          <Stack gap="sm">
            {active.map(session => (
              <CollapsibleSection
                key={session.sessionId}
                title={(
                  <MetaLine
                    items={[
                      <Chip tone={session.status === 'ACTIVE' ? 'success' : 'neutral'} size="xs">{session.status}</Chip>,
                      <T size="sm" weight="medium">{session.agentName}</T>,
                      <T size="xs" className="font-mono text-text-tertiary">{session.sessionId}</T>,
                      <T size="xs" className="text-text-tertiary">Last active {relativeTime(session.lastActivityAt)}</T>,
                    ]}
                  />
                )}
                // Beside the header button, not inside it — the library's
                // actions slot (2.261.0) is what keeps a button out of a button.
                actions={canManage && (
                  <Button
                    variant="danger"
                    size="sm"
                    onClick={() => terminateSession(session.sessionId)}
                  >
                    Terminate
                  </Button>
                )}
              >
                <CatalogGrid columns={2} dense>
                  <Stack gap="xs">
                    <SectionLabel>Last executed code</SectionLabel>
                    <CodeBlock code={session.lastCode || '(no recorded code)'} language="text" theme="light" />
                  </Stack>
                  <Stack gap="xs">
                    <SectionLabel>Last output</SectionLabel>
                    <CodeBlock code={session.lastOutput || '(no recorded output)'} language="text" theme="light" />
                  </Stack>
                </CatalogGrid>
              </CollapsibleSection>
            ))}
          </Stack>
        </Card>
      )}

      <Card padding="none" className="mb-4 overflow-hidden">
        <CardHeader
          inset
          title="Code Execution Traces"
          subtitle="every code_execute capability event · in-memory ring (last 50)"
          action={<T size="xs" className="text-text-tertiary">{codeEvents.length} event{codeEvents.length === 1 ? '' : 's'}</T>}
        />
        {eventsLoading && codeEvents.length === 0 ? (
          <LoadingState label="Loading code execution traces…" />
        ) : codeEvents.length === 0 ? (
          <InlinePlaceholder size="sm" align="center" className="px-3.5 py-6">
            {/* Why this can read zero while Last Activity above reads "just
                now": the ring lives in this middleware process and starts
                empty on every restart, whereas the sessions come from the
                control plane and outlive it. Without saying so, the two
                panels look like they disagree about whether anything ran. */}
            No code executions in this process. The ring is held in memory and
            empties whenever the middleware restarts, so a recent session above
            can have no trace here.{' '}
            {canManage
              ? 'Use Run Python, or invoke an agent that calls the sandbox.'
              : 'Invoking an agent that calls the sandbox, such as Scoring or Graph Builder, adds one.'}
          </InlinePlaceholder>
        ) : (
          <Table>
            <TableHead>
              <TableRow>
                <TableTh>Session</TableTh>
                <TableTh>When</TableTh>
                <TableTh>Language</TableTh>
                <TableTh>Duration</TableTh>
                <TableTh>Status</TableTh>
                <TableTh>Code / Output</TableTh>
              </TableRow>
            </TableHead>
            <TableBody>
              {codeEvents.map(ev => {
                const isOpen = expandedEvent === ev.id;
                const codeSnippet = String(ev.detail['codeSnippet'] ?? '');
                const outputSnippet = String(ev.detail['outputSnippet'] ?? '');
                const language = String(ev.detail['language'] ?? 'python');
                return (
                  <Fragment key={ev.id}>
                    <TableRow>
                      <TableTd className="text-text-tertiary">
                        <T className="font-mono">{ev.sessionId ? (ev.sessionId.length > 18 ? ev.sessionId.slice(0, 14) + '…' : ev.sessionId) : '—'}</T>
                      </TableTd>
                      <TableTd className="whitespace-nowrap text-text-tertiary">
                        {relativeTime(ev.startedAt)}
                      </TableTd>
                      <TableTd >{language}</TableTd>
                      <TableTd className="text-text-tertiary">{ev.durationMs}ms</TableTd>
                      <TableTd>
                        <Chip tone={ev.ok ? 'success' : 'danger'} size="xs">{ev.ok ? 'ok' : 'error'}</Chip>
                      </TableTd>
                      <TableTd>
                        <IconButton
                          size="sm"
                          icon={isOpen ? <EyeOffIcon /> : <EyeIcon />}
                          aria-label={isOpen ? 'Hide event detail' : 'View event detail'}
                          title={isOpen ? 'Hide' : 'View'}
                          onClick={() => setExpandedEvent(isOpen ? null : ev.id)}
                        />
                      </TableTd>
                    </TableRow>
                    {isOpen && (
                      <TableRow>
                        <TableTd colSpan={6}>
                          <CatalogGrid columns={2} dense>
                            <Stack gap="xs">
                              <SectionLabel>Code</SectionLabel>
                              <CodeBlock code={codeSnippet || '(no snippet)'} language="text" theme="light" />
                            </Stack>
                            <Stack gap="xs">
                              <SectionLabel>Output</SectionLabel>
                              {ev.error ? (
                                <InlineAlert tone="error">{ev.error}</InlineAlert>
                              ) : (
                                <CodeBlock code={outputSnippet || '(no output)'} language="text" theme="light" />
                              )}
                            </Stack>
                          </CatalogGrid>
                        </TableTd>
                      </TableRow>
                    )}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>

      <Card padding="none" className="mb-4 overflow-hidden">
        <CardHeader
          inset
          title="Agent Sandbox Executions"
          subtitle="code the agents themselves ran during recent invocations"
          action={<T size="xs" className="text-text-tertiary">{agentSandboxRows.length} execution{agentSandboxRows.length === 1 ? '' : 's'}</T>}
        />
        {invLoading && agentSandboxRows.length === 0 ? (
          <LoadingState label="Loading agent sandbox executions…" />
        ) : agentSandboxRows.length === 0 ? (
          <InlinePlaceholder size="sm" align="center" className="px-3.5 py-6">
            No agent-driven sandbox executions in the last 50 invocations.
          </InlinePlaceholder>
        ) : (
          <Table>
            <TableHead>
              <TableRow>
                <TableTh>Agent</TableTh>
                <TableTh>When</TableTh>
                <TableTh>Session</TableTh>
                <TableTh>Duration</TableTh>
                <TableTh>Status</TableTh>
                <TableTh>Code / Output</TableTh>
              </TableRow>
            </TableHead>
            <TableBody>
              {agentSandboxRows.map((exec, i) => {
                const key = `${exec.invocationId}-${i}`;
                const isOpen = expandedExec === key;
                return (
                  <Fragment key={key}>
                    <TableRow>
                      <TableTd >{exec.agentName}</TableTd>
                      <TableTd className="whitespace-nowrap text-text-tertiary">
                        {relativeTime(exec.timestamp)}
                      </TableTd>
                      <TableTd className="text-text-tertiary">
                        <T className="font-mono">{exec.sessionId ? (exec.sessionId.length > 18 ? exec.sessionId.slice(0, 14) + '…' : exec.sessionId) : '—'}</T>
                      </TableTd>
                      <TableTd className="text-text-tertiary">{exec.durationMs}ms</TableTd>
                      <TableTd>
                        <Chip tone={exec.error ? 'danger' : 'success'} size="xs">{exec.error ? 'error' : 'ok'}</Chip>
                      </TableTd>
                      <TableTd>
                        <IconButton
                          size="sm"
                          icon={isOpen ? <EyeOffIcon /> : <EyeIcon />}
                          aria-label={isOpen ? 'Hide execution detail' : 'View execution detail'}
                          title={isOpen ? 'Hide' : 'View'}
                          onClick={() => setExpandedExec(isOpen ? null : key)}
                        />
                      </TableTd>
                    </TableRow>
                    {isOpen && (
                      <TableRow>
                        <TableTd colSpan={6}>
                          <CatalogGrid columns={2} dense>
                            <Stack gap="xs">
                              <SectionLabel>Code</SectionLabel>
                              <CodeBlock code={exec.code || '(no code captured)'} language="text" theme="light" />
                            </Stack>
                            <Stack gap="xs">
                              <SectionLabel>Output</SectionLabel>
                              {exec.error ? (
                                <InlineAlert tone="error">{exec.error}</InlineAlert>
                              ) : (
                                <CodeBlock code={exec.output || '(no output)'} language="text" theme="light" />
                              )}
                            </Stack>
                          </CatalogGrid>
                        </TableTd>
                      </TableRow>
                    )}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>

      <Card padding="none" className="overflow-hidden">
        <CardHeader
          inset
          title="Past Sessions"
          subtitle="from AgentCore Data Plane · code interpreter sessions auto-terminate after execution"
          action={<T size="xs" className="text-text-tertiary">{terminated.length} terminated</T>}
        />
        {sessionsFailure ? (
          <UnavailableNotice
            error={sessionsFailure}
            what="the past sessions"
            source="Sessions are listed live from the AgentCore Data Plane"
            onRetry={refresh}
            className="m-3.5"
          />
        ) : terminated.length === 0 ? (
          <InlinePlaceholder size="sm" align="center" className="px-3.5 py-6">
            {canManage ? 'No past sessions yet. Run code above or invoke the scoring agent to trigger one.' : 'No past sessions yet. Invoking the scoring agent starts one.'}
          </InlinePlaceholder>
        ) : (
          <Table>
            <TableHead>
              <TableRow>
                <TableTh>Agent</TableTh>
                <TableTh>Started</TableTh>
                <TableTh>Session</TableTh>
                <TableTh>Duration</TableTh>
                <TableTh>Status</TableTh>
              </TableRow>
            </TableHead>
            <TableBody>
              {terminated.slice(0, 20).map(s => {
                const dur = new Date(s.lastActivityAt).getTime() - new Date(s.startedAt).getTime();
                return (
                  <TableRow key={s.sessionId}>
                    <TableTd >{s.agentName}</TableTd>
                    <TableTd className="whitespace-nowrap text-text-tertiary">
                      {new Date(s.startedAt).toLocaleString()}
                    </TableTd>
                    <TableTd className="text-text-tertiary">
                      <T className="font-mono">{s.sessionId.length > 22 ? s.sessionId.slice(0, 16) + '…' : s.sessionId}</T>
                    </TableTd>
                    <TableTd className="text-text-tertiary">
                      {dur > 0 ? `${(dur / 1000).toFixed(1)}s` : '—'}
                    </TableTd>
                    <TableTd><Chip tone="neutral" size="xs">{s.status}</Chip></TableTd>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>
    </PageSection>
  );
}

export default CodeInterpreterPage;
