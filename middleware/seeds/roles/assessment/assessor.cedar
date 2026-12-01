// Assessor: does the day-to-day scoring work — reads evidence, scores
// dimensions, runs the scoring/drafting agents, manages submission intake.
// Drafts stories and proposes N/A exceptions, but approving either kind of
// consequential decision (an exception, a published report) is a lead's call.
// Scoped to the assessment tenant.
permit (
  principal,
  action in [
    OrgIQ::Action::"ViewAssessment",
    OrgIQ::Action::"ScoreAssessment",
    OrgIQ::Action::"ManageSubmissions",
    OrgIQ::Action::"RunAssessmentAgent",
    OrgIQ::Action::"Search",
    OrgIQ::Action::"LabelFeedback",
    // Mint a voice navigator session: reads and navigation only in this tenant
    // (docs/voice-navigator-gaps.md Q1); each tool is gated by its own read's action.
    OrgIQ::Action::"VoiceNavigate"
  ],
  resource
)
when { principal.role == "assessor" && principal has tenant && principal.tenant == "assessment" };

// Separation of duties: an assessor never approves their own N/A exception
// proposal, and never publishes a report. Both are a lead-assessor decision.
// Nor archives a team or resets its assessment (AT-3): those are for the
// lead assessor and the program lead.
forbid (
  principal,
  action in [
    OrgIQ::Action::"ApproveException",
    OrgIQ::Action::"PublishReport",
    OrgIQ::Action::"ManageTeamLifecycle"
  ],
  resource
)
when { principal.role == "assessor" };
