// Which command wrote a posted message, read from its metadata (PostedResultBody draws it).

export const record = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

/** Which command wrote a posted message, from its metadata; null for an ordinary message. */
export function postedResultKind(metadata: Record<string, unknown> | undefined): 'summary' | 'diagram' | 'doc' | 'created' | null {
  if (record(metadata?.['summaryOf'])) return 'summary';
  if (record(metadata?.['agentCreated'])) return 'created';
  const artifact = record(metadata?.['artifactOf']);
  const command = artifact?.['command'];
  return command === 'diagram' || command === 'doc' ? command : null;
}

