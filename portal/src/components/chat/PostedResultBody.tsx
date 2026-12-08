// A posted command result (/summarize, /diagram, /doc, an /agent step that made one, or the
// note about what an approved /agent loop created) read as
// what it is instead of raw text: the summary and the page as rendered markdown, the diagram as
// the library's NodeGraph above its outline, and a quiet line naming the command that wrote it.
// Hosts pass `postedResultBody` as the thread's `renderMessageBody` (it answers null for every
// other message, so their normal rendering stays).

import type { ReactNode } from 'react';
import { NodeGraph } from '@connorhoehn/ui-components/graph';
import { MarkdownView, Stack, T } from '@connorhoehn/ui-components/shared';
import { ASSISTANT_NAME } from '../../lib/assistantName.ts';
import { postedResultKind, record } from './postedResult.ts';

interface PostedNode { id: string; label: string }
interface PostedEdge { from: string; to: string }

const graphOf = (metadata: Record<string, unknown> | undefined): { nodes: PostedNode[]; edges: PostedEdge[] } | null => {
  const artifact = record(metadata?.['artifactOf']);
  const nodes = Array.isArray(artifact?.['nodes']) ? (artifact!['nodes'] as unknown[]).map(record).filter((n): n is Record<string, unknown> => !!n && typeof n['id'] === 'string' && typeof n['label'] === 'string') : [];
  const edges = Array.isArray(artifact?.['edges']) ? (artifact!['edges'] as unknown[]).map(record).filter((e): e is Record<string, unknown> => !!e && typeof e['from'] === 'string' && typeof e['to'] === 'string') : [];
  if (nodes.length === 0) return null;
  return {
    nodes: nodes.map(n => ({ id: n['id'] as string, label: n['label'] as string })),
    edges: edges.map(e => ({ from: e['from'] as string, to: e['to'] as string })),
  };
};

const shortLabel = (label: string): string => (label.length > 28 ? `${label.slice(0, 27).trimEnd()}…` : label);

const MADE_BY: Record<'summary' | 'diagram' | 'doc' | 'created', string> = {
  created: `Created by ${ASSISTANT_NAME} with /agent after the plan was approved`,
  summary: `Summary written by ${ASSISTANT_NAME} with /summarize`,
  diagram: `Diagram drawn by ${ASSISTANT_NAME} with /diagram`,
  doc: `Page written by ${ASSISTANT_NAME} with /doc`,
};

/** The thread's `renderMessageBody`: a rendered body for a posted command result, null for anything else. */
export function postedResultBody(message: { content: string; metadata?: Record<string, unknown> }): ReactNode | null {
  const kind = postedResultKind(message.metadata);
  if (!kind) return null;
  const graph = kind === 'diagram' ? graphOf(message.metadata) : null;
  return (
    <Stack gap="xs" data-testid={`posted-result-${kind}`}>
      {graph && (
        <NodeGraph nodes={graph.nodes.map(node => ({ id: node.id, label: shortLabel(node.label), sublabel: node.label, ...(node.id === 'topic' ? { group: 'center' } : {}) }))}
          edges={graph.edges} layout="flow" direction="right" height={220} data-testid="posted-result-graph" />
      )}
      <MarkdownView markdown={message.content} scale="sm" />
      <T className="text-xs text-text-muted">{MADE_BY[kind]}</T>
    </Stack>
  );
}
