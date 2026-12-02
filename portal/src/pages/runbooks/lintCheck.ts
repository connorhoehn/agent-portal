// Ledger W-10 (audit WB-37): run the server's lint on a draft before it is filed (POST /api/runbooks/proposals/check,
// which stores nothing). A draft with lint errors is not sent; the findings are shown beside the text instead.
import { writeJson } from '../../lib/writeJson';
import { problemLines, refusalMessage } from './runbooksModel';
import type { LintFinding } from './types';

export type DraftCheck =
  | { kind: 'clean'; lint: LintFinding[] }
  | { kind: 'errors'; lint: LintFinding[] }
  | { kind: 'refused'; error: string; problems: string[] };

export async function checkDraft(body: Record<string, unknown>): Promise<DraftCheck> {
  const res = await writeJson<{ ok?: boolean; lint?: LintFinding[]; code?: string; problems?: unknown }>('/api/runbooks/proposals/check', 'POST', body);
  if (!res.ok) return { kind: 'refused', error: refusalMessage(res.status, res.data?.code, res.error), problems: problemLines(res.data?.problems) };
  const lint = res.data?.lint ?? [];
  return lint.some((f) => f.severity === 'error') ? { kind: 'errors', lint } : { kind: 'clean', lint };
}
