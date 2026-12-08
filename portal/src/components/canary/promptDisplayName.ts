// W-13 (WB-17): the Rollout canvas named each subject by the tail of its Bedrock ARN
// (`…prompt/mock-supervisor-system-prompt:DRAFT`). A person reads the prompt's name — the one
// Prompt Studio lists ("Supervisor · system prompt") — and the version; the ARN stays on hover.

import { agentDisplayName } from '../../lib/agentDisplayName.ts';

const SYSTEM_PROMPT_RE = /^(?:orgiq|mock)-(.+)-system-prompt$/;

/** `arn:…:prompt/mock-supervisor-system-prompt:DRAFT` → "Supervisor · system prompt · draft". */
export function promptDisplayName(arn: string | null | undefined): string {
  if (!arn) return 'Unknown prompt';
  const tail = arn.split('/').pop() ?? arn;
  const [id = tail, version] = tail.split(':');
  const system = SYSTEM_PROMPT_RE.exec(id);
  const name = system ? `${agentDisplayName(system[1])} · system prompt` : id;
  if (!version) return name;
  return `${name} · ${version === 'DRAFT' ? 'draft' : `version ${version}`}`;
}
