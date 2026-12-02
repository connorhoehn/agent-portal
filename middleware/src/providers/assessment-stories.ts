// AT-6 (audit AS-28, AS-29): a drafted story is usable in the page.
//
//   - The offline drafter (mock store, no model): "Draft story" on a plan
//     entry writes a story for the team from its own levels, evidence and
//     the rubric's next-level criteria, deterministically.
//   - A lead accepts a draft (it becomes the team's story) or discards it
//     with a reason; anyone who may score revises it, by editing it in place
//     or by asking the agent with an instruction. Every act is recorded with
//     who and when, and a revision keeps the text it replaced.
//   - Every writer passes the round lock (assertRoundsOpen): a signed-off
//     round refuses all three in the lock's own sentence.

import { config } from '../config.js';
import { clock } from '../mock/core/index.js';
import * as M from '../mock/assessment.js';
import * as A from './assessment-aurora.js';
import { assertRoundsOpen, getTeamRecommendations, type Recommendation, type TeamActor } from './assessment.js';

export type StoryActResult =
  | { ok: true; story: M.StoryDraft }
  | { ok: false; status: 400 | 404 | 409 | 503; reason: string };

async function readStory(teamId: string, filename: string): Promise<M.StoryDraft | null> {
  if (!config.mock.aurora) return A.fetchStory(teamId, filename);
  return M.storiesFor(teamId).find((s) => s.filename === filename) ?? null;
}

async function writeReview(story: M.StoryDraft): Promise<void> {
  if (!config.mock.aurora) await A.updateStoryReview(story);
  // The mock row is the object itself, already changed in place.
}

function undecided(story: M.StoryDraft): string | null {
  if (story.review_state === 'accepted') return `This story was already accepted by ${story.decided_by_name ?? 'a lead'}.`;
  if (story.review_state === 'discarded') return `This story was already discarded by ${story.decided_by_name ?? 'a lead'}.`;
  return null;
}

/** Accept a draft: it becomes the team's story, recorded with who and when. */
export async function acceptStory(teamId: string, filename: string, actor: TeamActor): Promise<StoryActResult> {
  await assertRoundsOpen([teamId]);
  const story = await readStory(teamId, filename);
  if (!story) return { ok: false, status: 404, reason: 'story not found' };
  const done = undecided(story);
  if (done) return { ok: false, status: 409, reason: done };
  Object.assign(story, { review_state: 'accepted', decided_by: actor.sub, decided_by_name: actor.name, decided_at: clock.nowIso(), discard_reason: null });
  await writeReview(story);
  return { ok: true, story };
}

/** Discard a draft with a reason, recorded with who and when. The text stays readable. */
export async function discardStory(teamId: string, filename: string, actor: TeamActor, reasonRaw: unknown): Promise<StoryActResult> {
  await assertRoundsOpen([teamId]);
  const reason = typeof reasonRaw === 'string' ? reasonRaw.trim() : '';
  if (!reason || reason.length > 500) return { ok: false, status: 400, reason: 'Say why the story is discarded (1-500 characters).' };
  const story = await readStory(teamId, filename);
  if (!story) return { ok: false, status: 404, reason: 'story not found' };
  const done = undecided(story);
  if (done) return { ok: false, status: 409, reason: done };
  Object.assign(story, { review_state: 'discarded', decided_by: actor.sub, decided_by_name: actor.name, decided_at: clock.nowIso(), discard_reason: reason });
  await writeReview(story);
  return { ok: true, story };
}

/**
 * Revise a draft: either the text edited in place (`markdown`, optionally
 * `title`), or an `instruction` the agent revises it by. The replaced
 * version is kept in `revisions`. Only an undecided draft can be revised.
 */
export async function reviseStory(
  teamId: string, filename: string, actor: TeamActor, body: { title?: unknown; markdown?: unknown; instruction?: unknown },
): Promise<StoryActResult> {
  await assertRoundsOpen([teamId]);
  const story = await readStory(teamId, filename);
  if (!story) return { ok: false, status: 404, reason: 'story not found' };
  const done = undecided(story);
  if (done) return { ok: false, status: 409, reason: done };
  const instruction = typeof body.instruction === 'string' ? body.instruction.trim() : '';
  let next: { title: string; markdown: string };
  if (instruction) {
    if (instruction.length > 500) return { ok: false, status: 400, reason: 'An instruction is at most 500 characters.' };
    // The live drafter would spend; until the story reviser is wired to it
    // (with a spend hold, ledger P-12) only the offline reviser runs.
    if (!config.mock.aurora) {
      return { ok: false, status: 503, reason: 'Asking the agent to revise a story is not available on this store yet. Edit the story in place instead.' };
    }
    next = reviseOffline(story, instruction, teamRepos(teamId));
  } else {
    const markdown = typeof body.markdown === 'string' ? body.markdown.trim() : '';
    const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim() : story.title;
    if (!markdown || markdown.length > 20_000 || title.length > 200) {
      return { ok: false, status: 400, reason: 'Give the revised story text (and at most a 200-character title), or an instruction.' };
    }
    next = { title, markdown };
  }
  if (next.markdown === story.markdown && next.title === story.title) {
    return { ok: false, status: 409, reason: 'The revision is the same as the current text, so nothing was changed.' };
  }
  story.revisions = [...story.revisions, {
    title: story.title, markdown: story.markdown, revised_by: actor.sub, revised_by_name: actor.name,
    revised_at: clock.nowIso(), instruction: instruction || null,
  }];
  story.title = next.title;
  story.markdown = next.markdown;
  await writeReview(story);
  return { ok: true, story };
}

function teamRepos(teamId: string): string[] {
  return (M.activeTeams().find((t) => t.id === teamId)?.repos ?? []).map((r) => r.name);
}

// ─── The offline drafter ────────────────────────────────────────────────────

const levelText = (n: number | null | undefined): string => (n == null ? 'not yet verified' : `Level ${n}`);

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
}

const PLAN_ENTRY: Record<Recommendation['kind'], string> = {
  close_claim: 'Close the claim', advance: 'Advance the practice', answer: 'Answer the question',
};

/**
 * Write the story a plan entry calls for, from the team's own record. Null
 * when the team or the entry is not there (the dimension is at target or N/A).
 */
export async function draftOfflineStory(teamId: string, dimensionRaw: unknown): Promise<M.StoryDraft | null> {
  const team = M.activeTeams().find((t) => t.id === teamId);
  const plan = await getTeamRecommendations(teamId);
  if (!team || !plan) return null;
  const dimensionId = dimensionRaw == null || dimensionRaw === '' ? null : String(dimensionRaw);
  const rec = dimensionId ? plan.recommendations.find((r) => r.dimension_id === dimensionId) : plan.recommendations[0];
  if (!rec) return null;
  const score = M.scoresFor(teamId)?.[rec.dimension_id];
  const logged = M.evidenceLogFor(teamId).filter((e) => e.dimension_id === rec.dimension_id && !e.withdrawn_at);
  const evidence: Array<{ excerpt: string; title?: string; source_type: string; captured_at: string; supports_level: number | null }> =
    (logged.length ? logged : score?.evidence ?? []).slice(0, 3);
  const repos = team.repos.map((r) => r.name);
  const teams = team.name.endsWith('s') ? `${team.name}'` : `${team.name}'s`;
  const repoList = repos.length ? repos.map((r) => `\`${r}\``).join(' and ') : 'the team\'s repositories';
  const verified = score?.current_level ?? null;
  const claimed = score?.self_claimed_level ?? null;
  const target = plan.target_level;
  const next = verified == null ? null : Math.min(verified + 1, target);

  let title: string;
  let summary: string;
  if (rec.kind === 'close_claim') {
    title = `Make ${teams} ${rec.title} rating checkable`;
    summary = `${team.name} rates its ${rec.title} practice at Level ${claimed}, and the evidence on file confirms ${levelText(verified)}. `
      + `This story may already be done: it asks the team to attach what already shows the practice in ${repoList}, so the next assessment can see it. `
      + `It does not ask the team to change how it works.`;
  } else if (rec.kind === 'advance') {
    title = `Move ${teams} ${rec.title} from Level ${verified} toward Level ${next}`;
    summary = `The evidence on file confirms ${teams} ${rec.title} at Level ${verified}, below the program's Level ${target} target. `
      + `This is practice work in ${repoList}: the acceptance criteria below are what we would need to see to confirm Level ${next}.`;
  } else {
    title = `Answer the open questions on ${teams} ${rec.title}`;
    summary = `Nothing on file yet lets us place ${teams} ${rec.title} at any level. `
      + `This story collects the answers the next assessment pass needs; it does not ask for any change in practice.`;
  }

  const criteria = rec.next_level_criteria.length
    ? rec.next_level_criteria.slice(0, 4)
    : (score?.follow_up_questions ?? []).filter((q) => q.status === 'OPEN').map((q) => q.text).slice(0, 3);
  const criteriaLines = criteria.length
    ? criteria.map((c) => `- ${c.replace(/\s+/g, ' ').trim()}`)
    : [`- The team names where the ${rec.title} practice can be seen, with a link a reviewer can open.`];
  const evidenceLines = evidence.length
    ? evidence.map((e) => `- "${e.excerpt.replace(/\s+/g, ' ').trim().slice(0, 220)}" (${e.title ?? e.source_type.replace(/_/g, ' ')}`
      + `${e.supports_level != null ? `, supports Level ${e.supports_level}` : ''}, ${e.captured_at.slice(0, 10)})`)
    : ['- Nothing has been recorded for this dimension yet.'];

  const markdown = [
    '## Summary', '', summary,
    '', '## What we have so far', '', ...evidenceLines,
    '', '## Acceptance criteria', '', ...criteriaLines,
    '', '## Definition of done', '',
    `- Each criterion above points at something a reviewer can open: a pipeline run, a settings page, a document.`,
    `- The links are added to ${teams} evidence so the next assessment reads them.`,
    '', '## Needs input', '',
    '- [ID: S_Q1] Which Jira project takes this story?', '- [ID: S_Q2] What priority does the team give it?',
    '- [ID: S_Q3] Who on the team owns it?', '',
    '', '## Story fields', '',
    '| Field | Value |', '| --- | --- |',
    '| Project key | [NEEDS INPUT] [ID: S_Q1] |', '| Issue type | Story |', `| Team | ${team.id} |`,
    `| Dimension | ${rec.dimension_id} |`, `| Verified level | ${verified ?? 'none on file'} |`,
    `| Claimed level | ${claimed ?? 'none on file'} |`, `| Level this story works toward | ${next ?? target} |`,
    `| Plan entry | ${PLAN_ENTRY[rec.kind]} |`, '| Priority | [NEEDS INPUT] [ID: S_Q2] |', '| Owner | [NEEDS INPUT] [ID: S_Q3] |',
    `| Labels | maturity-dim-${rec.dimension_id} |`, '| Jira Key |  |',
  ].join('\n');

  const createdAt = clock.nowIso();
  const story: M.StoryDraft = {
    filename: `${createdAt.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z')}-dim${rec.dimension_id}-${slug(rec.title)}.md`,
    team_id: teamId, dimension_id: rec.dimension_id, title, markdown, status: 'blocked', jira_key: null, created_at: createdAt,
    review_state: 'draft', decided_by: null, decided_by_name: null, decided_at: null, discard_reason: null, revisions: [],
  };
  if (!config.mock.aurora) await A.insertStory(story); else M.addStory(story);
  return story;
}

/**
 * The offline reviser: applies the instructions it understands (shorter;
 * name the repository) and says plainly when it understood none.
 */
export function reviseOffline(story: { title: string; markdown: string }, instruction: string, repos: string[]): { title: string; markdown: string } {
  let md = story.markdown;
  const applied: string[] = [];
  if (/short|brief|concise|trim|tighten/i.test(instruction)) {
    md = md.replace(/\n## What we have so far\n[\s\S]*?(?=\n## )/, '\n');
    md = md.replace(/(## Acceptance criteria\n\n)((?:- .*\n){3})(?:- .*\n)+/, '$1$2');
    applied.push('shortened');
  }
  if (/repo/i.test(instruction) && repos.length) {
    md = md.replace(/(## Acceptance criteria\n\n)((?:- .*\n)+)/, (_m, head: string, body: string) =>
      head + body.split('\n').filter(Boolean).map((l, i) => `${l.replace(/\.$/, '')} (in \`${repos[i % repos.length]}\`).`).join('\n') + '\n');
    applied.push('named the repository');
  }
  if (applied.length === 0) {
    md = `${md.trimEnd()}\n\n## Reviewer's request\n\n${instruction}\n\nThe offline drafter could not apply this on its own; edit the story in place to make the change.\n`;
  }
  return { title: story.title, markdown: md };
}
