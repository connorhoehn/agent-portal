// W-13 (WB-17): an agent's name as a person reads it. The observability reads carry runtime ids
// (`orgiq-search`, `orgiq_graph_builder`) while the Overview says "Search"; every table and filter
// that names an agent goes through here so the pages agree. The id stays in the row's title.

/** `orgiq-search` → "Search", `orgiq_graph_builder` → "Graph builder"; an id without the prefix keeps its words. */
export function agentDisplayName(id: string | null | undefined): string {
  if (!id) return 'Unknown agent';
  const words = id.replace(/^orgiq[-_]/, '').split(/[-_\s]+/).filter(Boolean);
  if (words.length === 0) return id;
  const text = words.join(' ').toLowerCase();
  return text[0]!.toUpperCase() + text.slice(1);
}
