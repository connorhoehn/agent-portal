// Author: records who approves a definition's steps (a new version) and
// dry-runs or re-runs workflows. Definitions themselves are written where they
// live (Bots, the Agent library, Runbooks, Assessment); authoring inside
// Pipelines is planned work (ledger PL-2). An operator promotes a workflow.
// Scoped to the pipelines tenant.
permit (
  principal,
  action in [
    OrgIQ::Action::"ViewPipelines",
    OrgIQ::Action::"AuthorDefinition",
    OrgIQ::Action::"RunPipeline",
    // Mint a voice navigator session: reads and navigation only in this tenant
    // (docs/voice-navigator-gaps.md Q1); each tool is gated by its own read's action.
    OrgIQ::Action::"VoiceNavigate"
  ],
  resource
)
when { principal.role == "author" && principal has tenant && principal.tenant == "pipelines" };

// Separation of duties: an author never approves a step of a definition they
// wrote, never cancels someone else's run, and never configures the tenant.
forbid (
  principal,
  action in [
    OrgIQ::Action::"ApproveStep",
    OrgIQ::Action::"CancelRun",
    OrgIQ::Action::"ManagePipelineConfig"
  ],
  resource
)
when { principal.role == "author" };
