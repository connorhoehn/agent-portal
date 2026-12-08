// One edit by Milo to an interview's shared document that is not typing into the pad's text (row C-8, the turn owner's
// interview tools): the pad's language (milo-tools/pad-language.ts) and a note on the whiteboard (milo-tools/board-write.ts).
//
// The same seat and the same door as Milo's pad writer (./milo-writer.ts, ./milo-seat.ts): a grant opened for this one edit, a
// token for it, a socket to this process's own /ws gateway, where the document's own authority decides the subscribe and the
// write (../board/authority.ts admits Milo's seat on the board of the grant's interview, as ../pad/authority.ts does the pad).
// In order: subscribe; the sync barrier (an empty update with an id, acknowledged after everything the subscribe sent); `edit`
// on the document as it stands, in one transaction of Milo's own; that update sent with an id and its acknowledgement waited for;
// the socket and the grant closed whatever happened. Bounded by MILO_SYNC_TIMEOUT_MS and MILO_WRITE_TIMEOUT_MS. Never throws.
import { randomBytes } from 'node:crypto';
import WebSocket from 'ws';
import * as Y from 'yjs';
import { realtimeSigningSecret } from '../../realtime-token.js';
import { closeMiloPadGrant, mintMiloPadToken, openMiloPadGrant } from './milo-seat.js';
import { MILO_SYNC_TIMEOUT_MS, MILO_WRITE_TIMEOUT_MS, ownGatewayUrl } from './milo-writer.js';

/** What `edit` does with the document as it stands: false changes nothing (the edit is not wanted, or already true). */
export type MiloDocEdit = (doc: Y.Doc) => boolean;
export type MiloDocEditResult = { ok: true } | { ok: false; code: 'unavailable' | 'refused' | 'timeout' | 'nothing' };

export interface MiloDocDeps { gatewayUrl: () => string; secret: () => string | null; syncMs: number; writeMs: number }
const DEFAULTS: MiloDocDeps = { gatewayUrl: () => ownGatewayUrl(), secret: realtimeSigningSecret, syncMs: MILO_SYNC_TIMEOUT_MS, writeMs: MILO_WRITE_TIMEOUT_MS };
let overrides: Partial<MiloDocDeps> = {};
/** Tests: point the edit at a test gateway; `null` puts the defaults back. */
export function setMiloDocDeps(next: Partial<MiloDocDeps> | null): void { overrides = next ?? {}; }

/** Make `edit` to the document on `channel` (the pad's or the board's of `interviewId`) as Milo. */
export async function editDocAsMilo(interviewId: string, channel: string | null, edit: MiloDocEdit): Promise<MiloDocEditResult> {
  const d: MiloDocDeps = { ...DEFAULTS, ...overrides };
  const secret = d.secret();
  if (!channel || !secret) return { ok: false, code: 'unavailable' };
  const grant = openMiloPadGrant(interviewId);
  try {
    const token = await mintMiloPadToken({ interviewId, grant }, secret);
    return await exchange(d, token, channel, edit);
  } catch {
    return { ok: false, code: 'unavailable' };
  } finally {
    closeMiloPadGrant(grant);
  }
}

function exchange(d: MiloDocDeps, token: string, channel: string, edit: MiloDocEdit): Promise<MiloDocEditResult> {
  return new Promise((resolve) => {
    const doc = new Y.Doc();
    const syncId = `milo-sync-${randomBytes(6).toString('hex')}`;
    const writeId = `milo-edit-${randomBytes(6).toString('hex')}`;
    let done = false;
    let sent = false;
    const socket = new WebSocket(d.gatewayUrl(), ['bearer-token-v1', token], { handshakeTimeout: 5000, maxPayload: 8 * 1024 * 1024 });
    let timer = setTimeout(() => finish({ ok: false, code: 'timeout' }), d.syncMs);
    function finish(out: MiloDocEditResult): void {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { socket.close(); } catch { /* already closed */ }
      doc.destroy();
      resolve(out);
    }
    const send = (frame: Record<string, unknown>) => socket.send(JSON.stringify({ service: 'crdt', channel, ...frame }));
    const write = () => {
      let update: Uint8Array | null = null;
      const take = (u: Uint8Array, origin: unknown) => { if (origin === 'milo') update = u; };
      doc.on('update', take);
      let changed = false;
      try { doc.transact(() => { changed = edit(doc); }, 'milo'); } catch { changed = false; }
      doc.off('update', take);
      if (!changed || !update) { finish({ ok: false, code: 'nothing' }); return; }
      clearTimeout(timer);
      timer = setTimeout(() => finish({ ok: false, code: 'timeout' }), d.writeMs);
      sent = true;
      send({ action: 'update', update: Buffer.from(update).toString('base64'), updateId: writeId });
    };
    socket.on('open', () => send({ action: 'subscribe' }));
    socket.on('message', (raw) => {
      let m: Record<string, unknown>;
      try { m = JSON.parse(raw.toString()) as Record<string, unknown>; } catch { finish({ ok: false, code: 'refused' }); return; }
      if (m['type'] === 'error') { finish({ ok: false, code: 'refused' }); return; }
      if (m['channel'] !== channel) return;
      const bytes = m['type'] === 'crdt:snapshot' ? m['snapshot'] : m['type'] === 'crdt:update' ? m['update'] : undefined;
      if (typeof bytes === 'string') {
        try { Y.applyUpdate(doc, new Uint8Array(Buffer.from(bytes, 'base64')), 'remote'); } catch { /* a frame Yjs cannot read changes nothing */ }
        return;
      }
      if (m['type'] === 'crdt' && m['action'] === 'subscribed') { send({ action: 'update', update: Buffer.from(Y.encodeStateAsUpdate(new Y.Doc())).toString('base64'), updateId: syncId }); return; }
      if (m['type'] === 'crdt:persisted' && m['updateId'] === syncId && !sent) { write(); return; }
      if (m['type'] === 'crdt:persisted' && m['updateId'] === writeId) { finish({ ok: true }); return; }
      if (m['type'] === 'crdt:persistence-error') finish({ ok: false, code: 'refused' });
    });
    socket.on('unexpected-response', () => finish({ ok: false, code: 'refused' }));
    socket.on('error', () => finish({ ok: false, code: 'unavailable' }));
    socket.on('close', () => finish({ ok: false, code: 'refused' }));
  });
}
