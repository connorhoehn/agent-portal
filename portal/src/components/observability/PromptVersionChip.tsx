// PromptVersionChip — renders 'p:8a7f3e2c' for a prompt-version sha and opens
// a modal with the full system prompt on click.
//
// Backend contract:
//   GET /api/observability/prompt-versions/:promptVersion →
//     { version: { promptVersion, agentId, content, contentSha256,
//                  registeredAt, notes } }
//
// In production traces, promptVersion may be null until Agent A's migration
// lands — render '—' chip with no click handler in that case.

import { useEffect, useState } from 'react';
import {
  Button, Chip, CloseIcon, CodeBlock, IconButton, Inline, InlineAlert, MetaLine, SectionLabel, Stack, T,
} from '@connorhoehn/ui-components/shared';
import { KeyValue } from '../KeyValue';
import { absoluteTime } from '../../lib/relativeTime';

interface PromptVersionDetail {
  promptVersion: string;
  agentId: string;
  content: string;
  contentSha256: string;
  registeredAt: string;
  notes: string | null;
}

interface Props {
  promptVersion: string | null | undefined;
  size?: 'xs' | 'sm';
  /**
   * The prompt body opens in the page, never in a modal (S-7): the host draws
   * PromptVersionPanel where it fits (a row expansion, the detail's aside) and
   * the chip says whether it is open. Without onToggle the chip is a label.
   */
  expanded?: boolean;
  onToggle?: () => void;
}

export function PromptVersionChip({ promptVersion, size = 'xs', expanded = false, onToggle }: Props) {

  if (!promptVersion) {
    return (
      <Chip tone="neutral" size={size}>
        —
      </Chip>
    );
  }

  const short = promptVersion.length > 8 ? promptVersion.slice(0, 8) : promptVersion;
  const label = `p:${short}`;

  const chip = (
    <Chip tone="neutral" size={size} mono>
      {label}
    </Chip>
  );
  if (!onToggle) return chip;

  // A ghost Button stripped to nothing so the Chip is the whole visual — the
  // wrapper exists only to make the chip activatable, since Chip has no onClick.
  return (
    <Button
      variant="ghost"
      size="sm"
      className="inline-flex p-0 m-0 border-none bg-transparent h-auto"
      aria-expanded={expanded}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
      title={`prompt version ${promptVersion} — ${expanded ? 'hide' : 'show'} its prompt`}
      data-testid="prompt-version-chip"
    >
      {chip}
    </Button>
  );
}

/** The prompt version's details and body, drawn in the page under the chip that opened it. */
export function PromptVersionPanel({ promptVersion, onClose, className }: { promptVersion: string; onClose: () => void; className?: string }) {
  return (
    <Stack as="section" aria-label="Prompt version" gap="sm" className={`min-w-0 rounded-lg border border-border bg-surface p-4${className ? ` ${className}` : ''}`}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } }}
      onClick={(e) => e.stopPropagation()}
      data-testid="prompt-version-panel">
      <Inline gap="sm" justify="between" align="center">
        <T size="sm" weight="semibold">Prompt version</T>
        <IconButton variant="ghost" size="sm" icon={<CloseIcon size={14} />} aria-label="Close prompt version" onClick={onClose} />
      </Inline>
      <PromptVersionBody promptVersion={promptVersion} />
    </Stack>
  );
}

function PromptVersionBody({ promptVersion }: { promptVersion: string }) {
  const [detail, setDetail] = useState<PromptVersionDetail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setErr(null);
    fetch(
      `/api/observability/prompt-versions/${encodeURIComponent(promptVersion)}`,
      { credentials: 'include' },
    )
      .then(async (r) => {
        if (!r.ok) {
          throw new Error(`${r.status} ${r.statusText}`);
        }
        return r.json();
      })
      .then((j: { version?: PromptVersionDetail }) => {
        if (cancelled) return;
        if (j?.version) {
          setDetail(j.version);
        } else {
          setErr('Response missing version field');
        }
      })
      .catch((e: unknown) => {
        if (!cancelled) {
          setErr(e instanceof Error ? e.message : 'Fetch failed');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [promptVersion]);

  return (
    <>
      <MetaLine
        className="mb-3 font-mono"
        items={[`p:${promptVersion.slice(0, 12)}`]}
      />

      {loading && <MetaLine items={['Loading…']} />}

      {err && <InlineAlert tone="error">Could not load prompt version: {err}</InlineAlert>}

      {detail && (
        <Stack gap="none">
          {/* Label/value pairs. The markup this replaces used a two-column CSS
              grid; Inline rows read the same and keep each pair together when
              a long sha wraps. */}
          <Stack gap="xs" className="mb-4">
            <KeyValue layout="row" labelWidth="w-24" label="Agent" value={detail.agentId} mono />
            <KeyValue layout="row" labelWidth="w-24" label="Registered" value={absoluteTime(detail.registeredAt)} />
            <KeyValue layout="row" labelWidth="w-24" label="SHA-256" value={detail.contentSha256} mono className="break-all" />
            {detail.notes && (
              <KeyValue layout="row" labelWidth="w-24" label="Notes" value={detail.notes} />
            )}
          </Stack>

          <SectionLabel className="mb-1">System prompt</SectionLabel>
          {/* CodeBlock owns the mono face, the scroll and the wrapping. */}
          <CodeBlock
            code={detail.content}
            className="text-xs max-h-[50vh] overflow-y-auto whitespace-pre-wrap break-words"
            ariaLabel="System prompt content"
          />
        </Stack>
      )}
    </>
  );
}

export default PromptVersionChip;
