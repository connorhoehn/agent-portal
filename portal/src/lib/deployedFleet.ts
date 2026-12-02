// What is deployed, counted once (ledger W-11, audit WB-7).
//
// Observability's Overview, Architecture and Prompts each read `/api/agents`, but
// each counted it its own way: Prompts kept only names starting `orgiq`, and the
// mock's names are display names ("Supervisor"), so it said "0 runtimes" beside
// an Overview of nine. Every page now counts through these functions, and a page
// that shows a subset (the agents that read the prompt library) says it is a subset.

export interface FleetAgent { id: string; name: string; status: string }

export interface DeployedFleet { deployed: number; healthy: number; notHealthy: number }

export function deployedFleet(agents: readonly FleetAgent[]): DeployedFleet {
  const healthy = agents.filter((a) => a.status === 'healthy').length;
  return { deployed: agents.length, healthy, notHealthy: agents.length - healthy };
}

/** The AgentCore runtime name (`orgiq_supervisor`): the name when it is one, else the id. */
export function runtimeName(a: FleetAgent): string {
  if (/^orgiq[_-]/.test(a.name)) return a.name.replace(/-/g, '_');
  return a.id.replace(/-/g, '_');
}

/** A prompt-driven agent: it resolves its system prompt from the library. Devbox runs Claude Code and has none. */
export function readsPromptLibrary(a: FleetAgent): boolean {
  const name = runtimeName(a);
  return name.startsWith('orgiq_') && name !== 'orgiq_devbox';
}
