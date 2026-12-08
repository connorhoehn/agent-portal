// Participant: a member of the social tenant. Reads the tenant, posts in the
// channels and DMs they belong to, and starts or joins calls. Creating and
// moderating channels, teams and recordings is a moderator's call.
// Scoped to the social tenant.
permit (
  principal,
  action in [
    OrgIQ::Action::"ViewSocial",
    OrgIQ::Action::"PostMessage",
    OrgIQ::Action::"StartCall",
    // Mint a voice navigator session (docs/voice-navigator-spec.md §6). Each tool the
    // voice runs is then gated by the action of the button it stands in for.
    OrgIQ::Action::"VoiceNavigate",
    // Invite the call assistant (Milo) into a Social call you hold a seat in (POST /api/calls/:callId/assistant/invite;
    // ledger S-6, Social's calls run on the turn owner since M-6). The route also needs the seat and a Social lobby.
    OrgIQ::Action::"InviteMeetingAssistant"
  ],
  resource
)
when { principal.role == "participant" && principal has tenant && principal.tenant == "social" };

// Separation of duties: a participant never manages the spaces they post in —
// channels, teams and the recordings made in them are moderated by someone else.
forbid (
  principal,
  action in [
    OrgIQ::Action::"ManageChannels",
    OrgIQ::Action::"ManageTeams",
    OrgIQ::Action::"ManageRecordings"
  ],
  resource
)
when { principal.role == "participant" };
