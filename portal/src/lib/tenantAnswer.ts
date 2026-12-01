// The tenant's fixed-fact answer to a question its page commands did not
// recognise (docs/user-search-goal.md S4): GET /api/<tenant>/search/answer.
// A null answer, a refusal or a network failure all mean "no answer here" —
// the caller keeps showing the command rejection, never an error as an answer.

/**
 * The composer policy for a tenant's list pages, in one place (CO-3, AG-5 to AG-7).
 * `answers`: the questions the server's lib/tenant-answers actually answers there,
 * in the words the help shows; a tenant missing here has no answer route, so its
 * list composers filter and run commands only and never invite a question.
 * Keep each line to what middleware/src/lib/tenant-answers/<tenant>.ts matches.
 */
export const TENANT_ANSWER_POLICY: Readonly<Record<string, { answers: readonly string[] }>> = {
  assessment: { answers: [
    'Which teams have no assessment lead?',
    'Which exceptions are still open?',
    'Who approved the exceptions?',
    'Which submissions are staged but not committed?',
  ] },
  access: { answers: [
    'Which roles need extra approval?',
    'What did Rhea request?',
    'What did my reports ask for?',
    'What is the status of my requests?',
    'Which policy overrides are in the audit log?',
  ] },
};

export const tenantAnswers = (tenant: string | undefined | null): boolean => !!tenant && Object.hasOwn(TENANT_ANSWER_POLICY, tenant);

/** The questions a tenant's list composers answer, for the help (empty where none are). */
export const tenantAnswerExamples = (tenant: string | undefined | null): readonly string[] => (tenant && TENANT_ANSWER_POLICY[tenant]?.answers) || [];

/** One fixed fact and the records it was read from (`type`/`id` as the tenant's projection names them). */
export interface TenantAnswerFact {
  text: string;
  intent: string;
  records: ReadonlyArray<{ type: string; id: string }>;
}

export async function askTenantAnswer(tenant: string | undefined | null, question: string): Promise<TenantAnswerFact | null> {
  if (!tenantAnswers(tenant)) return null;
  const q = question.trim();
  if (!q || q.length > 500) return null;
  try {
    const res = await fetch(`/api/${tenant}/search/answer?q=${encodeURIComponent(q)}`, { credentials: 'include' });
    if (!res.ok) return null;
    const body = await res.json() as { answer?: { text?: unknown; intent?: unknown; records?: unknown } | null };
    const text = body.answer?.text;
    if (typeof text !== 'string' || !text.trim()) return null;
    const records = Array.isArray(body.answer?.records)
      ? (body.answer!.records as Array<{ type?: unknown; id?: unknown }>).filter((r) => typeof r.type === 'string' && typeof r.id === 'string').map((r) => ({ type: r.type as string, id: r.id as string }))
      : [];
    return { text, intent: typeof body.answer?.intent === 'string' ? body.answer.intent : '', records };
  } catch { return null; }
}
