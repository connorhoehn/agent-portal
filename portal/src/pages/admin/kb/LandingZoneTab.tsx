// Where documents go in: the files that landed under this knowledge base's
// prefix, an upload for the people who may add files, a delete on each row
// (confirmed in place), and the way to let someone else add files without
// access — a share link, made on the Knowledge page (W-9, audit WB-42/WB-44).

import { Link } from 'react-router';
import { Card, CardHeader, Inline, Stack, T } from '@connorhoehn/ui-components/shared';
import { LandingZoneBrowser } from '../../../components/kb/LandingZoneBrowser';
import type { KbRegistryEntry } from './types';

export function LandingZoneTab({
  kb,
  showSyncHint,
  onChange,
}: {
  kb: KbRegistryEntry;
  /** Whether the Sync Now control actually renders for this role on this
   *  KB — pointing someone at a control they cannot see is worse than no
   *  instruction at all (DEFECTS.md #18). */
  showSyncHint: boolean;
  /** After an upload or a delete: the page refreshes its counts. */
  onChange?: () => void;
}) {
  return (
    <Card padding="md">
      <Stack gap="md">
        <CardHeader
          title="Landing zone"
          subtitle={
            showSyncHint
              ? 'Files that landed for this knowledge base. Run Sync now to index new ones.'
              : 'Files that landed for this knowledge base.'
          }
        />
        <LandingZoneBrowser kbId={kb.id} s3Prefix={kb.s3Prefix} {...(onChange ? { onChange } : {})} />
        <Inline gap="xs" align="center">
          <T as="span" size="xs" tone="tertiary">To let someone add files without access:</T>
          <T as="span" size="xs"><Link to="/admin/knowledge">make a share link on the Knowledge page</Link></T>
        </Inline>
      </Stack>
    </Card>
  );
}
