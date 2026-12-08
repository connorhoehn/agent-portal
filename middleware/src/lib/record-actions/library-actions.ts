// Ledger W-7: the Agent library's section of the record-action registry.
//
// Kept in its own file so the initiative registry (registry.ts, ledger CO-2)
// is untouched: an asset is not an initiative's record, and its actions apply
// through the library's own routes (routes/library.ts), not the initiative
// routers dispatch.ts knows. The shape is the registry's: each action checks
// its arguments, says in one plain line what it will do, names the authority
// it reuses, and applies by sending the request into the existing route as the
// person (dispatch.ts dispatchInto), so the route's gate runs exactly as it
// does for a click.
//
// The proposer is the deterministic mapper below: the instructions an asset
// takes are three ("rename to …", "retire", "restore"), so no model is asked.
// The person applies the proposal; nothing here writes.

export type LibraryActionName = 'asset.rename' | 'asset.retire' | 'asset.restore';

type Rec = Record<string, unknown>;
type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

export const ASSET_NAME_MAX = 100;

export interface LibraryActionDef {
  name: LibraryActionName;
  label: string;
  schema: Record<string, string>;
  authority: string;
  route: string;
  parse(args: Rec): Checked<Rec>;
  line(args: Rec, asset: { name: string }): string;
  call(args: Rec, assetId: string): { method: 'PATCH' | 'POST'; path: string; body: Rec };
}

const GATE = "requireAction('ManageCanary') — the gate Prompt Studio's writes use";
const enc = encodeURIComponent;
const q = (s: string) => `“${s}”`;

/** A display name: trimmed, one line, at most ASSET_NAME_MAX characters. */
export function checkAssetName(v: unknown): Checked<string> {
  const name = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  if (!name) return { ok: false, error: 'name is required' };
  if (name.length > ASSET_NAME_MAX) return { ok: false, error: `name is at most ${ASSET_NAME_MAX} characters` };
  return { ok: true, value: name };
}

const noArgs = (args: Rec): Checked<Rec> =>
  Object.keys(args).length ? { ok: false, error: `takes no arguments (got ${Object.keys(args).join(', ')})` } : { ok: true, value: {} };

export const LIBRARY_ACTIONS: readonly LibraryActionDef[] = [
  {
    name: 'asset.rename', label: 'Rename the asset', schema: { name: 'the new display name' },
    authority: GATE, route: 'PATCH /api/library/:id',
    parse(args) {
      const stray = Object.keys(args).filter((k) => k !== 'name');
      if (stray.length) return { ok: false, error: `unknown field ${stray.join(', ')}` };
      const name = checkAssetName(args['name']);
      return name.ok ? { ok: true, value: { name: name.value } } : name;
    },
    line: (a, asset) => `Rename ${q(asset.name)} to ${q(String(a['name']))}`,
    call: (a, id) => ({ method: 'PATCH', path: `/${enc(id)}`, body: { name: a['name'] } }),
  },
  {
    name: 'asset.retire', label: 'Retire the asset', schema: {},
    authority: GATE, route: 'POST /api/library/:id/retire',
    parse: noArgs,
    line: (_a, asset) => `Retire ${q(asset.name)}: the library, Prompt Studio and Search stop listing it`,
    call: (_a, id) => ({ method: 'POST', path: `/${enc(id)}/retire`, body: {} }),
  },
  {
    name: 'asset.restore', label: 'Restore a retired asset', schema: {},
    authority: GATE, route: 'POST /api/library/:id/restore',
    parse: noArgs,
    line: (_a, asset) => `Restore ${q(asset.name)} to the library`,
    call: (_a, id) => ({ method: 'POST', path: `/${enc(id)}/restore`, body: {} }),
  },
];

const BY_NAME = new Map(LIBRARY_ACTIONS.map((a) => [a.name, a]));
export const libraryAction = (name: unknown): LibraryActionDef | null =>
  (typeof name === 'string' ? BY_NAME.get(name as LibraryActionName) ?? null : null);

/** The section as the palette and the voice read it: no functions. */
export const libraryActionCatalogue = () => LIBRARY_ACTIONS.map(({ name, label, schema }) => ({ name, label, schema }));

export interface LibraryOperation { action: LibraryActionName; args: Rec }

function unquote(v: string): string {
  const t = v.trim().replace(/[.!]+$/, '').trim();
  return /^(?:"[^"]*"|'[^']*'|“[^”]*”)$/.test(t) ? t.slice(1, -1).trim() : t;
}

/**
 * The short instruction an asset takes, as one operation, or null when the
 * text is not one of them. "rename to X", "rename it X", "call it X", "name it
 * X"; "retire" / "archive" (it); "restore" / "unretire" / "bring it back".
 */
export function mapLibraryInstruction(text: string): LibraryOperation | null {
  const raw = text.trim().replace(/^please\s+/i, '');
  const rename = /^(?:rename(?:\s+(?:it|this(?:\s+asset)?))?(?:\s+(?:to|as))?|call\s+it|name\s+it)\s+(.+)$/i.exec(raw);
  if (rename) {
    const name = unquote(rename[1] ?? '');
    return name ? { action: 'asset.rename', args: { name } } : null;
  }
  const simple = raw.toLowerCase().replace(/[.!]+$/, '').trim();
  if (/^(?:retire|archive)(?:\s+(?:it|this(?:\s+asset)?))?$/.test(simple)) return { action: 'asset.retire', args: {} };
  if (/^(?:restore|unretire|bring\s+back)(?:\s+(?:it|this(?:\s+asset)?))?(?:\s+back)?$/.test(simple)) return { action: 'asset.restore', args: {} };
  return null;
}

/** Check one operation against the section and the asset's state. The reason it cannot run, or the checked args. */
export function checkLibraryOperation(op: unknown, asset: { lifecycleStatus: string; name: string }): Checked<LibraryOperation & { def: LibraryActionDef }> {
  const o = (op ?? {}) as Rec;
  const def = libraryAction(o['action']);
  if (!def) return { ok: false, error: 'not an Agent library action' };
  const args = (o['args'] && typeof o['args'] === 'object' ? o['args'] : {}) as Rec;
  const parsed = def.parse(args);
  if (!parsed.ok) return parsed;
  const retired = asset.lifecycleStatus === 'retired';
  if (def.name === 'asset.retire' && retired) return { ok: false, error: 'it is already retired' };
  if (def.name === 'asset.restore' && !retired) return { ok: false, error: 'it is not retired' };
  if (def.name === 'asset.rename' && parsed.value['name'] === asset.name) return { ok: false, error: 'it already has that name' };
  return { ok: true, value: { action: def.name, args: parsed.value, def } };
}
