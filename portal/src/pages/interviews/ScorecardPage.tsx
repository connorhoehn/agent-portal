// /interviews/rounds/:id/scorecard — one interviewer's scorecard for one round (docs/interviews-tenant-plan.md row
// I5.3; contract D8). Each competency with what to look for, a rating against the kit's anchors and a note; then the
// recommendation and the summary. Submit is asked once, in the prompt deck, because a submitted scorecard cannot be
// edited; "Correct it" asks why, then opens the same form as a new version. The others' scorecards on the candidate
// show only once the viewer's own is in (the server decides: middleware lib/interviews/scope.ts othersRevealed). The
// recruiter and the hiring manager read the submissions here and submit nothing.
//
// What is typed before Submit is kept for its author on the server (lib/interviewsPrivateNotes.ts) and in this browser as a fallback, per interview, and cleared on submit
// (lib/interviewsScorecard.ts loadDraft / saveDraft / clearDraft).
//
// Milo's recap (row I5.2, decision 14) sits between the ratings and the recommendation: "Continue to the recap" asks once,
// in the prompt deck, that the ratings will be recorded as they stand, then shows each competency's own rating beside
// Milo's evidence (each statement with the transcript line it quotes); "Back to my ratings" may change them, which the
// scorecard then records as changed after the recap (the server's fact). The recruiter and the hiring manager read the
// recap read-only under the scorecards. Milo's evidence carries no rating, tone or colour.
//
// At a glance (lib/interviewsMiloAdvice.ts): each rating reads as stars on the kit's 1 to 4 scale, each piece of evidence
// is the quote itself with its transcript line (expanding only when there is more), and once the ratings are in, Milo's
// recommendation sits on top as a coloured pill: Advance, Inconclusive or Don't advance, a fixed rule over the ratings and
// the recap's coverage computed on the server (no model call; ledger C-9), or no recommendation and why. The panel decides.

import { RatingInput } from '@connorhoehn/ui-components';
import {
  Button, ChatComposer, Checkbox, Chip, DetailPage, DetailSection, Disclosure, EmptyState, FormField, Inline, KeyValue, MetaLine, RadioGroup, Stack, T, Textarea, WorkflowStepper,
} from '@connorhoehn/ui-components/shared';
import { readoutFlags, redFlagGroups, toggleSeenFlag, type KitRedFlag } from '../../lib/interviewsAnswerKey';
import { ComposerPromptDeck, type ComposerPrompt } from '@connorhoehn/ui-components/social/rich-composer';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { FlushDetailFrame, useFlushTrailItems } from '../../components/shell/FlushPage';
import { AppLink } from './interviewsCells';
import { recordPath } from '../../lib/interviewsRecord';
import { RecordNotFound, UnavailableNotice } from '../../components/UnavailableNotice';
import { useFetch } from '../../hooks/useFetch';
import { SAVE_DELAY_MS, abandonServerCorrection, chooseDraft, isUntouchedDraft, myDraftUrl, myNotesUrl, offersNotes, saveServerDraft, type MyDraft, type MyNotes } from '../../lib/interviewsPrivateNotes';
import { useCrumbLabel } from '../../lib/crumbLabels';
import { INTERVIEWS_API, RECOMMENDATION_LABELS, ROUND_TYPE_LABELS, dateLabel, recommendationTone, roundStatus, type Recommendation } from '../../lib/interviews';
import { MILO_QUESTION_MAX, NO_SEAT_NOT_FOUND, keepExchange, type MiloExchange } from '../../lib/interviewsRoom';
import type { KitCompetency } from '../../lib/interviewsKit';
import { adviceWords, evidenceRow, ratingWords, starsOf, type MiloAdvice } from '../../lib/interviewsMiloAdvice';
import {
  RECOMMENDATION_CHOICES, allRated, askFromRecap, bodyOf, clearDraft, draftFrom, emptyDraft, evidenceFor, loadDraft, missingFrom, normalizeDraft, nextStep, openBodyOf, openRecap,
  SCORECARD_STEP_LABELS, SCORECARD_STEPS, previewAdvice, showsMiloRecommendation, othersLine, recapSourceOf, roundCompetencies, previousStep, recommendationVerdict, recapStateLine, recapUrl, reviewedLine, saveDraft, scaleOf, submitScorecard,
  type Draft, type Rating, type RecapBody, type RecapClaim, type ScorecardPageView, type ScorecardStep, type ScorecardVersion,
} from '../../lib/interviewsScorecard';

type Trail = ReturnType<typeof useFlushTrailItems>;

export default function ScorecardPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const base = useFlushTrailItems();
  const { data, error, failure, refresh } = useFetch<{ scorecard: ScorecardPageView }>(id ? `${INTERVIEWS_API}/interviews/${encodeURIComponent(id)}/scorecard` : null);
  const view = data?.scorecard ?? null;
  useCrumbLabel(id, view ? (view.interview.seat === null ? view.interview.candidate.name : `${view.interview.candidate.name}, ${view.interview.round.name}`) : null);
  if (failure?.status === 404) {
    return <RecordNotFound heading="Scorecard" title={NO_SEAT_NOT_FOUND.title} body={NO_SEAT_NOT_FOUND.body} backLabel={NO_SEAT_NOT_FOUND.backLabel} onBack={() => navigate('/interviews')} />;
  }
  if (error && !view) return <UnavailableNotice error={error} what="this scorecard" source="Scorecards are read from the interviews tenant" onRetry={refresh} />;
  if (!view) return <FlushDetailFrame><DetailPage title="Scorecard" breadcrumbs={base}><T size="sm" tone="tertiary">Loading the scorecard…</T></DetailPage></FlushDetailFrame>;
  return <FlushDetailFrame><ScorecardWorkspace key={`${view.interview.id}:${view.mine?.version ?? 0}`} view={view} trail={base} onChanged={refresh} /></FlushDetailFrame>;
}

/** A draft's contents, without when this browser kept it: equal fingerprints need no upload. */
const fingerprint = (d: Draft): string => JSON.stringify({ ...d, savedAt: undefined });

function ScorecardWorkspace({ view, trail, onChanged }: { view: ScorecardPageView; trail: Trail; onChanged: () => void }) {
  const { interview, competencies, mine, limits } = view;
  const basedOn = mine?.version ?? 0;
  const seated = interview.seat !== null;
  // A first version opens the form at once; a submitted one opens read-only until "Correct it".
  const [correcting, setCorrecting] = useState(false);
  const editing = view.canSubmit && (mine === null || correcting);
  const [draft, setDraft] = useState<Draft>(() => loadDraft(interview.id, basedOn) ?? (mine ? draftFrom(mine) : emptyDraft()));
  const [asking, setAsking] = useState<'submit' | 'reason' | 'recap' | null>(null);
  // What the open answered; after a reload the recap step reads it again (GET), since the open is already stored.
  const [recap, setRecap] = useState<RecapBody | null>(null);
  const goTo = (step: ScorecardStep) => setDraft((d) => ({ ...d, step }));
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => { if (editing) saveDraft(interview.id, basedOn, draft); }, [editing, interview.id, basedOn, draft]);
  // The draft is kept on the server for its author too (gap audit 2026-11-20 §5): the server's copy is preferred unless
  // this browser's is newer, a browser draft the server lacks is uploaded once, and every pause in typing saves it.
  const myNotes = useFetch<{ notes: MyNotes }>(seated ? myNotesUrl(interview.id) : null).data?.notes ?? null;
  const serverDraft = useFetch<{ draft: MyDraft }>(seated && view.canSubmit ? myDraftUrl(interview.id) : null).data?.draft ?? null;
  const [draftSync, setDraftSync] = useState<'local' | 'saved' | 'failed' | 'stale'>('local');
  const serverRev = useRef<number | null>(null);
  const skipPush = useRef(false);
  // What the server holds as far as this page knows (ledger C-28): the form is not sent back when it matches, and an
  // untouched form is never sent while the server holds nothing.
  const synced = useRef<string | null>(null);
  const pushDraft = useCallback(async (d: Draft) => {
    if (serverRev.current === null) return;
    const out = await saveServerDraft(interview.id, d, basedOn, serverRev.current);
    if (out.ok) { serverRev.current = out.value.draft?.revision ?? serverRev.current; synced.current = fingerprint(d); setDraftSync('saved'); return; }
    const now = out.value?.draft ?? null;
    if (out.stale && now) {
      // Saved from another window: the form shows what was saved there.
      serverRev.current = now.revision;
      if (now.basedOn === basedOn) { const there = normalizeDraft(now.draft as Partial<Draft>); synced.current = fingerprint(there); skipPush.current = true; setDraft(there); }
      setDraftSync('stale');
      return;
    }
    setDraftSync('failed');
  }, [interview.id, basedOn]);
  useEffect(() => {
    if (!serverDraft || serverRev.current !== null) return;
    const local = loadDraft(interview.id, basedOn);
    const pick = chooseDraft(serverDraft.draft, local, basedOn);
    serverRev.current = pick.revision;
    if (pick.use === 'server' && serverDraft.draft) {
      const there = normalizeDraft(serverDraft.draft.draft as Partial<Draft>);
      synced.current = fingerprint(there); skipPush.current = true; setDraft(there); setDraftSync('saved');
    }
    if (pick.upload && local && serverDraft.canWrite) void pushDraft(local);
  }, [serverDraft, interview.id, basedOn, pushDraft]);
  useEffect(() => {
    if (!editing || serverRev.current === null || !serverDraft?.canWrite) return undefined;
    if (skipPush.current) { skipPush.current = false; return undefined; }
    if (fingerprint(draft) === synced.current || (synced.current === null && isUntouchedDraft(draft))) return undefined;
    const t = setTimeout(() => void pushDraft(draft), SAVE_DELAY_MS);
    return () => clearTimeout(t);
  }, [editing, draft, serverDraft, pushDraft]);
  const draftLine = draftSync === 'failed' ? 'Your draft is kept in this browser; it could not be saved to your account just now.'
    : draftSync === 'stale' ? 'This draft was changed in another window. The form shows what was saved there.'
      : 'Your draft is saved for you alone until you submit.';
  const useNotes = editing && offersNotes(myNotes, draft.summary)
    // In a row of its own: alone in the form's column the button stretched to the full width (journey piece G2).
    ? <Inline gap="sm"><Button variant="secondary" size="sm" onClick={() => setDraft((d) => ({ ...d, summary: myNotes!.body }))} data-testid="interviews-scorecard-use-notes">Use my notes from the interview</Button></Inline>
    : null;
  // Ledger C-5: the server's copy of the abandoned correction goes too, or the next visit brings it back.
  const stopCorrecting = useCallback(() => {
    if (!mine) return;
    const submitted = draftFrom(mine);
    clearDraft(interview.id, basedOn); setDraft(submitted); setCorrecting(false); setAsking(null);
    void abandonServerCorrection(interview.id, submitted, basedOn, serverRev.current, serverDraft?.canWrite === true).then((out) => {
      if (out?.ok) { serverRev.current = out.value.draft?.revision ?? serverRev.current; synced.current = fingerprint(submitted); }
    });
  }, [mine, interview.id, basedOn, serverDraft]);
  // A draft saved while correcting reopens the correction.
  useEffect(() => { if (mine && view.canSubmit && loadDraft(interview.id, basedOn)?.reason) setCorrecting(true); }, [mine, view.canSubmit, interview.id, basedOn]);

  const round = useMemo(() => roundCompetencies(view), [view]);
  // Milo's recap, read once for the whole page: the recap step (after the ratings were recorded), a submitted scorecard,
  // or a reader's view. Never while the person is still rating from their own judgement.
  const pastRating = editing ? draft.step !== 'rate' : (mine !== null || !seated);
  const recapRead = useFetch<{ recap: RecapBody }>(interview.endedAt !== null && pastRating && !recap ? recapUrl(interview.id) : null);
  const recapNow = recap ?? recapRead.data?.recap ?? null;
  // Off by default (ledger C-9): with it off the server computes nothing and nothing of the section renders. The server
  // gives the advice: on the submitted scorecards in the view, or, while this person rates, on their draft's ratings (the
  // advice their version keeps when they submit).
  const shows = showsMiloRecommendation(view) && interview.endedAt !== null && pastRating && recapRead.failure?.status !== 404;
  const draftKey = editing && shows ? JSON.stringify(draft.ratings) : null;
  const [preview, setPreview] = useState<{ key: string; advice: MiloAdvice | null } | null>(null);
  useEffect(() => {
    if (draftKey === null) return;
    let live = true;
    void previewAdvice(interview.id, JSON.parse(draftKey) as Record<string, number | null>).then((advice) => { if (live) setPreview({ key: draftKey, advice }); });
    return () => { live = false; };
  }, [draftKey, interview.id, recapNow?.state]);
  const advice = !shows ? null : editing ? (preview?.key === draftKey ? preview.advice : null) : view.advice ?? null;
  const advicePill = advice ? <MiloAdvicePill advice={advice} /> : null;
  const missing = missingFrom(draft, competencies, limits, basedOn > 0, round.required);
  const status = roundStatus(interview.state);

  const prompts = useMemo<ComposerPrompt[]>(() => {
    const scope = `interviews-scorecard:${interview.id}`;
    if (asking === 'reason') {
      return [{
        id: `${scope}:reason:${basedOn}`, scope, eyebrow: 'Correct your scorecard', title: `${interview.candidate.name}, ${interview.round.name}`, kind: 'text',
        question: 'Why are you correcting it? Your reason is kept with the new version, and the version you submitted stays readable.',
        placeholder: 'Your reason, in a sentence',
        onAnswer: async (a) => {
          const reason = a.kind === 'text' ? a.text.trim() : '';
          if (!reason) return { error: 'Say why in a sentence.' };
          if (reason.length > limits.reasonChars) return { error: `Keep the reason under ${limits.reasonChars} characters.` };
          setDraft((d) => ({ ...(d.reason ? d : draftFrom(mine!)), reason }));
          setCorrecting(true);
          setAsking(null);
          return { receipt: 'Correcting' };
        },
      }];
    }
    if (asking === 'recap') {
      return [{
        id: `${scope}:recap:${basedOn}`, scope, eyebrow: 'Milo\'s recap', title: `${interview.candidate.name}, ${interview.round.name}`, kind: 'choice',
        question: basedOn > 0
          ? 'If this is the first time you open Milo\'s recap for this round, your ratings will be recorded as they stand before it is shown. A rating you change afterwards shows on the scorecard as changed after the recap.'
          : 'Your ratings will be recorded as they stand before Milo\'s recap is shown. You can still change them afterwards; the scorecard will show that they changed after the recap.',
        options: [{ id: 'open', label: 'Continue to the recap', emphasis: 'primary' }, { id: 'keep', label: 'Keep rating' }],
        onAnswer: async (a) => {
          if (!('optionId' in a) || a.optionId !== 'open') { setAsking(null); return { receipt: 'Still rating' }; }
          const out = await openRecap(interview.id, openBodyOf(draft, competencies));
          setAsking(null);
          if (!out.ok) { setProblem(out.error); return { error: out.error }; }
          setRecap(out.recap);
          setDraft((d) => ({ ...d, recapOpened: true, step: 'recap' }));
          return { receipt: 'Ratings recorded' };
        },
      }];
    }
    if (asking === 'submit') {
      return [{
        id: `${scope}:submit:${basedOn}`, scope, eyebrow: basedOn > 0 ? 'Submit the correction' : 'Submit your scorecard', title: `${interview.candidate.name}, ${interview.round.name}`,
        kind: 'choice', fields: [{ label: 'Recommendation', value: draft.recommendation ? RECOMMENDATION_LABELS[draft.recommendation] : '—' }],
        question: basedOn > 0
          ? 'Submit this as a new version? It cannot be edited afterwards; your earlier version stays readable.'
          : 'Submit your scorecard? It cannot be edited afterwards. A later correction is a new version with a reason.',
        options: [{ id: 'submit', label: 'Submit', emphasis: 'primary' }, { id: 'keep', label: 'Keep editing' }],
        onAnswer: async (a) => {
          if (!('optionId' in a) || a.optionId !== 'submit') { setAsking(null); return { receipt: 'Still editing' }; }
          const out = await submitScorecard(interview.id, bodyOf(draft, competencies, basedOn, (view.redFlags ?? []).map((f) => f.text)));
          if (!out.ok) {
            setProblem(out.error);
            setAsking(null);
            if (out.stale) onChanged();
            return { error: out.error };
          }
          clearDraft(interview.id, basedOn);
          setAsking(null);
          onChanged();
          return { receipt: 'Submitted' };
        },
      }];
    }
    return [];
  }, [asking, basedOn, competencies, draft, interview, limits.reasonChars, mine, onChanged]);

  const setRating = (cid: string, v: number | null) => setDraft((d) => ({ ...d, ratings: { ...d.ratings, [cid]: (v as Rating | null) } }));
  const setNote = (cid: string, v: string) => setDraft((d) => ({ ...d, notes: { ...d.notes, [cid]: v } }));

  const rated = allRated(draft, round.required);
  const deck = <ComposerPromptDeck prompts={prompts} scope={`interviews-scorecard:${interview.id}`} data-testid="interviews-scorecard-ask" />;
  const correctingLine = draft.reason && basedOn > 0
    ? <T size="sm" tone="secondary" data-testid="interviews-scorecard-reason">{`Correcting version ${basedOn}. Your reason: ${draft.reason}`}</T> : null;
  const problemLine = problem ? <T size="sm" tone="danger" role="alert" data-testid="interviews-scorecard-problem">{problem}</T> : null;

  const rateStep = (
    <Stack gap="md" data-testid="interviews-scorecard-form">
      {correctingLine}
      <T size="sm" tone="secondary">Rate each competency this round judges from your own judgement first. Milo&apos;s recap comes next, then your recommendation.</T>
      {[...round.required.map((c) => ({ c, optional: false })), ...round.optional.map((c) => ({ c, optional: true }))].map(({ c, optional }) => (
        <DetailSection key={c.id} variant="heading" as="h2" title={c.name} hint={optional ? `Optional in this round. ${c.lookFor}` : c.lookFor}
          data-testid={optional ? 'interviews-scorecard-optional' : 'interviews-scorecard-required'}>
          <Stack gap="sm">
            <RatingInput label={`Your rating for ${c.name}`} required={!optional} value={draft.ratings[c.id] ?? null} onChange={(v) => setRating(c.id, v)} options={scaleOf(c)}
              {...(optional ? { notRatedLabel: 'Not seen in this round' } : {})} data-testid="interviews-scorecard-rating" />
            {draft.ratings[c.id] ? <RatingStars rating={draft.ratings[c.id]!} /> : null}
            {/* A note goes with a rating: an optional competency left unseen has none to support. */}
            {(!optional || !!draft.ratings[c.id]) && (
              <FormField label={`Note on ${c.name}`} hint="Optional: what you saw or heard that supports the rating.">
                {({ labelId: _labelId, ...wiring }) => (
                  <Textarea {...wiring} minRows={2} autoResize value={draft.notes[c.id] ?? ''} maxLength={limits.noteChars}
                    onChange={(e) => setNote(c.id, e.target.value)} data-testid="interviews-scorecard-note" />
                )}
              </FormField>
            )}
          </Stack>
        </DetailSection>
      ))}
      {!!view.redFlags?.length && <RedFlagsSeen flags={view.redFlags} seen={draft.redFlagsSeen ?? []}
        onToggle={(text) => setDraft((d) => ({ ...d, redFlagsSeen: toggleSeenFlag(d.redFlagsSeen ?? [], text, view.redFlags!.map((f) => f.text)) }))} />}
      <Stack gap="sm">
        {!rated && <T size="sm" tone="secondary" data-testid="interviews-scorecard-missing">{missing[0]}</T>}
        {problemLine}
        <T size="xs" tone={draftSync === 'failed' || draftSync === 'stale' ? 'danger' : 'tertiary'} aria-live="polite" data-testid="interviews-scorecard-draft-state">{draftLine}</T>
        {deck}
        <Inline gap="sm">
          <Button size="sm" variant="primary" disabled={!rated || asking !== null} data-testid="interviews-scorecard-to-recap"
            onClick={() => { setProblem(null); if (draft.recapOpened) goTo('recap'); else setAsking('recap'); }}>Continue to the recap</Button>
          {correcting && (
            <Button size="sm" variant="ghost" data-testid="interviews-scorecard-cancel-correction"
              onClick={stopCorrecting}>Stop correcting</Button>
          )}
        </Inline>
      </Stack>
    </Stack>
  );

  const recapStep = (
    <Stack gap="md" data-testid="interviews-scorecard-recap-step">
      {correctingLine}
      {advicePill}
      <RecapView recap={recapNow} error={recapRead.error} hidden={false} competencies={round.required} ratings={draft.ratings} />
      <AskFromRecap interviewId={interview.id} />
      <Inline gap="sm">
        <Button size="sm" variant="secondary" data-testid="interviews-scorecard-back-to-ratings" onClick={() => goTo(previousStep('recap'))}>Back to my ratings</Button>
        <Button size="sm" variant="primary" data-testid="interviews-scorecard-to-decide" onClick={() => goTo(nextStep('recap'))}>Continue</Button>
      </Inline>
    </Stack>
  );

  const decideStep = (
    <Stack gap="md" data-testid="interviews-scorecard-decide-step">
      {correctingLine}
      {advicePill}
      <DetailSection variant="heading" as="h2" title="Your recommendation" hint="Your own judgement of this round.">
        <Stack gap="sm">
          <RadioGroup<Recommendation | ''> name={`recommendation-${interview.id}`} orientation="horizontal" value={draft.recommendation ?? ''}
            onChange={(v) => setDraft((d) => ({ ...d, recommendation: v || null }))} options={[...RECOMMENDATION_CHOICES]} data-testid="interviews-scorecard-recommendation" />
          {useNotes}
          <FormField label="Summary" required hint="A few sentences another interviewer could read on their own.">
            {({ labelId: _labelId, ...wiring }) => (
              <Textarea {...wiring} minRows={3} autoResize value={draft.summary} maxLength={limits.summaryChars}
                onChange={(e) => setDraft((d) => ({ ...d, summary: e.target.value }))} data-testid="interviews-scorecard-summary" />
            )}
          </FormField>
        </Stack>
      </DetailSection>
      <Stack gap="sm">
        {missing.length > 0 && <T size="sm" tone="secondary" data-testid="interviews-scorecard-missing">{missing.join(' ')}</T>}
        {problemLine}
        <T size="xs" tone={draftSync === 'failed' || draftSync === 'stale' ? 'danger' : 'tertiary'} aria-live="polite" data-testid="interviews-scorecard-draft-state">{draftLine}</T>
        {deck}
        <Inline gap="sm">
          <Button size="sm" variant="primary" disabled={missing.length > 0 || asking !== null} data-testid="interviews-scorecard-submit"
            onClick={() => { setProblem(null); setAsking('submit'); }}>{basedOn > 0 ? 'Submit the correction' : 'Submit'}</Button>
          <Button size="sm" variant="ghost" data-testid="interviews-scorecard-back-to-recap" onClick={() => goTo(previousStep('decide'))}>Back to the recap</Button>
          {correcting && (
            <Button size="sm" variant="ghost" data-testid="interviews-scorecard-cancel-correction"
              onClick={stopCorrecting}>Stop correcting</Button>
          )}
        </Inline>
      </Stack>
    </Stack>
  );

  const form = draft.step === 'recap' ? recapStep : draft.step === 'decide' ? decideStep : rateStep;

  const lockedLine = reviewedLine(interview.state, mine !== null);
  const mineTab = editing ? form : mine ? (
    <Stack gap="md">
      {advicePill}
      {lockedLine && <T size="sm" tone="secondary" wrap data-testid="interviews-scorecard-reviewed-line">{lockedLine}</T>}
      <ComposerPromptDeck prompts={prompts} scope={`interviews-scorecard:${interview.id}`} data-testid="interviews-scorecard-ask" />
      <ScorecardReadout card={mine} competencies={competencies} recap={recapNow} flags={view.redFlags} testId="interviews-scorecard-mine" />
    </Stack>
  ) : (
    <EmptyState title="No scorecard yet" description={view.refusal ?? 'You have not submitted a scorecard for this round.'} />
  );

  const othersNote = othersLine(view);
  const othersTab = (
    <Stack gap="md" data-testid="interviews-scorecard-others">
      {!seated && advicePill}
      {othersNote && <T size="sm" tone="secondary" data-testid="interviews-scorecard-others-line">{othersNote}</T>}
      {view.others.map((s) => (
        <Stack key={s.id} gap="sm">
          <ScorecardReadout card={s} competencies={competencies} round={s.round} flags={s.interviewId === interview.id ? view.redFlags : undefined} testId="interviews-scorecard-other" />
          {s.earlier.length > 0 && <Versions versions={s.earlier} competencies={competencies} />}
        </Stack>
      ))}
      {!seated && interview.endedAt !== null && (
        <RecapView recap={recapNow} error={recapRead.error} hidden={recapRead.failure?.status === 404} competencies={round.required} ratings={null} />
      )}
    </Stack>
  );

  const tabs = seated
    ? [
      { id: 'mine', label: 'Your scorecard', testId: 'interviews-scorecard-tab-mine', content: mineTab },
      ...(mine && mine.earlier.length ? [{ id: 'versions', label: 'Earlier versions', badge: mine.earlier.length, testId: 'interviews-scorecard-tab-versions', content: <Versions versions={mine.earlier} competencies={competencies} /> }] : []),
      { id: 'others', label: 'Other scorecards', badge: view.others.length || undefined, testId: 'interviews-scorecard-tab-others', content: othersTab },
    ]
    : [{ id: 'others', label: 'Scorecards', badge: view.others.length || undefined, testId: 'interviews-scorecard-tab-others', content: othersTab }];

  return (
    <DetailPage data-testid="interviews-scorecard" title={seated ? `${interview.candidate.name}, ${interview.round.name}` : interview.candidate.name} breadcrumbs={trail}
      badge={<Chip tone={status.tone} size="sm" data-testid="interviews-scorecard-state">{status.label}</Chip>}
      meta={<MetaLine size="sm" items={[
        interview.opening.title, `${ROUND_TYPE_LABELS[interview.round.type]}, ${interview.round.minutes} minutes`,
        mine ? `Your scorecard is in (version ${mine.version})` : seated ? (view.refusal ?? 'Your scorecard is due') : 'You read the submissions here',
      ]} />}
      actions={mine && view.canSubmit && !correcting
        ? <Button size="sm" variant="secondary" disabled={asking !== null} data-testid="interviews-scorecard-correct" onClick={() => setAsking('reason')}>Correct it</Button>
        : undefined}
      tabs={tabs} />
  );
}

/**
 * One submitted scorecard, read-only: the three steps it went through, then each competency's rating as stars beside its
 * anchor sentence and note (and, on the viewer's own, Milo's evidence for it), the summary and the decision in words.
 */
function ScorecardReadout({ card, competencies, round, recap, flags, testId }: {
  card: ScorecardVersion; competencies: readonly KitCompetency[]; round?: string; recap?: RecapBody | null; flags?: readonly KitRedFlag[]; testId: string;
}) {
  const kit = new Map(competencies.map((c) => [c.id, c]));
  const when = dateLabel(card.submittedAt, Date.now(), undefined, true);
  return (
    <DetailSection variant="heading" as="h2" title={round ? `${card.interviewer.name}, ${round}` : card.interviewer.name} data-testid={testId}
      hint={<MetaLine size="sm" items={[`Version ${card.version}`, `Submitted ${when}`, ...(card.correctionReason ? [`Corrected: ${card.correctionReason}`] : [])]} />}>
      <Stack gap="md">
        <Inline gap="lg" align="center" wrap>
          <WorkflowStepper aria-label="The steps of a scorecard" data-testid="interviews-scorecard-steps"
            steps={SCORECARD_STEPS.map((id, i) => ({ step: i + 1, label: SCORECARD_STEP_LABELS[id], done: true, active: false }))} />
          <Chip tone={recommendationTone(card.recommendation)} size="sm" data-testid="interviews-scorecard-verdict">{recommendationVerdict(card.recommendation)}</Chip>
        </Inline>
        {card.ratings.map((r) => {
          const anchor = r.anchor ?? kit.get(r.competencyId)?.anchors[r.rating] ?? null;
          return (
            <Stack key={r.competencyId} gap="xs" data-testid="interviews-scorecard-rated">
              <Inline gap="md" align="center" wrap>
                <T size="sm" weight="medium">{r.competency}</T>
                <RatingStars rating={r.rating} anchor={anchor} />
              </Inline>
              {r.note && <T size="sm" wrap>{r.note}</T>}
              {recap?.state === 'ready' && <EvidenceList claims={evidenceFor(recap, r.competencyId)} />}
            </Stack>
          );
        })}
        <T size="sm" data-testid="interviews-scorecard-summary">{card.summary}</T>
        {!!card.redFlagsSeen?.length && <RedFlagsSeen flags={readoutFlags(card.redFlagsSeen, flags)} seen={card.redFlagsSeen} />}
      </Stack>
    </DetailSection>
  );
}

/**
 * "Red flags seen" (a board round whose questions carry red flags): a checkbox per flag, grouped. The form ticks them
 * (`onToggle`); a submitted scorecard lists the ones its author ticked. (Not the library's ChecklistSection: it strikes a
 * ticked item through as done, which reads as dismissed; queued in docs/ui-components-queue.md.) Never scored, and not
 * part of Milo's recommendation.
 */
function RedFlagsSeen({ flags, seen, onToggle }: { flags: readonly KitRedFlag[]; seen: readonly string[]; onToggle?: (text: string) => void }) {
  const groups = redFlagGroups(onToggle ? flags : flags.filter((f) => seen.includes(f.text)));
  return (
    <DetailSection variant="heading" as={onToggle ? 'h2' : 'h3'} title="Red flags seen" data-testid="interviews-scorecard-red-flags"
      hint={onToggle ? 'Tick what this candidate’s design showed. It goes with your scorecard and is not scored.' : undefined}>
      <Stack gap="sm">
        {groups.map((g) => (
          <Stack key={g.group} gap="xs" data-testid="interviews-scorecard-red-flag-group">
            <T size="xs" weight="medium" tone="secondary">{g.label}</T>
            {g.items.map((text) => (onToggle
              // The box first, its label beside it (a native label: clicking the words ticks the box).
              ? <FormField key={text} label={text} layout="inline-start">
                  {({ id, labelId }) => <Checkbox id={id} aria-labelledby={labelId} checked={seen.includes(text)} onChange={() => onToggle(text)} />}
                </FormField>
              : <T key={text} size="sm" wrap>{`• ${text}`}</T>))}
          </Stack>
        ))}
      </Stack>
    </DetailSection>
  );
}

function Versions({ versions, competencies }: { versions: readonly ScorecardVersion[]; competencies: readonly KitCompetency[] }) {
  return (
    <Stack gap="md" data-testid="interviews-scorecard-versions">
      {[...versions].reverse().map((v) => <ScorecardReadout key={v.id} card={v} competencies={competencies} testId="interviews-scorecard-version" />)}
    </Stack>
  );
}


/**
 * Milo's recap, per competency in the kit's order: the viewer's own rating as stars (in the scorecard's recap step) beside
 * Milo's evidence, each row the quote itself with its transcript line, or "Nothing was said about this". Read-only for the
 * recruiter and the hiring manager (no ratings). No rating, tone or colour is ever attached to Milo's evidence.
 */
function RecapView({ recap, error, hidden, competencies, ratings }: {
  recap: RecapBody | null; error: string | null | undefined; hidden: boolean; competencies: readonly KitCompetency[]; ratings: Draft['ratings'] | null;
}) {
  const readers = ratings === null;
  // A reader who may not read it (the round has not ended) gets nothing drawn.
  if (hidden) return null;
  const body = (() => {
    if (error && !recap) return <T size="sm" tone="secondary">Milo&apos;s recap could not be loaded. Reload the page to try again.</T>;
    if (!recap) return <T size="sm" tone="tertiary">Loading Milo&apos;s recap…</T>;
    const line = recapStateLine(recap, readers);
    if (line) return <T size="sm" tone="secondary" data-testid="interviews-recap-state">{line}</T>;
    return (
      <Stack gap="md">
        {competencies.map((c) => {
          const mine = ratings?.[c.id] ?? null;
          const evidence = evidenceFor(recap, c.id);
          return (
            <DetailSection key={c.id} variant="heading" title={c.name} data-testid="interviews-recap-competency">
              <Stack gap="sm">
                {!readers && <KeyValue items={[
                  { label: 'Your rating', value: mine ? <RatingStars rating={mine} anchor={c.anchors[mine]} /> : 'Not rated', muted: !mine },
                ]} />}
                {/* Evidence is multiline content; KeyValue's single-line values inherit nowrap and clip expanded quotes. */}
                <EvidenceList claims={evidence} />
              </Stack>
            </DetailSection>
          );
        })}
      </Stack>
    );
  })();
  return (
    <DetailSection variant="heading" title="Milo's recap" data-testid="interviews-recap"
      hint="What the candidate said about each competency, each with the line of the transcript it comes from.">
      {body}
    </DetailSection>
  );
}

/** Under the recap, for a seat that has opened it: ask Milo where something was said. Private to the asker; the exchanges last this visit. */
function AskFromRecap({ interviewId }: { interviewId: string }) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [kept, setKept] = useState<MiloExchange[]>([]);
  const asked = useRef(0);
  const send = useCallback(async () => {
    const question = value.replace(/\s+/g, ' ').trim();
    if (!question || busy) return;
    setBusy(true);
    setError(null);
    const out = await askFromRecap(interviewId, question.slice(0, MILO_QUESTION_MAX));
    setBusy(false);
    if (!out.ok) { setError(out.error); return; }
    setValue('');
    setKept((k) => keepExchange(k, question, out.body, `recap-ask-${++asked.current}`));
  }, [value, busy, interviewId]);
  const [latest, ...earlier] = kept;
  return (
    <DetailSection variant="heading" title="Ask Milo where something was said" data-testid="interviews-recap-ask"
      hint="Only you see this. Milo finds what was said, and where; it does not judge the candidate.">
      <Stack gap="sm">
        <ChatComposer value={value} onChange={(v) => setValue(v.slice(0, MILO_QUESTION_MAX))} onSubmit={() => { void send(); }} disabled={busy}
          placeholder="Where did they talk about testing?" submitLabel="Ask" aria-label="Your question for Milo" />
        {busy && <T size="xs" tone="tertiary">Milo is looking…</T>}
        {error && <T size="xs" tone="danger" role="alert" wrap>{error}</T>}
        {latest && <RecapExchangeView interviewId={interviewId} exchange={latest} />}
        {earlier.length > 0 && (
          <Disclosure density="compact" summary={<T size="xs" tone="secondary">{`Earlier questions (${earlier.length})`}</T>}>
            <Stack gap="md">{earlier.map((x) => <RecapExchangeView key={x.key} interviewId={interviewId} exchange={x} />)}</Stack>
          </Disclosure>
        )}
      </Stack>
    </DetailSection>
  );
}

function RecapExchangeView({ interviewId, exchange }: { interviewId: string; exchange: MiloExchange }) {
  return (
    <Stack gap="xs" data-testid="interviews-recap-ask-answer">
      <T size="xs" tone="tertiary" wrap>{exchange.question}</T>
      {exchange.answer ? (
        <>
          <T size="sm" wrap>{exchange.answer.text}</T>
          {exchange.answer.sources.length > 0 && (
            <Stack as="ul" gap="xs">
              {/* The record's clock, not the wall clock, linking to the record (E4 #38). */}
              {exchange.answer.sources.map((s) => {
                const src = recapSourceOf(s);
                return <T as="li" key={s.seq} size="xs" tone="secondary" wrap data-testid="interviews-recap-ask-source">
                  {src.label}{src.clock !== null && <>{' at '}<AppLink to={`${recordPath(interviewId)}?at=${src.seconds}`} data-testid="interviews-recap-ask-source-at">{src.clock}</AppLink></>}{`: “${s.quote}”`}
                </T>;
              })}
            </Stack>
          )}
        </>
      ) : <T size="sm" tone="secondary" wrap>{exchange.line ?? ''}</T>}
    </Stack>
  );
}

/** A rating at a glance: stars on the kit's scale, then "3 of 4" and the anchor in words (what a screen reader reads). */
function RatingStars({ rating, anchor }: { rating: number; anchor?: string | null }) {
  return (
    <Inline gap="sm" align="center" data-testid="interviews-scorecard-stars">
      <T size="lg" tone="warning" aria-hidden>{starsOf(rating)}</T>
      <T size="sm" tone="secondary" data-testid="interviews-scorecard-anchor">{anchor ? `${ratingWords(rating)}: ${anchor}` : ratingWords(rating)}</T>
    </Inline>
  );
}

/** Milo's evidence for one competency, closed until opened: each row is the quote and its line; a row expands only when there is more to read. */
function EvidenceList({ claims }: { claims: readonly RecapClaim[] }) {
  if (claims.length === 0) return <T size="sm" tone="tertiary">Nothing was said about this</T>;
  return (
    <Disclosure density="compact" data-testid="interviews-recap-evidence"
      summary={<T size="xs" tone="secondary">{`Milo's evidence (${claims.length} ${claims.length === 1 ? 'quote' : 'quotes'})`}</T>}>
    <Stack gap="xs">
      {claims.map((c) => {
        const row = evidenceRow(c);
        const line = (
          <Inline gap="sm" align="center" wrap={false}>
            <T size="xs" tone="tertiary" tabular>{row.where}</T>
            <T size="sm" truncate>{`“${row.quote}”`}</T>
          </Inline>
        );
        const key = `${row.where}:${row.quote}:${c.text}`;
        if (!row.expandable) return <Stack key={key} gap="xs" data-testid="interviews-recap-claim">{line}</Stack>;
        return (
          <Disclosure key={key} variant="plain" summary={line} data-testid="interviews-recap-claim">
            <Stack gap="xs">
              {row.fullQuote && <T size="sm" wrap data-testid="interviews-recap-full-quote">{`“${row.fullQuote}”`}</T>}
              {row.context && <T size="sm" tone="secondary" wrap>{row.context}</T>}
            </Stack>
          </Disclosure>
        );
      })}
    </Stack>
    </Disclosure>
  );
}

/** Milo's recommendation at the top of the scorecard: a green Advance, yellow Inconclusive or red Don't advance pill, or no recommendation. */
function MiloAdvicePill({ advice }: { advice: MiloAdvice }) {
  const words = adviceWords(advice);
  return (
    <Stack gap="xs" data-testid="interviews-scorecard-milo-advice">
      <Inline gap="sm" align="center">
        <T size="lg" weight="semibold">{words.heading}</T>
        {words.pill && <Chip tone={words.pill.tone} size="md">{words.pill.label}</Chip>}
      </Inline>
      <T size="sm" tone="secondary" wrap data-testid="interviews-scorecard-milo-reason">{words.sentence}</T>
    </Stack>
  );
}
