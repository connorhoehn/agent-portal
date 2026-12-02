// The recruiter's edit of a candidate's name, email, headline and location (gap audit 2026-11-20 §6), behind the profile's
// "Edit details". Ledger C-40: the fields are edited in the page, under the profile's head, with one Save — not in a
// dialog. The server checks against the version the edit started from; its sentence for each field, or for the whole
// edit (someone else changed the candidate first), is shown here.
import { Button, FormField, Inline, InlineAlert, Input, Stack, T } from '@connorhoehn/ui-components/shared';
import { useEffect, useState } from 'react';
import { detailsChanged, detailsOf, editCandidate, type CandidateDetails } from '../../lib/interviewsCandidates';

type Candidate = { id: string; name: string; email?: string; headline: string; location: string; version?: string };

export function CandidateDetailsSection({ candidate, onClose, onSaved }: { candidate: Candidate; onClose: () => void; onSaved: () => void }) {
  const [form, setForm] = useState<CandidateDetails>(detailsOf(candidate));
  const [problems, setProblems] = useState<Map<string, string>>(new Map());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // The version the edit started from; after a stale refusal the next save goes against the refreshed one.
  const [from, setFrom] = useState<string | undefined>(candidate.version);
  // What the fields held when the edit started (or the candidate was last refreshed): a field the recruiter has not
  // touched follows a newer saved value, so a save after a stale refusal never puts back what someone else changed.
  const [base, setBase] = useState<CandidateDetails>(detailsOf(candidate));
  useEffect(() => {
    const now = detailsOf(candidate);
    setForm((f) => {
      const next = { ...f };
      for (const k of Object.keys(now) as Array<keyof CandidateDetails>) if (f[k] === base[k]) next[k] = now[k];
      return next;
    });
    setBase(now);
    // Only a new version of the candidate re-bases the edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidate.version]);

  const save = async () => {
    const version = from ?? candidate.version;
    if (!version) { setError('This page is out of date. Reload it and try again.'); return; }
    setBusy(true);
    setError(null);
    const out = await editCandidate(candidate.id, version, form);
    setBusy(false);
    if (out.ok) { onSaved(); onClose(); return; }
    setProblems(new Map(out.fields.map((f) => [f.path, f.message])));
    setError(out.error);
    if (out.stale) { setFrom(undefined); onSaved(); }
  };

  const field = (key: keyof CandidateDetails, label: string, required: boolean) => (
    <FormField label={label} required={required} error={problems.get(key)}>
      {(w) => <Input {...w} size="sm" value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })}
        onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }} data-testid={`interviews-profile-edit-${key}`} />}
    </FormField>
  );

  return (
    <Stack gap="sm" className="rounded-md border border-border p-4" data-testid="interviews-profile-details-section">
      <T size="sm" weight="semibold">Edit the candidate's details</T>
      <T size="sm" tone="secondary" wrap>Fix a typo in the name or the address. Interviewers see the name and headline; only you, the hiring manager and the admin see the email.</T>
      <Inline gap="md" align="start" wrap>
        {field('name', 'Name', true)}
        {field('email', 'Email', true)}
        {field('headline', 'Current role', false)}
        {field('location', 'Based in', false)}
      </Inline>
      {error && <InlineAlert tone="error" data-testid="interviews-profile-edit-error">{error}</InlineAlert>}
      <Inline gap="sm">
        <Button size="sm" variant="primary" disabled={busy || !detailsChanged(detailsOf(candidate), form)} onClick={() => { void save(); }} data-testid="interviews-profile-edit-save">
          {busy ? 'Saving…' : 'Save details'}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>Keep as it is</Button>
      </Inline>
    </Stack>
  );
}
