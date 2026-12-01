// W-8: what a bot's next run is estimated to cost, for the list row's Run question.
//
// The run route prices a run on GET /api/bots/estimate's forecast (the bot's model and
// codebase, no points) and refuses one over the bot's per-run budget unless the person
// confirmed it. Reading the same estimate here lets the row ask that question up front
// instead of answering "Not run" after the click. One request per model and codebase.

import { useEffect, useMemo, useState } from 'react';
import type { Bot } from './BotsPage';
import { botEstimateKey, botEstimateUrl } from './botsFormat';

export function useBotRunEstimates(bots: Bot[], round: number): Map<string, number> {
  const wanted = useMemo(() => {
    const byKey = new Map<string, Bot>();
    for (const bot of bots) {
      if (bot.budgetPerRunUsd == null || bot.manageable === false) continue;
      const key = botEstimateKey(bot);
      if (!byKey.has(key)) byKey.set(key, bot);
    }
    return byKey;
  }, [bots]);
  const keys = [...wanted.keys()].sort().join('\u0001');
  const [estimates, setEstimates] = useState<Map<string, number>>(new Map());

  useEffect(() => {
    let live = true;
    void Promise.all([...wanted.entries()].map(async ([key, bot]) => {
      try {
        const res = await fetch(botEstimateUrl(bot), { credentials: 'include' });
        if (!res.ok) return null;
        const body = (await res.json()) as { costUsdP75?: unknown };
        return typeof body.costUsdP75 === 'number' ? [key, body.costUsdP75] as const : null;
      } catch {
        return null;
      }
    })).then((rows) => {
      if (!live) return;
      setEstimates(new Map(rows.filter((r): r is readonly [string, number] => r != null)));
    });
    return () => { live = false; };
    // `keys` stands for `wanted`'s contents; `round` re-reads after a run lands.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keys, round]);

  return estimates;
}
