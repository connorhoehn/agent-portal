// One team's full scorecard — team, workflow steps, and all 17 dimensions.

import { useEffect, useRef, useState } from 'react';
import { useFetch } from '../../../hooks/useFetch';
import { useSession } from '../../../lib/auth';
import { useAssessmentEvents } from '../knowledge/useAssessmentEvents';
import type { TeamDetailResponse } from '../types';
import { scorecardRefetchNotice } from './scorecardLive';

export interface UseTeamDetailResult {
  data: TeamDetailResponse | null;
  isLoading: boolean;
  isError: boolean;
  /** The server said 404 — a bad id, not an outage. Rendered differently. */
  notFound: boolean;
  refresh: () => void;
}

export function useTeamDetail(teamId: string | null): UseTeamDetailResult {
  const { data, isLoading, error, refresh } = useFetch<TeamDetailResponse>(
    teamId ? `/api/assessment/teams/${encodeURIComponent(teamId)}` : null,
  );
  return {
    data,
    isLoading,
    isError: error !== null,
    // useFetch surfaces `${status} ${statusText}`; a 404 is the one failure
    // the page can name precisely ("no such team") instead of blaming the API.
    notFound: error !== null && error.startsWith('404'),
    refresh,
  };
}

/**
 * AT-5 (audit AS-36): keep an open scorecard current. Subscribes to the
 * tenant's events stream the way RunsPage does (only events since the last
 * render are looked at) and refetches when someone else changed this team or
 * a run on it finished. Returns the latest notice for the page to show.
 */
export function useScorecardLive(teamId: string | null, refresh: () => void): { notice: string | null; dismiss: () => void } {
  const { session } = useSession();
  const mySub = session?.sub ?? null;
  const { events } = useAssessmentEvents();
  const appliedCountRef = useRef(0);
  const openedAt = useRef(new Date().toISOString());
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (events.length <= appliedCountRef.current) return;
    const fresh = events.slice(appliedCountRef.current);
    appliedCountRef.current = events.length;
    if (!teamId) return;
    let latest: string | null = null;
    for (const event of fresh) latest = scorecardRefetchNotice(event, teamId, mySub, openedAt.current) ?? latest;
    if (latest) {
      setNotice(latest);
      refresh();
    }
  }, [events, teamId, mySub, refresh]);
  return { notice, dismiss: () => setNotice(null) };
}
