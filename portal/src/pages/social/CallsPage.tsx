// /social/calls — your call log.
// The page is the social chat workspace (SocialChatWorkspace.tsx) with the
// shelf's Calls destination open: the log is CallLogPane.tsx.

import SocialChatWorkspace from './SocialChatWorkspace';

export default function CallsPage() {
  return <SocialChatWorkspace route="calls" />;
}
