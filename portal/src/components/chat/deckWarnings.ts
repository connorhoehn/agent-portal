// A deck's warnings as a chat card shows them (ledger CO-7, audit AG-30). The renderer reports layout findings
// for the editor ("Slide 5 (topic-3) bullet 2: 3 lines need 85.8pt of a 69.86pt region"); in a conversation
// that is noise with an id in it. The card folds them into one sentence naming the slides, and keeps every
// other warning as written. No React — node:test runs it.

const LAYOUT = /^Slide (\d+)(?: \([^)]*\))? /;

/** "2", "2 and 5", "2, 5 and 7". */
function slideList(nums: readonly number[]): string {
  return nums.length === 1 ? `${nums[0]}` : `${nums.slice(0, -1).join(', ')} and ${nums[nums.length - 1]}`;
}

export function chatDeckWarnings(warnings: readonly string[]): string[] {
  const slides = new Set<number>();
  const rest: string[] = [];
  for (const w of warnings) {
    const m = LAYOUT.exec(w);
    if (m) slides.add(Number(m[1]));
    else rest.push(w);
  }
  if (slides.size === 0) return rest;
  const nums = [...slides].sort((a, b) => a - b);
  const fold = `${nums.length === 1 ? 'Slide' : 'Slides'} ${slideList(nums)} ${nums.length === 1 ? 'has' : 'have'} more text than fits. Open the deck to shorten ${nums.length === 1 ? 'it' : 'them'}.`;
  return [...rest, fold];
}
