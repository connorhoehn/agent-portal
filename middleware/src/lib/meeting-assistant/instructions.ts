// The tool list a meeting may delegate to, which reads answer only to the asker, and what the background agent is told
// (docs/meeting-assistant-design.md, decisions 3, 5, 6).
import { delegationInstructions, responsesFunctionTools, toolsForTenant, type ResponsesFunctionTool, type VoiceTool } from '../voice/catalogue.js';

/**
 * Tools a meeting session never offers: they move the asker's own page (`open`), run a machine (`computer`) or start a
 * call (`call`). A person in a meeting asks Milo to find, read and create things, not to steer their browser. The server
 * enforces this list again when a call arrives (orchestrator.ts), so it holds even if a provider ignored the tool list.
 */
export const MEETING_EXCLUDED_TOOLS: ReadonlySet<string> = new Set(['open', 'computer', 'call']);

/** Tools about one person's private standing, whatever their arguments: the model's answer goes only to the asker (decision 6). */
export const PRIVATE_TOOLS: ReadonlySet<string> = new Set(['budget', 'access_request_status']);

/**
 * Reads whose result depends on WHO asks, beyond what their role lets them see (decision 6, audit S1). For each read tool that
 * is not always private: the argument that selects what is read, the values that are private (each with its reason), and the
 * values that are shared records anyone in the call with that role could open. A value in neither list, or none at all, is
 * private: the rule fails closed.
 */
export interface ReadRule {
  arg: string;
  private: Readonly<Record<string, string>>;
  public: readonly string[];
}

export const PRIVATE_READ_RULES: Readonly<Record<string, ReadRule>> = {
  activity: {
    arg: 'scope',
    private: {
      'missed-calls': 'the asker\'s own missed calls',
      messages: 'the asker\'s own inbox and direct messages',
      pins: 'the asker\'s own pinned messages',
      recent: 'the asker\'s own recent messages, pins and missed calls',
    },
    public: ['online', 'live-calls', 'work'],
  },
  summary: {
    arg: 'kind',
    private: {
      review: 'what needs the asker: their questions, jobs, proposals and notifications',
      work: 'the asker\'s own work queue',
      sprint: 'the sprint in view or the asker\'s own',
      machines: 'the asker\'s own paired machines',
      fleet: 'the asker\'s own computers',
      today: 'the asker\'s own day',
      unread: 'the asker\'s unread discussions',
    },
    public: ['sweeps', 'health', 'ingest', 'live', 'pipelines', 'rollup', 'access'],
  },
  list: {
    arg: 'kind',
    private: {
      dm: 'the asker\'s own direct messages',
      call: 'the asker\'s own call log',
      'saved-search': 'the asker\'s own saved searches',
      computer: 'the asker\'s own computers',
    },
    public: ['initiative', 'work-item', 'decision', 'design', 'job', 'finding', 'proposal', 'hitl-approval', 'consult', 'bot', 'run', 'environment', 'runbook', 'runbook-proposal', 'change', 'sprint', 'deck', 'codebase', 'person', 'library', 'channel', 'team', 'room', 'recording'],
  },
  get: {
    // The ref's kind (`kind:id`); a position in the last result has no kind and so is private.
    arg: 'ref',
    private: {
      dm: 'a direct message conversation',
      call: 'the asker\'s own call log',
      'saved-search': 'the asker\'s own saved search',
      computer: 'the asker\'s own computer',
      message: 'a message from the asker\'s own inbox',
    },
    public: ['initiative', 'work-item', 'decision', 'design', 'job', 'finding', 'proposal', 'hitl-approval', 'consult', 'bot', 'run', 'environment', 'runbook', 'runbook-proposal', 'change', 'sprint', 'deck', 'codebase', 'person', 'library', 'channel', 'team', 'room', 'recording', 'document'],
  },
  search: {
    arg: 'type',
    private: {
      message: 'the asker\'s own messages',
      pin: 'the asker\'s own pins',
      dm: 'the asker\'s own direct messages',
      calllog: 'the asker\'s own call log',
      contact: 'the asker\'s own contacts',
    },
    // No type means the workspace index, which is the same for everyone with the role.
    public: ['person', 'team', 'initiative', 'work', 'decision', 'knowledge', 'asset', 'recording'],
  },
};

const lowered = (v: unknown): string => (typeof v === 'string' ? v.trim().toLowerCase() : '');
const asObject = (v: unknown): Record<string, unknown> => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const ME = /^(me|my|myself|mine|i)$/;

/**
 * Whether a read answers only to the person who asked. True for the always-private tools, for a tool this table does not know
 * (a new read is private until someone has reviewed it), and for any private or unrecognised value of the argument that
 * selects what is read. `list` is also private when it asks for "mine", "reports", the page in view, or the work of "me".
 */
export function isPrivateRead(name: string, args: unknown): boolean {
  if (PRIVATE_TOOLS.has(name)) return true;
  const rule = PRIVATE_READ_RULES[name];
  if (!rule) return true;
  const a = asObject(args);
  let value = lowered(a[rule.arg]);
  if (rule.arg === 'ref') { const i = value.indexOf(':'); value = i > 0 ? value.slice(0, i) : ''; }
  // search: no type is the workspace index.
  if (name === 'search' && a['type'] == null) value = rule.public[0]!;
  if (!rule.public.includes(value)) return true;
  if (name === 'list') {
    const filter = asObject(a['filter']);
    const fscope = lowered(filter['scope']);
    if (fscope && fscope !== 'all') return true;
    if (ME.test(lowered(filter['who']))) return true;
    if (a['scope'] != null && lowered(a['scope']) !== '') return true;
  }
  return false;
}

/** The tools a session in `tenant` is created with, before the per-asker check. */
export function meetingTools(tenant: string, role?: string): VoiceTool[] {
  return toolsForTenant(tenant, role ? { role } : {}).filter((t) => !MEETING_EXCLUDED_TOOLS.has(t.name));
}

/**
 * Does this catalogue tool change anything, in a meeting? Every tool that is not a plain read goes through a card, whatever the
 * catalogue's `confirm` / `noConfirm` flags say (they are for one person's own dock).
 */
export function meetingWrites(tool: Pick<VoiceTool, 'kind' | 'confirm'>): boolean {
  return tool.kind !== 'read' || tool.confirm;
}

export function meetingFunctionTools(tenant: string): ResponsesFunctionTool[] {
  return responsesFunctionTools(meetingTools(tenant));
}

export function meetingBackendInstructions(tenant: string): string {
  return [
    delegationInstructions(tenant),
    'This is a meeting with several people. The system, not you, decides who asked; a request made by someone else is refused. Anything that changes a record waits for the asker\'s own confirmation in their browser, and the result will say so.',
  ].join('\n').slice(0, 20_000);
}
