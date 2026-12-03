# Communication and the shared shell

Part of the [app gap audit of 30 November 2026](../app-gap-audit-2026-11-30.md).

The Social tenant, the Communication section embedded in other tenants, the footer bar, notifications, search, calls, the meeting assistant and the voice navigator in their mock modes.

This area was walked in 3 passes; each pass has its own summary, findings, coverage and list of what it did not cover.

## Communication and shared shell

### Summary
Core chat is in good shape. With two people in one Social channel, presence, typing, delivery (about 300 ms), reactions, pins, edit and delete all worked. About 85 page loads across eight people raised no console error and no failed API request. Search is correctly fenced at the API: every cross-tenant query answered 403. The gaps sit around the chat rather than in it. Calls and huddles are switched off on the mock stack, with a reason written for developers. The notification bell is noisy, goes stale, keeps deleted text and shows Social chatter in Work's header. The command palette cannot open a search result with Enter. A channel can be created but never managed or moderated. Milo, the voice navigator, the guest Join page, direct messages, uploads and the phone-width pass were not reached.

### Top gaps
1. CM-1 Calls and huddles are disabled on the mock stack, and the only reason given names environment variables.
2. CM-2 In the command palette, Enter does nothing when a query returns only search results.
3. CM-3 Every channel message becomes a bell item for every member, and reading the channel does not clear it.
4. CM-4 A deleted message stays readable in other members' bells.
5. CM-5 Work's header bell lists Social channel messages, and the footer's Social bell lists the same items again.
6. CM-6 Channel rows show no unread marker; direct-message rows do.
7. CM-7 A channel cannot be renamed, archived or deleted, and its members cannot be seen.
8. CM-8 A community admin cannot remove another person's message.
9. CM-9 The community-admin role does nothing a moderator can't, and Configuration says "Nothing here is editable yet".
10. CM-10 Typing an initiative's exact name in Work's palette selects the Observability page first.

### Findings

#### CM-1: Calls and huddles are disabled on the mock stack, with a developer-worded reason
- Severity: major
- Kind: mock-only
- Where: footer Huddle control on `/iq/projects/p-auth-migration` (org-leader) and `/social/channels/general` (community-admin); `/social/calls`; 1440×900
- Evidence: OBSERVED. The footer's Huddle button is disabled in both tenants. Its only explanation is a native `title`: "Calls need platform-api — the middleware returned no platformApiUrl (REALTIME_PLATFORM_PUBLIC_URL) and VITE_PLATFORM_API_URL is not set". No tooltip element appears on hover and there is no `aria-describedby`. `/social/calls` shows the same sentence as a banner (sheet-social-mira-1440-1.png, huddle-orgiq.png).
- Why: The plain mock stack has no call backend; calls need the "social" Docker profile. The line that builds the message was not traced.
- Fix: Say it in user words, visibly beside the control ("Calls are off in this environment"), and keep the variable names for the console. Size S. A mock call backend would make huddles demoable. Size M. Repo: portal
- Ledger: new
- Fixed: 1 December, `c9161d142`. A running call shows a live strip and list markers to anyone who may read the conversation; they can join it; a second call is refused; a page call is named by its page; the wording is plain (realtime-modules 0.157.0, ui-components 2.552.0).

#### CM-2: Palette Enter does nothing when a query returns only search results
- Severity: major
- Kind: broken
- Where: ⌘K in Social (community-admin) and Assessment (program-lead), 1440×900
- Evidence: OBSERVED twice, in fresh sessions (cmdk2.mjs, cmdk3.mjs). In Social, "visibility timeout" returns one message row; no option has `aria-selected`, and Enter leaves the page and the palette as they were. In Assessment, "Rubric Overview" returns six document rows and behaves the same. Clicking the same row opens it (`/social/channels/incidents`, `/assessment/workspace?doc=page%3A100002`).
- Why: Probably the library palette's keyboard selection covers commands only, so a list made only of records has no active row. `portal/src/components/shell/Layout.tsx:410` and `:701-702` wire `onOpenRecord` correctly. The library's handler was not confirmed.
- Fix: Put record rows in the keyboard list and select the first row when no command matches. Size S to M. Repo: ui-components
- Ledger: new

#### CM-3: Every channel message becomes a bell item for every member, and reading the channel does not clear it
- Severity: major
- Kind: broken
- Where: header bell and Social rail, `/social/channels/*`, participant; also Work's bells, org-leader
- Evidence: OBSERVED. One person's six plain test messages in #general produced six bell items for a member who was signed out, still unread 40 minutes later. A participant on #random received an item for each message, not only for the mention. After she opened #general with those messages on screen, the bell still counted them as unread (rt4-bell-open.png). That last part was seen in one session only.
- Why: Not traced. The sink already has `resolveMany` (`middleware/src/lib/social-notify.ts:44-49`), so a resolve on read looks possible.
- Fix: Resolve a conversation's items when it is read, and send channel items only for mentions. Size M. Repo: middleware
- Ledger: new
- Fixed: 1 December, `916c93789`. A channel raises a bell item only for a mention or a thread reply; reading clears it; delete and edit reach the bell; the header bell shows the active tenant; an item lands on its message.

#### CM-4: A deleted message stays readable in other members' bells
- Severity: major
- Kind: trust
- Where: header bell and footer Social bell, Work, org-leader
- Evidence: OBSERVED once (footer2.mjs). A community admin deleted "todelete …" through the confirmation dialog. The conversation then showed "This message was deleted." to the other viewer. Forty minutes later a third member's two bells still showed the full text. An edited message also shows its text from before the edit.
- Why: Nothing retracts a notification when its message is deleted or edited. This is the same root as ledger row A-5.
- Fix: Resolve the message's items on delete and refresh them on edit. Size S to M. Repo: middleware
- Ledger: new symptom of the root cause in A-5
- Fixed: 1 December, `916c93789`. A channel raises a bell item only for a mention or a thread reply; reading clears it; delete and edit reach the bell; the header bell shows the active tenant; an item lands on its message.

#### CM-5: Work's header bell lists Social channel messages, and the footer's Social bell lists them again
- Severity: major
- Kind: rule
- Where: `/iq/projects/p-auth-migration`, org-leader with grants in Work, Social and Access, 1440×900
- Evidence: OBSERVED once (footer2.mjs). The header bell showed "Notifications 8"; the first six were "Mira Okafor in #general, Social · Message". The footer's Social bell on the same page showed 7, the same six among them.
- Why: By design. `middleware/src/lib/social-notify.ts:6-12` delivers an item to anyone holding a grant in its tenant and labels it with the tenant. That conflicts with the rule that Social lives in the bottom bar and never at the top of another tenant's page.
- Fix: Show only the active tenant's items in the header bell; the footer bell already carries Social. Size S to M. Repo: portal
- Ledger: new
- Fixed: 1 December, `916c93789`. A channel raises a bell item only for a mention or a thread reply; reading clears it; delete and edit reach the bell; the header bell shows the active tenant; an item lands on its message.

#### CM-6: Channel rows show no unread marker
- Severity: major
- Kind: missing
- Where: Social chat rail, `/social/channels/*`, participant, 1440×900
- Evidence: OBSERVED (rt3.mjs, rt2-unread-B.png). After a new message in #general, the row for a viewer on #random showed the new preview but no badge, and the same font weight (500) as every other row. Direct-message rows do carry a count.
- Why: `GET /api/social/channels` returns no unread field (slug, name, memberCount, joined, lastMessageAt, lastMessagePreview and others), while `GET /api/social/dms` returns `unreadCount`.
- Fix: Add an unread count to the channel list and pass it to the row. Size M. Repo: middleware and portal
- Ledger: new
- Fixed: 2 December, `bc20dcf33`. A Social admin or a channel's owner removes another person's message with a reason, kept in a moderation log and told to the author; channel rows show unread counts; the last-owner rule is the library's; the deck engine strips control characters itself (realtime-modules 0.158.0).

#### CM-7: A channel cannot be renamed, archived or deleted, and its members cannot be seen
- Severity: major
- Kind: missing
- Where: `/social/channels/general`, community-admin; `middleware/src/routes/social.ts:220-299`
- Evidence: OBSERVED and READ. The conversation's "More" menu holds one item for a community admin: "Leave #general" (x1-conv-menu.png). The header says "13 members" with no way to list them. Neither `routes/social.ts` nor `routes/social-plane.ts` has a route to rename, archive or delete a channel; rooms have only a PATCH and teams only member add and remove. The create-channel flow itself was not exercised.
- Why: The routes and menu items were never built.
- Fix: Add rename, archive and a member list for moderators and above. Size M to L. Repo: middleware and portal
- Ledger: new
- Fixed: 2 December, `97942c16a`. A channel can be renamed, described, archived with a reason and restored; members are listed, added and removed; the last owner hands over before leaving; a channel whose last member leaves is archived.

#### CM-8: A community admin cannot remove another person's message
- Severity: major
- Kind: missing
- Where: `/social/channels/general`, community-admin, 1440×900
- Evidence: OBSERVED once. On another person's message the action strip shows seven actions: three reactions, more reactions, reply, forward and pin (x1-msg-actions-other.png). On her own message it adds "Edit message" and "Delete message" (rt1.mjs). The moderator role was not walked for this, and the server side was not read.
- Why: Not traced.
- Fix: Give moderators and above a remove action on any message, with the same confirmation. Size M. Repo: middleware and portal
- Ledger: new
- Fixed: 2 December, `bc20dcf33`. A Social admin or a channel's owner removes another person's message with a reason, kept in a moderation log and told to the author; channel rows show unread counts; the last-owner rule is the library's; the deck engine strips control characters itself (realtime-modules 0.158.0).

#### CM-9: The community-admin role adds nothing over moderator, and Configuration is a placeholder
- Severity: minor
- Kind: dead-end
- Where: all twelve Social pages; `/social/configuration`
- Evidence: OBSERVED. A mechanical diff of visible controls between community admin and moderator found no control that only the admin has. Configuration states "Nothing here is editable yet", then tells the admin "Your role may configure this workspace" (sheet-social-mira-1440-2.png). Its own matrix lists "Change this workspace's configuration" as the one admin-only capability.
- Why: Retention and room policy are not exposed yet; the page says they use platform-api's defaults.
- Fix: Build the first editable setting, or remove the page from the rail until one exists. Size M. Repo: portal and middleware
- Ledger: new

#### CM-10: An initiative's exact name selects a navigation command first
- Severity: minor
- Kind: broken
- Where: ⌘K in Work, org-leader
- Evidence: OBSERVED twice (cmdk.mjs, cmdk2.mjs). Typing "Auth Migration" selects "Observability"; Enter opens `/admin/observability/summary`. The initiative "Auth Migration" is listed five groups lower.
- Why: Not traced. Command matching appears to be fuzzy and is ranked above record results; `portal/src/components/shell/commandKeywords.ts` is the place to look.
- Fix: Rank an exact record title above fuzzy command matches. Size S to M. Repo: ui-components or portal
- Ledger: new

#### CM-11: Work's search does not cover the chat shown in Work's Communication section
- Severity: minor
- Kind: missing
- Where: `/iq/search`, ⌘K in Work; `GET /api/search`
- Evidence: OBSERVED. As the org leader, "keyboard arrived" (a channel message visible in her Communication rail) returns 0. The result counts have no message type: person, team, initiative, work, decision, knowledge, asset, recording, run, proposal. Social's own search does find messages.
- Why: Messages are indexed for the Social tenant only. Ledger row CI-8 says the thread writers in `social-chat.ts` never call the search hook.
- Fix: Decide whether Work may search the conversations it embeds; if so, add a message type. Size M. Repo: middleware
- Ledger: new; related to CI-8

#### CM-12: Candidates has no search, and its palette announces results it does not show
- Severity: minor
- Kind: missing
- Where: ⌘K on `/interviews/candidates`, recruiter; `tenants/manifest.json`; `middleware/src/index.ts:295-421`
- Evidence: OBSERVED and READ. "engineer" lists only the three navigation commands and announces "3 results". `GET /api/interviews/search` answers 404; the manifest sets `searchIndexed: false` for interviews, and no search router is mounted for it.
- Why: The tenant was never indexed.
- Fix: Index candidates and openings by name, or drop the count wording. Size M. Repo: middleware
- Ledger: new

#### CM-13: A result or a mention lands on the conversation, not on the message
- Severity: minor
- Kind: missing
- Where: bell in Social, participant; `GET /api/social/search`
- Evidence: OBSERVED and READ. Clicking "Mira Okafor mentioned you in #general" opens `/social/channels/general` with no anchor and no highlight. A message search result with id `social:ch:incidents|…` carries the href `/social/channels/incidents` only. Whether an old message is scrolled into view after a search click was not checked.
- Why: The hrefs carry no message id.
- Fix: Add a message anchor to the href and scroll to it. Size M. Repo: middleware and portal
- Ledger: new; V-2 notes the bell's entries have no read route
- Fixed: 1 December, `916c93789`. A channel raises a bell item only for a mention or a thread reply; reading clears it; delete and edit reach the bell; the header bell shows the active tenant; an item lands on its message.

#### CM-14: The browser tab says "Work Portal" in every tenant
- Severity: minor
- Kind: consistency
- Where: Social, Assessment, Pipelines and Candidates pages; Access was not checked
- Evidence: OBSERVED. `document.title` was "Work Portal" on every page walked in those tenants.
- Why: Not traced; probably one static title in the portal's HTML.
- Fix: Set the title from the tenant's display name and the page. Size S. Repo: portal
- Ledger: new

#### CM-15: Three empty states name no action the reader can take
- Severity: minor
- Kind: rule
- Where: `/iq/communication` without a Social grant (hr-admin); `/iq/communication/teams` and `/iq/meetings` (org-leader)
- Evidence: OBSERVED.
  - Without a Social grant: "Ask an admin for Social access" with only an "Open Calls" button, although the Access tenant has a request flow.
  - Teams: "You are not on a team yet… A moderator adds you to one."
  - Meetings: "No meetings yet. When Milo leaves a call you were in, its minutes are kept here." The mock world seeds no meeting for this person, so the page is an empty table in a demo.
- Why: The copy points at other people; the mock has no seeded minutes for this persona.
- Fix: Link the first to an access request, and seed one meeting with minutes. Size S. Repo: portal and middleware
- Ledger: new

#### CM-16: Assessment's Channels route opens a direct message
- Severity: minor
- Kind: consistency
- Where: `/assessment/communication` and `/assessment/communication/channels`, program-lead
- Evidence: OBSERVED once. Both redirect to `/assessment/communication/dms/social%3Adm%3Au-farah%3Au-lena`. The same routes in Work open a channel (`/iq/communication/channels/auth-migration`).
- Why: Not traced; it may be falling back to the most recent conversation.
- Fix: Keep `channels` on a channel or its list. Size S. Repo: portal
- Ledger: new

#### CM-17: A raw user id is shown on the contact page
- Severity: polish
- Kind: content
- Where: `/social/contacts/u-lena`, community-admin
- Evidence: OBSERVED. The detail lists "User ID  u-lena" above Role and Status (sheet-social-mira-1440-2.png).
- Why: `portal/src/pages/social/ContactsPage.tsx` renders the id; line not read.
- Fix: Remove the row. Size S. Repo: portal
- Ledger: new

#### CM-18: Two h1 headings on Communication's Calls and Recordings
- Severity: polish
- Kind: a11y
- Where: `/iq/communication/calls`, `/iq/communication/recordings`, and the same in Assessment
- Evidence: OBSERVED. Visible h1 elements: "Communication" and "Calls" (or "Recordings").
- Why: The pane renders its own h1 inside a page that already has one.
- Fix: Make the pane's heading an h2 when embedded. Size S. Repo: portal
- Ledger: new

#### CM-19: Hangouts and Recordings are card grids, and recordings show black thumbnails
- Severity: polish
- Kind: rule
- Where: `/social/rooms`, `/social/recordings`, community-admin
- Evidence: OBSERVED. Three hangout cards and two recording cards, each recording a solid black rectangle (sheet-social-mira-1440-1.png, -2.png). Whether these count as list pages under the table-first rule is a judgement call.
- Why: The pages use card layouts; mock recordings have no poster image.
- Fix: Use a table, or give the mock recordings a poster. Size S to M. Repo: portal
- Ledger: new

#### CM-20: Small content defects
- Severity: polish
- Kind: content
- Where: Social work graph; Pipelines palette; Social message actions; Social rail
- Evidence: OBSERVED, except the last.
  - A timeline label reads "1 events at 1:41 AM".
  - A Pipelines palette result reads "completed · $1.27 · 2026-11-25 20:41 UTC".
  - The message action strip sits over the "Seen by 2" receipt (x1-msg-actions-other.png).
  - READ: the rail's "Settings" entry redirects to Profile, which has its own entry (`portal/src/App.tsx:451`).
- Why: A plural that is not handled, a machine-format date, popover placement and a duplicate nav entry.
- Fix: Four small edits. Size S. Repo: portal
- Ledger: new

#### CM-21: The footer is 45px high
- Severity: polish
- Kind: rule
- Where: `shell-footer` in Work and Social at 1440, 1024, 768, 640 and 390 wide
- Evidence: OBSERVED. The row is 44px and the element is 45px with its 1px top border. The rest of the rule holds: one row, nothing clipped, no overflow at 768, 640 and 390.
- Why: The border is added outside the 44px row.
- Fix: Include the border in the 44px. Size S. Repo: portal or ui-components
- Ledger: new

### Already known
- A-5: the notification service has no delete; CM-4 is the same root seen on a chat message.
- CI-8: thread writers in `social-chat.ts` never call the search hook; I did not re-run the script, but CM-11 is consistent with it.
- V-2: the bell's entries have no read route of their own; CM-13 is the same shape from the click side.
- C-15: the panel does not confer in the product. Candidates has no Communication section (`/interviews/communication` shows "Page not found", and its rail has no entry), which matches the decision.
- C-23: the call chat unread walk has no rows; I did not cover it either.

### Coverage
| Page or flow | Roles walked | Depth | Notes |
|---|---|---|---|
| Social: channels, DMs, calls, hangouts, contacts, teams, profile, recordings, work graph, configuration | community-admin, moderator, participant | walked (load, facts, control diff) | No console or API errors on 36 loads |
| Social channel in realtime | community-admin with participant | walked | Presence, typing, delivery, reaction, pin, edit, delete; reply attempt timed out and was not retried |
| Bell and rail shelves in Social | participant | walked | Click-through, read state, Mark all read seen, Activity and Mentions shelves |
| Communication in Work | org-leader; hr-admin without a Social grant | walked (load) | Six sub-routes each |
| Communication in Assessment | program-lead | walked (load) | Contact sheets not viewed |
| Communication in Pipelines | operator without a Social grant | walked (load) | No person with a Social grant tried |
| Communication in Candidates | recruiter | walked | Does not exist; see C-15 |
| Command palette | six tenants, one role each | walked | Open, query, Enter; click in three |
| Search API fencing | six people | walked (curl) | Every cross-tenant call 403 |
| Search page `/iq/search` | org-leader, hr-admin | walked (load) | Facets seen, nothing clicked |
| Footer bar | org-leader, community-admin | walked (size at five widths, both bells, Huddle state) | Social door, chat pane, Message, More not exercised |
| Meetings, voice log | org-leader | walked (load) | Both empty |
| Huddle live on its page | — | not covered | No call can start on the mock stack |
| Milo, voice navigator, guest Join | — | not covered | See below |

### Not covered
- Real audio and video: they need the "social" Docker profile. No call, huddle or hangout could start, so "a running huddle is live on its page to a second viewer" was not testable. A mock fixture call is named `mock-call-live-general`; whether #general should show it as live was not examined.
- Live voice: it needs a paid key. The voice navigator in mock mode was never started, and the voice log was seen only empty.
- Milo in mock mode: not walked; `scripts/journeys/meeting-assistant.mjs` was not read.
- The guest Join page: not opened.
- Direct messages (send, unread, new-message picker), threads, uploads and forward. The attach control exists in the expanded composer.
- Creating a channel, hangout or team; join and leave; team membership; recording share, delete, playback and transcript.
- The moderator role for message moderation.
- Phone width: only the footer was measured at 390; no page was looked at.
- The footer's Social door, chat pane, Message control, More menu and device settings.
- The Access tenant's bell and title, Pipelines Communication with a Social grant, and Social decks.
- A grep of the in-scope page sources for inline `style={{…}}`.
- Second-session re-checks of CM-4, CM-5 and CM-8, and of the "not cleared by reading" half of CM-3.
- Seen once and not traced: a session cookie answered `SESSION_INVALID` after the same person signed in again elsewhere; and `POST /api/assessment/knowledge/canvas` answered 503 when a palette result opened an Assessment document (the Assessment lane's page).

## Communication and shared shell, second pass

### Summary
Direct messages, threads, forwarding and channel, team and hangout creation all work between two people, with no console or API error outside the deliberately refused uploads. File privacy holds: a moderator and an admin both get 403 on a file shared in someone else's direct message. The gaps are in what happens after the first step. A shared file cannot be opened by anyone, and it survives the deletion of its message. A private channel can never gain a second member. Moderation does not exist beyond creating things: no role can remove another person's message or act on a person, and nothing is recorded. Several pickers and forms are modals, against the owner's rule.

### Top gaps
1. CM-22 Deleting a message leaves its attached file listed and downloadable.
2. CM-23 A shared file cannot be opened or downloaded anywhere in the UI.
3. CM-24 A private channel can never get a second member, and its owner loses it with one click.
4. CM-25 Moderators cannot act on a person or on someone else's message, and nothing is logged.
5. CM-26 Six feature surfaces are modals.
6. CM-27 The footer's Social door does three different things depending on the tenant.
7. CM-28 A refused file fails only on send, with a raw HTTP status.
8. CM-29 Opening a direct message does not clear its bell item.
9. CM-30 Reply leaves focus on the action popover.
10. CM-31 Team membership changes are silent and unrecorded.

### Findings

#### CM-22: Deleting a message leaves its attached file listed and downloadable
- Severity: major
- Kind: trust
- Where: `/social/channels/general`, participant with moderator, 1440×900; `middleware/src/lib/gateway-attachments.ts:222-299`
- Evidence: OBSERVED once in the browser (up2.mjs); the file from that deleted message still appeared in the Documents view in a later session (sheet-phone.png). A participant sent "gone …" with `pixel.png`, then deleted it through the confirmation dialog. The other member saw "This message was deleted.", but the Documents tab went on counting the file ("Documents 3"), `GET /api/uploads?channel=…` still listed it and `GET /api/uploads/<id>` answered 200 for the other member.
- Why: The uploads router has a PUT, a list and a GET, and no delete. Nothing ties a file's life to its message.
- Fix: On message delete, mark its uploads removed so the list and the GET refuse them; add a delete for the uploader. Size M. Repo: middleware
- Ledger: new
- Fixed: 1 December, `5b3546fa9`. A shared file opens or downloads; a deleted message's file is gone for everyone; a refused file is refused when picked; the recording Share control is removed until a guest page exists.

#### CM-23: A shared file cannot be opened or downloaded anywhere in the UI
- Severity: major
- Kind: missing
- Where: any conversation's Chat and Documents views, all Social roles; `portal/src/pages/social/SocialConversation.tsx:379`
- Evidence: OBSERVED twice (up2.mjs, last.mjs). In a message, `notes.txt` is a plain `div` ("notes.txt 28 B"); clicking it raised no download, no popup and no navigation. In the Documents view each row is a button labelled "Go to the message with notes.txt", which jumps back to that same div. Images show a thumbnail that is not clickable.
- Why: The library's `ChatAttachment` renders a button only when it is given an open handler. The page passes `attachmentSrc` and no handler.
- Fix: Pass an open handler that downloads the file, or opens an image in the layout, and add a download action to the Documents rows. Size S to M. Repo: portal
- Ledger: new
- Fixed: 1 December, `5b3546fa9`. A shared file opens or downloads; a deleted message's file is gone for everyone; a refused file is refused when picked; the recording Share control is removed until a guest page exists.

#### CM-24: A private channel can never get a second member, and its owner loses it with one click
- Severity: major
- Kind: dead-end
- Where: `/social/channels/<private>`, moderator; `middleware/src/routes/social.ts:279-309`
- Evidence: OBSERVED (mk2.mjs). The create form says of Private: "Only people you add can see it." The owner's More menu then holds one item, "Leave #audit-priv2-…", and there is no add-people control. A participant correctly gets "is not available" and 404 on join. The owner clicked Leave, with no confirmation, and the channel became "not available" for her too; her own rejoin answered 404 `no channel #…`.
- Why: Members are written in three places only: create, self-join and leave (`routes/social.ts:252`, `:291`, `:307`). Join refuses private channels, and no route adds another person.
- Fix: Add an add-people route and control for the owner, confirm Leave, and refuse it for a sole owner. Size M. Repo: middleware and portal
- Ledger: new; extends CM-7
- Fixed: 2 December, `97942c16a`. A channel can be renamed, described, archived with a reason and restored; members are listed, added and removed; the last owner hands over before leaving; a channel whose last member leaves is archived.

#### CM-25: Moderators cannot act on a person or on another person's message, and nothing is logged
- Severity: major
- Kind: missing
- Where: `/social/channels/general` and `/social/contacts/<person>`, moderator; realtime-modules `dist/chat/ChatService.js:754-767`
- Evidence: OBSERVED and READ (thr1.mjs, mk4.mjs). On a participant's message the moderator's strip has reactions, reply, forward and pin, with no delete. On a contact the actions are Message and Call (disabled). No control anywhere mutes a person, removes one from a channel, changes a role or reports a message. The seeded `#moderators` channel talks about "Two reports on the same thread", which the product cannot produce.
- Why: The library's `_ownMessage` refuses every edit or delete from anyone but the author. `ManageChannels` is described as "create, archive, moderate channels" in `middleware/src/lib/authz.ts:98` and gates only create.
- Fix: Add a moderator remove-message verb in the library, a remove-from-channel action, and a visible moderation log. Size L. Repo: realtime-modules, middleware and portal
- Ledger: new; this is the cause and the wider scope of CM-8
- Fixed: 2 December, `bc20dcf33`. A Social admin or a channel's owner removes another person's message with a reason, kept in a moderation log and told to the author; channel rows show unread counts; the last-owner rule is the library's; the deck engine strips control characters itself (realtime-modules 0.158.0).

#### CM-26: Six feature surfaces are modals
- Severity: major
- Kind: rule
- Where: Social teams, hangouts and rooms; the footer in every tenant that has the bar
- Evidence: OBSERVED for four, READ for two.
  - "Add people to the team": `aria-modal`, 560×466 with a backdrop (mk3-add-people.png).
  - "New hangout": `aria-modal`, 440×446 (mk3-new-hangout.png).
  - Footer "Device settings": "Check your devices", `aria-modal`, 1000×585, camera preview on. It opens in Work, Assessment, Pipelines and Access. In Access it is titled "this huddle" on a page whose Huddle button says there is no huddle.
  - Footer Social door in Access: "Conversation overview", `aria-modal`, 800×376.
  - READ: "Configure hangout" and "Edit room" (`portal/src/pages/social/RoomConfiguration.tsx:92`, `:71`).
  - The channel and team create forms are anchored popovers, and the new-message picker and forward picker are in the layout; those follow the rule.
- Why: These use the library's `Modal`. A comment at `portal/src/pages/social/SocialChatWorkspace.tsx:891` notes the popover form has no Escape.
- Fix: Move each into the page layout or the right-hand pane. Size M each. Repo: portal and ui-components
- Ledger: new
- Fixed: 2 Dec 2026, `c5cfeb9bc`. No-modals sweep: about 50 overlays moved into the page layout (sections, side panes, rail forms, table rows) in four slices; ui-components 2.556.0 added in-page variants of Social's create forms; only short yes/no confirmations remain as dialogs.

#### CM-27: The footer's Social door does three different things
- Severity: minor
- Kind: consistency
- Where: `shell-social-open` in Work, Assessment, Pipelines, Access and Social, 1440×900
- Evidence: OBSERVED (ft1.mjs). In Work, Assessment and Pipelines it navigates to that tenant's Communication section. In Access it opens the modal overview from CM-26, which says "Open Social to join the conversation." On a Social page it changes nothing. A second control, "Open the Social tenant", sits beside it in the other tenants.
- Why: Access has no Communication section, so the door falls back to `MessagesOverviewDialog` (`portal/src/components/shell/EmbeddedSocial.tsx:359`).
- Fix: Give the door one behaviour: open the right-hand conversation pane, as Message already does in Work. Size M. Repo: portal
- Ledger: new

#### CM-28: A refused file fails only on send, with a raw status
- Severity: minor
- Kind: broken
- Where: composer attach in `/social/channels/general`, participant
- Evidence: OBSERVED (up1.mjs). `page.html`, `drawing.svg` and `tool.exe` were each accepted as a chip in the draft with no warning. Send then showed "Upload failed: HTTP 415. Your draft and attachments are saved." An 11 MB PDF gave "Upload failed: file exceeds 10485760 byte limit." The file input has no `accept` attribute.
- Why: Type is checked only by the server on PUT, and size only at send (`middleware/src/lib/gateway-attachments.ts:102-108`, `:235-237`). The messages are passed through unworded.
- Fix: Check type and size when the file is picked, name the file, and say "10 MB" and the allowed kinds. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `5b3546fa9`. A shared file opens or downloads; a deleted message's file is gone for everyone; a refused file is refused when picked; the recording Share control is removed until a guest page exists.

#### CM-29: Opening a direct message does not clear its bell item
- Severity: minor
- Kind: broken
- Where: header bell, `/social/dms/<conversation>`, participant
- Evidence: OBSERVED (dm2.mjs). The recipient's row showed unread 1 and the bell "1 unread". After he opened the conversation and saw the message, `GET /api/social/dms` reported `unreadCount: 0`, the sender saw "Seen by Tomás Ferreira", and the bell still said "1 unread".
- Why: Same root as CM-3: read state and notification state are separate, and reading resolves only the first.
- Fix: Resolve a conversation's items when its read cursor moves. Size M, shared with CM-3. Repo: middleware
- Ledger: new; same root as CM-3
- Fixed: 1 December, `916c93789`. A channel raises a bell item only for a mention or a thread reply; reading clears it; delete and edit reach the bell; the header bell shows the active tenant; an item lands on its message.

#### CM-30: Reply leaves focus on the action popover
- Severity: minor
- Kind: broken
- Where: message action strip in `/social/channels/general`, moderator, 1440×900
- Evidence: OBSERVED twice (thr1.mjs, thr2.mjs). After clicking Reply the reply banner appears over the composer, but the popover stays open and `document.activeElement` is still its Reply button. Text typed next was lost; the reply went through only after clicking the composer. The expanded composer and banner also cover the newest message (thr1-B-reply-open.png).
- Why: Not traced; the reply handler does not move focus or close the popover.
- Fix: Close the popover and focus the composer on Reply; scroll the list when the composer grows. Size S. Repo: ui-components
- Ledger: new

#### CM-31: Team membership changes are silent and unrecorded
- Severity: minor
- Kind: missing
- Where: `/social/teams?team=…`, moderator who owns the team, with a participant
- Evidence: OBSERVED (mk4.mjs). Adding a participant worked, and her bell did not change. "Remove Sana Iqbal" took effect on one click with no confirmation; the team vanished from her rail, again with no bell item. The team page shows no history of either.
- Why: `POST` and `DELETE /teams/:teamId/members` (`middleware/src/routes/social.ts:503-517`); no notification or history write was seen from either act, and the handlers were not read line by line.
- Fix: Confirm removal, notify the person, and keep a membership history on the team. Size S to M. Repo: middleware and portal
- Ledger: new

#### CM-32: Clicking a name in the new-message picker creates the conversation for both people
- Severity: minor
- Kind: broken
- Where: `/social/dms` new-message picker, participant; `middleware/src/routes/social.ts:753`
- Evidence: OBSERVED once at the API (dm2.mjs); the other person's rail was not checked before the first message arrived. After one click on a name and before any message, the other person's `GET /api/social/dms` listed the empty conversation.
- Why: `POST /dms` records a join for both members at once.
- Fix: Record the peer's side on the first message. Size S. Repo: middleware
- Ledger: new

#### CM-33: Direct messages have no group, no mute and no menu
- Severity: minor
- Kind: missing
- Where: `/social/dms`, all roles
- Evidence: OBSERVED and READ. The picker selects one person and opens the conversation at once; there is no multi-select. A direct message's header has tabs and no More menu, where a channel has one. No Social source has a mute for a conversation.
- Why: `dmChannelFor` is called with exactly two ids, and no preference route exists for a conversation.
- Fix: Decide whether group messages are wanted; add mute and hide per conversation. Size M. Repo: middleware and portal
- Ledger: new

#### CM-34: The new-message picker promises a channel that a participant cannot create
- Severity: minor
- Kind: content
- Where: `/social/dms` picker, participant
- Evidence: OBSERVED (dm2.mjs). The placeholder reads "Search people, or name a new channel". A participant who types a new name gets "Nobody by that name." Each row also shows the raw role id ("participant", "community-admin"), where Contacts shows "Participant" and "Community admin".
- Why: One placeholder for every role; the picker prints `roles` unlabelled.
- Fix: Choose the placeholder by capability and use the role labels. Size S. Repo: portal
- Ledger: new

#### CM-35: Candidates shows an empty footer bar
- Severity: minor
- Kind: rule
- Where: `/interviews/candidates`, recruiter, 1440×900
- Evidence: OBSERVED (ft2.mjs). `shell-footer` is 45px high with no text and no visible control.
- Why: The bar renders its frame even when the person has no Social grant and the tenant has no huddle.
- Fix: Do not render the footer when it has nothing to show. Size S. Repo: portal
- Ledger: new

#### CM-36: A channel with no members stays listed for everyone
- Severity: minor
- Kind: dead-end
- Where: Social channel list, all roles
- Evidence: OBSERVED (mk1.mjs). After its only member left, a public channel stayed in every person's list as "0 members" with a Join gate.
- Why: Leave only stamps `removedAt`; nothing archives an empty channel, and CM-7 already notes there is no delete.
- Fix: Archive on last leave, or offer delete to moderators. Size S once CM-7 exists. Repo: middleware
- Ledger: new; depends on CM-7
- Fixed: 2 December, `97942c16a`. A channel can be renamed, described, archived with a reason and restored; members are listed, added and removed; the last owner hands over before leaving; a channel whose last member leaves is archived.

#### CM-37: Forwarding gives no confirmation
- Severity: polish
- Kind: missing
- Where: forward popover, `/social/channels/general`, moderator
- Evidence: OBSERVED (up2.mjs). After choosing `#events` the popover closed and nothing else changed: no toast, no link to the destination. The forwarded message itself is good: "↪ Forwarded from #general — Sana Iqbal".
- Why: No success feedback is wired.
- Fix: Show "Forwarded to #events" with a link. Size S. Repo: portal
- Ledger: new

#### CM-38: A plain team member's menu says "Manage team"
- Severity: polish
- Kind: content
- Where: `/social/teams`, participant
- Evidence: OBSERVED (mk4.mjs). Owner and member see the same menu: "Manage team", "Pin", "Leave team".
- Why: One label for both roles.
- Fix: Say "View members" for someone who cannot manage. Size S. Repo: portal
- Ledger: new

#### CM-39: At phone width, table actions sit off-screen and the work graph is unreadable
- Severity: polish
- Kind: consistency
- Where: `/social/calls`, `/social/contacts`, `/social/configuration`, `/social/work-graph`, 390×844
- Evidence: OBSERVED (ph1.mjs, sheet-phone.png). The tables are 607, 440 and 465px wide inside 342px wrappers that scroll sideways with no cue; "Call back", "Open room" and each contact's Message and Call are out of view. On Configuration only "PA" of the first role column shows. The work graph's nodes are too small to read and two timeline labels collide ("13:00Now 17:41").
- Why: Wide tables rely on `overflow-x: auto`; the graph has no small-screen layout.
- Fix: Keep the action column visible or stack rows at this width. Size M. Repo: portal and ui-components
- Ledger: new

### Re-checked
- **CM-3: confirmed.** Fresh sessions, three people (rc1.mjs). Three plain messages in `#general` raised three bell items each for an org leader sitting in Work and for a participant on `#random`. The participant then opened `#general` with the messages on screen; her bell still said "8 unread" and all three rows were unread. One limit: a member who is viewing the channel when a message arrives gets no item.
- **CM-4: confirmed.** After the admin deleted "todelete …", the conversation showed "This message was deleted." while the participant's bell and the org leader's header bell kept the full text, also after a reload. A message deleted eight minutes earlier was still listed too. The rail's preview is retracted correctly ("Message deleted").
- **CM-5: confirmed.** The org leader's header bell on `/iq/projects/p-auth-migration` held 10 items, 9 of them "Social · Message"; the footer's Social bell listed the same 9.
- **CM-8: confirmed for the moderator as well**, with the cause now known (see CM-25).
- **CM-14:** the tab title is "Work Portal" in Access too.

### Already known
- CM-1: a newly created hangout shows "Join call" disabled and the same developer-worded banner; the Calls page shows it at phone width too.
- CM-7: seen again from the create side (CM-24, CM-36).
- CM-17: "User ID u-sana" is still on the contact page.
- CM-19: recordings are black cards at phone width as well.
- CM-21: the footer is 45px at 390 wide, in one row.
- CI-8: not re-run.

### Coverage
| Page or flow | Roles walked | Depth | Notes |
|---|---|---|---|
| Direct messages: picker, send, unread, read receipt, bell | participant with participant | walked | Cross-tenant: anyone with a Social grant is listed; people without one are not |
| Threads | participant with moderator | walked | Reply shows inline for both and survives reload |
| Uploads: attach, preview, delivery, Documents view, refused types, size, delete | participant with moderator | walked | Limits read in code: 10 MB, images, PDF, Office, text, audio, video |
| Upload access | moderator, admin, participants, two people without a Social grant, anonymous | walked (API) | Direct-message file: 403 for moderator and admin. Public-channel file: 200 with a Social grant, 403 or 404 without |
| Forward | moderator | walked | Popover lists joined channels and direct messages; attribution shown |
| Create channel, public and private; duplicate name; join, leave | moderator, participant | walked | Private works when chosen; duplicate gives an inline error |
| Create team; add and remove a member | moderator, participant | walked | |
| Create hangout | moderator, participant | walked | Participant sees it and has no create control |
| What a participant may create | participant | walked and read | Nothing; the create controls are hidden, matching the role policies |
| Moderation | moderator | walked and read | See CM-25 |
| Footer: door, Message, Device settings, More | one role in each of six tenants | walked | More is hidden on purpose when everything fits, at 1440, 700 and 390; Message in Work opens the right-hand pane |
| Phone width | participant on ten Social pages; one role each on Work, Assessment and Pipelines Communication | walked (facts and one contact sheet) | No page overflow, no errors on 13 loads |
| Sources | — | read | No `style={` under `pages/social`, `pages/communication` or `components/{social,communication,chat,calls,shell}`; modals listed in CM-26 |

### Not covered
- Real audio and video: they need the "social" Docker profile, so no call, huddle or hangout call could start.
- Recordings: share, delete, playback and transcript.
- The footer's voice controls and Work's "Today" strip; another lane has voice.
- Footer "section tabs": none were found at runtime in any tenant. Whether they exist behind a flag was not traced.
- The contents of the footer's More menu: it never became visible.
- Social decks, and Communication at phone width beyond the landing page of each tenant.
- The community admin on the create flows; the moderator was used, and CM-9 says the two do not differ.
- Whether a thread reply raises a distinct bell item for the root's author when she is elsewhere.
- CM-22 and CM-24 were each driven once in the browser. Both have a code-level cause, but a second fresh-session run would be worth doing before they are fixed.

## Assistant, voice and meeting pages

### Summary
Milo's mock walk held up: invite, the consent notice, nothing kept before the acknowledgement, a reply in the call chat, the live transcript, pause, leaving, the minutes, and a 404 for anyone who was not in the call. The voice navigator's scripted session also ran cleanly, as did the guest page's steps up to the waiting room. The gaps are around them. A running call is not visibly live on its page, and a third person who presses the header's "Start call" starts a second call. The seeded live huddle in #general shows as live nowhere. The voice log exists in two of the five voice tenants and only on the dev server. A candidate who opens the link a day early is told the interviewer knows they are there. The 45 page loads I recorded raised one failed request (CM-67).

### Top gaps
1. CM-50 "Start call" during a running call starts a second, separate call.
2. CM-51 A running call has no live mark, no names and no duration on its page; only a small "Join" in the footer.
3. CM-52 The seeded live huddle `mock-call-live-general` shows as live nowhere, to anyone.
4. CM-63 A candidate who opens the link a day early knocks, and is told the interviewer knows they are there.
5. CM-59 The voice log exists only in Work and Pipelines, and only on the dev server.
6. CM-55 Milo and the Meetings page exist only in Work (and interview rooms), yet every tenant's session advertises the assistant.
7. CM-58 A person outside a call is not told Milo is transcribing it before they join.
8. CM-61 The voice log shows a 13-second session as "25s", with a raw tenant id and machine words.
9. CM-60 The daily voice limit is skipped on the scripted session, so it cannot be shown on the mock; the dock shows no cost.
10. CM-64 Opening the interview link on a second device tells the first "This link no longer works".

### Findings

#### CM-50: "Start call" during a running call starts a second, separate call
- Severity: major
- Kind: broken
- Where: `/iq/projects/p-observability`, member, 1440×900
- Evidence: OBSERVED. With two people in a call on the page, a third person's header still offered an enabled "Start call" (title "Call Nora DaSilva and 2 others"), seen in two sessions. Pressed once (probeJoin.mjs): she got a new call id, and her bar read "1 joined · 3 ringing" while the first call stayed "2 joined · 2 ringing". Screenshots: join-mia-header.png, join-mia-after-start.png.
- Why: Only the footer's context control reads the page's running call. For someone already in the call the same header button is disabled with "The call is on — use the call controls at the bottom of the app". The header component was not traced.
- Fix: When the page has a running call, make the header button "Join call" with the footer's handler. Size S to M. Repo: portal
- Ledger: new
- Fixed: 1 December, `c9161d142`. A running call shows a live strip and list markers to anyone who may read the conversation; they can join it; a second call is refused; a page call is named by its page; the wording is plain (realtime-modules 0.157.0, ui-components 2.552.0).

#### CM-51: A running call is not visibly live on its page
- Severity: major
- Kind: rule
- Where: Work initiative page (member) and Social `#general` (participant), 1440×900; also `/iq/projects` and `/iq/communication/calls`
- Evidence: OBSERVED in two sessions and two tenants.
  - Work: the header and body were unchanged for a third viewer. The only sign was a purple "Join" at the far right of the footer (join-mia-footer.png). The footer's avatars are page presence ("4 online"), not the people in the call.
  - Social: the channel header showed nothing. The rail read "Active now 2 Lena Mira" without saying they were in a huddle.
  - Lists: the initiatives list and Communication › Calls showed nothing for the running call.
- Why: Live state reaches only the footer control. `middleware/src/lib/work-graph/plane-active.ts:57-68` says a live call is known only when the viewer is in it.
- Fix: A live strip in the page header in every context (who, how long, Join), and a marker on list rows. Size M. Repo: portal, ui-components
- Ledger: new
- Fixed: 1 December, `c9161d142`. A running call shows a live strip and list markers to anyone who may read the conversation; they can join it; a second call is refused; a page call is named by its page; the wording is plain (realtime-modules 0.157.0, ui-components 2.552.0).

#### CM-52: The seeded live huddle shows as live nowhere
- Severity: major
- Kind: mock-only
- Where: `/social/calls`, `/social/channels/general`; community-admin, moderator, participant
- Evidence: OBSERVED (probeLive.mjs).
  - The two people the fixture puts in the huddle see "#general · Joined · Answered · 5:01 PM · —" with the action "Call back": no live mark and no Join.
  - The #general header, its Calls tab ("No recorded calls") and the rail ("Active now 0") show nothing.
  - A third #general member has no trace of it on any page or in `GET /api/social/calls`.
- Why: `middleware/src/mock/social-platform.ts:260-269` seeds two call-log rows, not a call the gateway knows. The Calls table has no live state for a row without an end. The call log is per person.
- Fix: Render an un-ended answered row as "Live" with Join, and seed a live call the gateway knows so the channel shows it. Size M. Repo: portal, middleware
- Ledger: new
- Fixed: 1 December, `c9161d142`. A running call shows a live strip and list markers to anyone who may read the conversation; they can join it; a second call is refused; a page call is named by its page; the wording is plain (realtime-modules 0.157.0, ui-components 2.552.0).

#### CM-53: Joining without a call backend says "This call has ended"
- Severity: minor
- Kind: broken
- Where: footer Join on `/iq/projects/p-observability`, member on the plain mock
- Evidence: OBSERVED once. The header's Start call was disabled, but the footer's Join was enabled. Clicking it gave "Connection failed · 3 joined · This call has ended. Rejoin Dismiss" and a toast "Lost the call". The call had not ended, and the count included him. Three 403s followed (`assistant/state`, `page`, `chat`). Reachable only when some clients have a call backend and others do not.
- Why: Not traced.
- Fix: Disable Join for the same reason as Start call, say "Could not connect", and do not count a failed joiner. Size S. Repo: portal
- Ledger: new; related to CM-1
- Fixed: 1 December, `c9161d142`. A running call shows a live strip and list markers to anyone who may read the conversation; they can join it; a second call is refused; a page call is named by its page; the wording is plain (realtime-modules 0.157.0, ui-components 2.552.0).

#### CM-54: The callee sees the call under the caller's name
- Severity: minor
- Kind: consistency
- Where: call block, footer and conversation pane on an initiative page, sme
- Evidence: OBSERVED (sheet-call.png). The caller's call reads "Observability Platform". The person who accepted the ring sees "Vera Green", "Vera Green huddle" and "Huddle dialogue · Vera Green". The meeting record is later "Observability Platform call".
- Why: Not traced; the ring appears to carry the caller's name as the title.
- Fix: Name a page call by its page for everyone. Size S. Repo: portal
- Ledger: new
- Fixed: 1 December, `c9161d142`. A running call shows a live strip and list markers to anyone who may read the conversation; they can join it; a second call is refused; a page call is named by its page; the wording is plain (realtime-modules 0.157.0, ui-components 2.552.0).

#### CM-55: Milo and Meetings exist only in Work, but every tenant advertises the assistant
- Severity: minor
- Kind: missing
- Where: `/social/meetings`, `/assessment/meetings`, `/pipelines/meetings`, `/access/meetings`; `middleware/seeds/roles`
- Evidence: OBSERVED and READ.
  - The four routes answer "Page not found".
  - `InviteMeetingAssistant` is permitted only in the five Work role files and `interviews/interviewer.cedar`.
  - Links go to `/iq/meetings/<id>` (`portal/src/pages/meetings/meetingsModel.ts:142`, `middleware/src/lib/meeting-assistant/policy.ts:309`).
  - `GET /api/session/me` says `meetingAssistant: true` for Social, Assessment, Pipelines and Candidates people.
  - In a #general huddle the shell asked for `/api/calls/<id>/assistant/state` and got 403, a console error.
- Why: Milo was built for Work huddles and interview rooms.
- Fix: Decide per tenant. Either grant the action and add that tenant's meetings page, or stop advertising and polling there. Size M to L. Repo: middleware, portal
- Ledger: new; related to M-6

#### CM-56: The mock's minutes misread a two-line exchange
- Severity: minor
- Kind: mock-only
- Where: `/iq/meetings/<id>`, org-leader
- Evidence: OBSERVED once. One person said "I think we route pager alerts to the platform rota from Monday." The other said "Agreed. I will update the runbook for the new routing by Thursday." The minutes record the decision as "Agreed. I will update the runbook…", and the summary reads "Agreed: Agreed. I will update…". The routing decision is not recorded.
- Why: The scripted writer picks sentences by keyword; the file was not read.
- Fix: Take the statement before "Agreed" and strip the leading word, or seed one written meeting for demos. Size S. Repo: middleware
- Ledger: new

#### CM-57: A spoken "Milo, please leave the call" dismisses at once; the menu asks first
- Severity: polish
- Kind: consistency
- Where: a call with Milo listening
- Evidence: OBSERVED once for the spoken path: the mark went within five seconds and the chat read "Nora DaSilva dismissed Milo." READ for the menu path: `scripts/journeys/meeting-assistant.mjs:1509-1515` shows a Keep or Dismiss question.
- Why: By design anyone may dismiss, and Milo can be invited back.
- Fix: Accept as is, or have Milo post "Leaving. Undo" for a few seconds. Size S. Repo: middleware
- Ledger: new

#### CM-58: Someone outside the call is not told Milo is transcribing it
- Severity: minor
- Kind: trust
- Where: initiative page, member, with Milo listening in the call
- Evidence: OBSERVED. The page showed only "Join". `GET …/assistant/state` answered 403 "Join this call before opening its conversation". The notice comes after joining; nothing is kept before the acknowledgement, which I confirmed for the second person only.
- Why: The call's public state carries no transcription or recording flag.
- Fix: Show "Milo is listening" and "Recording" beside Join. Size S. Repo: portal, middleware
- Ledger: new

#### CM-59: The voice log exists only in Work and Pipelines, and only on the dev server
- Severity: major
- Kind: missing
- Where: `/social/logging`, `/assessment/logging`, `/access/logging`; `portal/src/App.tsx:23`, `:514`, `:718`
- Evidence: OBSERVED and READ. The Voice control is in the footer of Work, Social, Assessment, Pipelines and Access. The three routes answer "Page not found", and in Social the dock has no history control. The page is mounted only when `import.meta.env.DEV && features.voiceLog`.
- Why: The log was built as a dev-server page for two tenants.
- Fix: One page every voice tenant can reach, in production builds too. Size M. Repo: portal
- Ledger: new; related to V-4

#### CM-60: The daily voice limit cannot be shown on the mock, and the dock shows no cost
- Severity: minor
- Kind: mock-only
- Where: `middleware/src/routes/voice.ts:278`, `:336`; the footer dock
- Evidence: READ and OBSERVED. Both checks sit behind `if (!cfg.mock …)`, as does the one-open-session rule. While live, the dock shows the phase, the last line, elapsed time and End. Cost appears only in the log afterwards.
- Why: The scripted session skips the time brake.
- Fix: Honour `VOICE_DAILY_MINUTES` in mock mode so the refusal can be walked. Size S. Repo: middleware
- Ledger: new

#### CM-61: The voice log's numbers and wording
- Severity: minor
- Kind: content
- Where: `/iq/logging/voice/<id>`, org-leader, 1440 and 390
- Evidence: OBSERVED once (sheet-voice.png).
  - Started 05:29:02 PM and Ended 05:29:15 PM, but "Length 25s of 30m 0s" and "$0.0208 (estimated)", which is 25 seconds at $0.05 a minute.
  - "Workspace orgiq", also in the list row.
  - "Stopped by closed" and "Mode scripted (MOCK_VOICE)".
  - The text scan found the word "null" on the page; I did not locate it.
- Why: `portal/src/pages/voice/voiceLogModel.ts:113`, `:117` and `:123` print the raw values. The 25 seconds was not traced.
- Fix: Use the tenant's display name and words for stop reasons, drop the variable name, and make scripted usage follow the clock. Size S. Repo: portal, middleware
- Ledger: new

#### CM-62: After Cancel the scripted voice says "Here is what I found"; a refusal shows nothing on screen
- Severity: minor
- Kind: a11y
- Where: footer dock, Work, org-leader and member
- Evidence: OBSERVED once each. After Cancel on the confirm card the dock's line read "Here is what I found." and stayed after End. As a member, "Open budgets" was refused with "Budgets opens for program-owner, org-leader or hr-admin; you are signed in as member." The page showed no card, toast or line (voice-2-refusal.png). Captions were not turned on.
- Why: The scripted session has one reply for every outcome, and a refusal is only spoken.
- Fix: Show the refusal's one-line reason in the dock with role display names. Size S to M. Repo: portal
- Ledger: new

#### CM-63: A candidate who opens the link early knocks and is told the interviewer knows
- Severity: major
- Kind: trust
- Where: `/join`, guest, 1440×900; `middleware/src/routes/interview-invite.ts:194-205`
- Evidence: OBSERVED and READ. The link was for "Tuesday, December 1 at 9:00 AM EST" and was opened on 30 November at 5:34 PM. After the three answers and the device step the page read "Waiting to be let in. The interviewer has been told you are here. You are meeting Hugo Marchetti. Keep this page open." `POST /api/interview-invite/knock` answered 200. The route rings the seats' bells with no check of the scheduled time. I did not open the interviewer's bell.
- Why: Knocking depends only on the steps before it.
- Fix: Before a window ahead of the time, show "Your interview is tomorrow at 9:00" and do not knock. Size S to M. Repo: middleware, portal
- Ledger: new; related to C-4
- Fixed: 1 December, `32453ece7`. The candidate's pages read in full on a phone, an early link does not knock, a second device has its own state; the record labels simulated runs; a deletion rewrites scorecard text and says what it leaves; a closed opening shows its state.

#### CM-64: Opening the link on a second device tells the first it no longer works
- Severity: minor
- Kind: content
- Where: `/join`, guest, two browsers
- Evidence: OBSERVED once. A second browser (390 wide) opened the same link and went on to the device check. The first, on reload, read "This link no longer works. Ask the person who sent it to you for a new one." The link still worked.
- Why: One session per link, by design; the dead page has one message for every cause.
- Fix: A separate "You opened this interview somewhere else" state. Size S to M. Repo: portal, middleware
- Ledger: new
- Fixed: 1 December, `32453ece7`. The candidate's pages read in full on a phone, an early link does not knock, a second device has its own state; the record labels simulated runs; a deletion rewrites scorecard text and says what it leaves; a closed opening shows its state.

#### CM-65: Guest page details
- Severity: minor
- Kind: consistency
- Where: `/join`; `portal/src/main.tsx:19`
- Evidence: OBSERVED.
  - The candidate's tab title is "Work Portal".
  - `/join/#<token>` mounts the staff app and shows "Nothing lives at /join/." On the mock that is the full Work shell as "Demo User · Member".
  - The landing and waiting pages say "Length 10 minutes" for a coding round.
- Why: The path is matched as exactly `/join`; the title is static.
- Fix: Match the trailing slash, set a neutral title, check the seed's length. Size S. Repo: portal, middleware
- Ledger: new
- Fixed: 1 December, `32453ece7`. The candidate's pages read in full on a phone, an early link does not knock, a second device has its own state; the record labels simulated runs; a deletion rewrites scorecard text and says what it leaves; a closed opening shows its state.

#### CM-66: A raw id and an article in Communication › Calls
- Severity: polish
- Kind: content
- Where: `/iq/communication/calls`, member and org-leader
- Evidence: OBSERVED. A row reads "Initiative p-auth-migration · Nora DaSilva". The empty state reads "A huddle on a initiative page appears here…".
- Why: `portal/src/pages/communication/TenantCallLog.tsx:32` builds "a ${where}". The row label was not traced.
- Fix: Use the initiative's name and "an". Size S. Repo: portal
- Ledger: new

#### CM-67: A member opening an initiative page fires a forbidden request
- Severity: minor
- Kind: broken
- Where: `/iq/projects/p-observability`, member (the Work lane's page, seen in passing)
- Evidence: OBSERVED for two people. `403 GET /api/run-reports?initiative=p-observability&outcome=failed&limit=200`, with a console error on each load.
- Why: The page asks without checking the capability.
- Fix: Gate the request. Size S. Repo: portal
- Ledger: new

### Re-checked
- CM-1: confirmed. The initiative header's Start call is disabled with the same sentence. With the call backend stubbed, calls, seats, chat and Milo all work without media.
- CM-14: confirmed, also in Access and on the guest page.
- CM-15: confirmed for Meetings and the voice log. Both are empty until a session is walked.
- CM-18: confirmed in Work and Assessment.
- CM-19: confirmed; a participant sees black recording thumbnails.
- CM-21: confirmed; the footer measured 45px.

### Already known
- V-4: now verified. Voice is offered in Work, Social, Assessment, Pipelines and Access, and not in Candidates: there is no footer control there, and `middleware/src/lib/voice/catalogue.ts:113-114` leaves it out.
- C-4: the knock rings the lead and the panel; CM-63 is its early case.
- M-6: Social is planned for Milo's next phase; today it has none (CM-55).

### Voice coverage
- A mechanical diff found the voice navigator's page list equal to the command palette's: none of 117 palette pages is missing.
- Candidates has no voice at all.
- Read in `catalogue.ts`:
  - `create` is offered in Work, Social and Access only (`:1008`), so nothing can be created by voice in Assessment or Pipelines.
  - `decide` is not offered in Social (`:962`).
  - `set_status` and `queue_work` are not offered in Access (`:922`, `:945`).
  - `computer` is Work only (`:832`).
- `docs/voice-tool-inventory.md` still describes five tenants.

### Coverage
| Page or flow | Roles walked | Depth | Notes |
|---|---|---|---|
| Meetings, calls, recordings, hangouts and logging routes in six tenants | org-leader, participant, community-admin, lead-assessor, operator, approver, recruiter | walked (load, facts) | 32 loads, no console or API errors |
| Seeded live huddle | community-admin, moderator, participant | walked | CM-52 |
| Live call on an initiative page, call backend stubbed | org-leader, sme, two members | walked twice | CM-50, CM-51, CM-53, CM-54 |
| Live huddle in #general, call backend stubbed | community-admin, moderator, participant | walked once | CM-51 |
| Milo: invite, notice, acknowledgement, reply, live transcript, menu, pause, spoken leave, minutes card | org-leader, sme | walked once | Cards, proposals, voice and invite-back left to the journey |
| Meetings list and meeting page | org-leader, sme; member and hr-admin as outsiders | walked | Outsiders get 404; no overflow at 390; page screenshots not viewed |
| Voice navigator, scripted | org-leader, member | walked once | On, read, confirm card, cancel, refusal, off |
| Voice log | org-leader | walked, 1440 and 390 | CM-59, CM-61 |
| Guest Join | guest | walked | No token, dead token, landing, answers, device step, waiting, second opening, revoke |
| Inline styles in the in-scope page sources | — | read | None found |

### Not covered
- Real audio and video, and the live voice: no "social" Docker profile and no paid key.
- The guest's ended page, the "let in" room, "I can't make this time", saying no to a required answer, and the interviewer's side of a knock.
- Milo's delete by the inviter, proposals and consent cards, its voice, inviting it back, and the spend entry. The journey asserts these; I did not re-walk them.
- Recordings: playback, transcript, sharing and deleting. Only the lists were loaded.
- Voice sessions in Social, Assessment, Pipelines and Access; captions, mute, and the daily limit (CM-60).
- Phone width, beyond the voice log, the meeting page's overflow and the guest landing.
- Not viewed: the guest contact sheet and the meeting page screenshots.
- Seen once and not traced: a second tab opened by a person in a call logged 404 on that call's `assistant/state`, `page` and `chat?limit=1`.
