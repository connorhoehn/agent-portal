// Moderator: everything a participant can do, plus managing the tenant's
// spaces — creating and archiving channels, curating teams, and deciding what
// happens to call recordings. Tenant-wide configuration (retention, who may
// start a room, integrations) stays the community admin's.
// Scoped to the social tenant.
permit (
  principal,
  action in [
    OrgIQ::Action::"ViewSocial",
    OrgIQ::Action::"PostMessage",
    OrgIQ::Action::"StartCall",
    OrgIQ::Action::"ManageChannels",
    OrgIQ::Action::"ManageTeams",
    OrgIQ::Action::"ManageRecordings",
    // Mint a voice navigator session (docs/voice-navigator-spec.md §6). Each tool the
    // voice runs is then gated by the action of the button it stands in for.
    OrgIQ::Action::"VoiceNavigate",
    // Invite the call assistant (Milo) into a Social call you hold a seat in (POST /api/calls/:callId/assistant/invite;
    // ledger S-6, Social's calls run on the turn owner since M-6). The route also needs the seat and a Social lobby.
    OrgIQ::Action::"InviteMeetingAssistant"
  ],
  resource
)
when { principal.role == "moderator" && principal has tenant && principal.tenant == "social" };

// The tenant's configuration is a community-admin decision, not a moderator one.
forbid (
  principal,
  action == OrgIQ::Action::"ManageSocialConfig",
  resource
)
when { principal.role == "moderator" };
