// Ledger AC-2 (audit PA-8): "Ask for access" on the refusal page of a workspace the person cannot enter
// (pages/NoAccessPage.tsx `OtherWorkspacePage`). The server decides who may ask and for what
// (middleware routes/access-requests-quick.ts `entryAsk`: the workspace's entry role, for yourself); this
// model only reads GET /api/access-requests/entry and says what the page shows.

import { waitingOn } from '../pages/projects/budgetAccessModel.ts';
import type { AccessRequest } from './accessRequests.ts';

export const ENTRY_API = '/api/access-requests/entry';
export const entryUrl = (tenant: string): string => `${ENTRY_API}?tenant=${encodeURIComponent(tenant)}`;

export interface EntryAskData {
  tenant: string;
  tenantTitle: string;
  item: { id: string; title: string } | null;
  canEnter: boolean;
  usesForm: boolean;
  request: AccessRequest | null;
  requestable?: false;
}

export type EntryAskView =
  | { action: 'file'; label: string; status: null }
  | { action: 'form'; label: string; status: null; href: string }
  | { action: null; status: string | null };

const OPEN = new Set(['draft', 'submitted', 'pending']);
const LABEL = 'Ask for access';

/** What the refusal page offers: file in place, open the Access form, or the state of the request already filed. */
export function entryAskView(d: EntryAskData | null | undefined): EntryAskView {
  if (!d || !d.item || d.canEnter || d.requestable === false) return { action: null, status: null };
  const r = d.request;
  if (r && OPEN.has(r.status)) {
    return { action: null, status: `You asked for access to ${d.tenantTitle}. ${sentence(waitingOn(r))} decides it; the bell tells you the answer.` };
  }
  if (r?.status === 'blocked') {
    return { action: null, status: `You asked for access to ${d.tenantTitle}; it was stopped by a separation-of-duties policy; an access admin decides whether it goes ahead.` };
  }
  if (r && (r.status === 'approved' || r.status === 'provisioned' || r.status === 'active')) {
    return { action: null, status: `Your access to ${d.tenantTitle} was granted; Switch workspace appears here within two minutes.` };
  }
  if (d.usesForm) return { action: 'form', label: LABEL, status: null, href: `/access/requests/new?item=${encodeURIComponent(d.item.id)}` };
  return { action: 'file', label: LABEL, status: null };
}

const sentence = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
