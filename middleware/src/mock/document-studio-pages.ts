// The mock's documents story for Work (lib/document-studio.ts): pages at each
// stage across the initiatives with open or recent calls, written from those
// initiatives' own decisions so they agree with the decision records.
import { clock } from './core/index.js';

export type DocumentTemplateId = 'proposal' | 'retro' | 'brief' | 'decision-record' | 'status-update' | 'blank';
export type SourceKind = 'initiative' | 'decision' | 'work-item' | 'sprint' | 'thread' | 'document';
export interface DocumentSource { kind: SourceKind; id: string; label: string; href: string }
export type DocumentStage = 'draft' | 'in-review' | 'approved';
export interface StudioReply { id: string; body: string; authorId: string; authorName: string; createdAt: string }
export interface StudioComment { id: string; quote: string; body: string; authorId: string; authorName: string; createdAt: string; resolved: boolean; resolvedBy: string | null; replies: StudioReply[] }
export interface StudioReview { id: string; reviewerId: string; reviewerName: string; requestedBy: string; requestedByName: string; due: string; state: 'requested' | 'approved' | 'changes-requested'; note: string | null; createdAt: string; decidedAt: string | null }
const decisionHref = (id: string) => `/iq/decisions/${encodeURIComponent(id)}`;
const projectHref = (id: string) => `/iq/projects/${encodeURIComponent(id)}`;
export interface SeedPage { id: string; projectId: string; workItemId: string | null; title: string; createdBy: string; ageDays: number; stage: DocumentStage; template: DocumentTemplateId;
  markdown: string; sources: DocumentSource[]; comments?: StudioComment[]; reviews?: StudioReview[] }
const src = (kind: SourceKind, id: string, label: string, href: string): DocumentSource => ({ kind, id, label, href });
export const SEEDED_PAGES: SeedPage[] = [
  { id: 'wdoc-3e8c51a0-7d24-4b6f-a913-62f0c4d8e217', projectId: 'p-llm-platform', workItemId: 'wi-llm-e1-s2', title: 'Proposal: Judge model for canary evaluation', createdBy: 'u-mia', ageDays: 3, stage: 'in-review', template: 'proposal',
    markdown: ['# Proposal: Judge model for canary evaluation', '', '## Summary',
      'We propose **Nova Pro with the sample rate halved to 10%** for [Judge model for canary evaluation](/iq/decisions/d-eval-judge-model). It agrees with human labels 82 percent of the time and fits the current evaluation spend.',
      '', '## Context', 'The canary judge scores every sampled answer, so its model sets both the evaluation bill and how far the scores can be trusted.',
      '', '## Options', '1. **Nova Pro, sample rate halved to 10%.** 82 percent agreement with human labels, at the current spend.', '2. **Nova Lite at the current 20% sample rate.** 71 percent agreement, at about a sixth of the cost per judged answer.',
      '', '## Recommendation', 'Nova Pro at 10%. Eleven points of agreement matter more than sample volume: a judge that disagrees with people three times in ten cannot gate a rollout.',
      '', '## Already settled', '- [Standardize on Nova Pro](/iq/decisions/d-nova): Nova Pro is the default for every agent, with Nova Lite allowed for routing and classification steps that pass the same golden set.',
      '', '## Sources', '- [LLM Application Platform](/iq/projects/p-llm-platform)', '- [Judge model for canary evaluation](/iq/decisions/d-eval-judge-model)', '- [Standardize on Nova Pro](/iq/decisions/d-nova)'].join('\n'),
    sources: [src('initiative', 'p-llm-platform', 'LLM Application Platform', projectHref('p-llm-platform')), src('decision', 'd-eval-judge-model', 'Judge model for canary evaluation', decisionHref('d-eval-judge-model')), src('decision', 'd-nova', 'Standardize on Nova Pro', decisionHref('d-nova'))],
    comments: [{ id: 'c-judge-1', quote: 'Eleven points of agreement matter more than sample volume', body: 'Halving the sample means a regression that hits 5% of answers takes twice as long to show. Say how long.', authorId: 'u-vera', authorName: 'Vera Green', createdAt: clock.hoursAgo(30), resolved: false, resolvedBy: null, replies: [] }],
    reviews: [{ id: 'rv-judge-1', reviewerId: 'u-vera', reviewerName: 'Vera Green', requestedBy: 'u-mia', requestedByName: 'Mia Singh', due: clock.daysAgo(-3).slice(0, 10), state: 'requested', note: 'Needs a yes before the canary goes live.', createdAt: clock.daysAgo(2), decidedAt: null }] },
  { id: 'wdoc-9a17d4c2-5e80-4f3b-b6d1-0c4e2a7f8b93', projectId: 'p-inference-platform', workItemId: 'wi-inf-e1-b3', title: 'Brief: warm floor or scale-to-zero for tier-1 models', createdBy: 'u-mia', ageDays: 1, stage: 'draft', template: 'brief',
    markdown: ['# Brief: warm floor or scale-to-zero for tier-1 models', '', '## Where it stands',
      'Tier-1 models scale to zero after 15 minutes idle, and the next request pays a 40 to 90 second cold start against a 2.5-second p99 SLO. The cold-start bug waits on [Warm floor or scale-to-zero for tier-1 models](/iq/decisions/d-inference-warm-floor).',
      '', '## Options', '| Option | Cost | Meets the SLO |', '|---|---|---|', '| Warm floor, one replica per model | about $380 a month per model | Yes |', '| Bake weights into the image | none standing | No, about 20 s loads |', '| Keep scale-to-zero | none | No, 40 to 90 s |',
      '', '## Asks', '- The teams that own the SLO say whether a 20-second first request is acceptable for tier-1.',
      '', '## Sources', '- [Inference Platform](/iq/projects/p-inference-platform)', '- [Warm floor or scale-to-zero for tier-1 models](/iq/decisions/d-inference-warm-floor)'].join('\n'),
    sources: [src('initiative', 'p-inference-platform', 'Inference Platform', projectHref('p-inference-platform')), src('decision', 'd-inference-warm-floor', 'Warm floor or scale-to-zero for tier-1 models', decisionHref('d-inference-warm-floor'))] },
  { id: 'wdoc-5c2b8e71-0f46-4a9d-8e35-d71a6b04c2f8', projectId: 'p-observability', workItemId: null, title: 'Decision: Self-hosted OTel collectors over vendor agents', createdBy: 'u-nora', ageDays: 9, stage: 'approved', template: 'decision-record',
    markdown: ['# Decision: Self-hosted OTel collectors over vendor agents', '', '**Status:** decided by Nora DaSilva · [Self-hosted OTel collectors over vendor agents](/iq/decisions/d-otel-vendor)',
      '', '## Context', 'Every service already emits OpenTelemetry with W3C trace context ([Adopt OpenTelemetry](/iq/decisions/d-otel)). The question was who runs the pipeline between the SDKs and the backend.',
      '', '## Decision', 'Self-hosted OpenTelemetry collectors in an agent and gateway topology, exporting OTLP to the current backend.',
      '', '## Consequences', '- Switching backends is a collector config change, not a redeploy of every service.', '- The platform team owns collector upgrades and capacity.',
      '', '## Sources', '- [Observability Platform](/iq/projects/p-observability)', '- [Self-hosted OTel collectors over vendor agents](/iq/decisions/d-otel-vendor)', '- [Adopt OpenTelemetry](/iq/decisions/d-otel)'].join('\n'),
    sources: [src('initiative', 'p-observability', 'Observability Platform', projectHref('p-observability')), src('decision', 'd-otel-vendor', 'Self-hosted OTel collectors over vendor agents', decisionHref('d-otel-vendor')), src('decision', 'd-otel', 'Adopt OpenTelemetry', decisionHref('d-otel'))],
    reviews: [{ id: 'rv-otel-1', reviewerId: 'u-vera', reviewerName: 'Vera Green', requestedBy: 'u-nora', requestedByName: 'Nora DaSilva', due: clock.daysAgo(5).slice(0, 10), state: 'approved', note: 'Approved. Link it from the runbook.', createdAt: clock.daysAgo(8), decidedAt: clock.daysAgo(6) }] },
  { id: 'wdoc-1f6d0b38-c2a9-4e57-9d84-3b5e7a1c6f20', projectId: 'p-auth-migration', workItemId: null, title: 'Decision: Sunset legacy auth service', createdBy: 'u-vera', ageDays: 21, stage: 'approved', template: 'decision-record',
    markdown: ['# Decision: Sunset legacy auth service', '', '**Status:** decided by Vera Green · [Sunset legacy auth service](/iq/decisions/d-legacy-auth)',
      '', '## Decision', 'Move every service to Cognito with the BFF holding tokens server-side, and delete the SAML shim once the last tenant has cut over.',
      '', '## Consequences', '- Every tenant moves with the single-tenant cutover runbook (see the Tenant cutover plan).', '- The order of tenants is its own call: [Cutover order for legacy SSO tenants](/iq/decisions/d-cognito-cutover).',
      '', '## Sources', '- [Auth Migration](/iq/projects/p-auth-migration)', '- [Sunset legacy auth service](/iq/decisions/d-legacy-auth)'].join('\n'),
    sources: [src('initiative', 'p-auth-migration', 'Auth Migration', projectHref('p-auth-migration')), src('decision', 'd-legacy-auth', 'Sunset legacy auth service', decisionHref('d-legacy-auth'))] },
];

