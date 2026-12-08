// /iq/work/:jobId — the old address of a queue job's page (ledger S-13). A run has one page, /iq/runs/:id, which
// holds the job's live activity, cancel, review and the Run assistant beside its report; this address keeps the
// links people saved and the tab they were on.
import { Navigate, useLocation, useParams } from 'react-router';

export default function JobDetailPage() {
  const { jobId = '' } = useParams();
  const { search, hash } = useLocation();
  return <Navigate replace to={`/iq/runs/${encodeURIComponent(jobId)}${search}${hash}`} />;
}
