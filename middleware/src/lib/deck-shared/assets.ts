// Deck images (ledger K-1): an asset store behind one interface, local first.
//
// A slide names its picture by asset id (`image.assetId`, a person's photo on
// a people slide); the bytes live here, never in the spec and never at a
// public address. Every asset belongs to one deck of one tenant: it is written
// by someone who may save that deck and read back only through that deck's own
// read rule (the deck routes proxy the bytes), and it goes when the deck goes.
//
// The store is chosen by DECK_ASSET_STORE:
//   memory  the process's own map (the default under jest; nothing on disk)
//   disk    files under DECK_ASSET_DIR (default middleware/.data/deck-assets), the local default
//   s3      objects under DECK_ASSET_BUCKET / DECK_ASSET_PREFIX (default `deck-assets/`)
// No test reaches S3: the S3 store is only built when the env asks for it.
//
// What an upload must be: a PNG or JPEG (the painters draw only those), its
// declared type matching its first bytes, at most DECK_ASSET_MAX_BYTES and at
// most DECK_ASSET_MAX_PIXELS on a side. Text chunks and metadata segments
// (EXIF, which can carry where a photo was taken) are dropped before storing.
// The id is the stored bytes' hash, so the same picture uploaded twice is one
// asset and a cached slide image never outlives the picture it drew.

import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile, rename } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { DeckSpec } from '@connorhoehn/realtime-modules/deck';
import type { PaintPngOptions } from '@connorhoehn/realtime-modules/deck/paint-png';
import type { DeckHostTenant } from './themes.js';

export type DeckAssetType = 'image/png' | 'image/jpeg';
/** Asset id -> bytes, the painters' `images` option. */
export type DeckImageSet = NonNullable<PaintPngOptions['images']>;
export const DECK_ASSET_TYPES: readonly DeckAssetType[] = ['image/png', 'image/jpeg'];
export const DECK_ASSET_MAX_BYTES = 5 * 1024 * 1024;
export const DECK_ASSET_MAX_PIXELS = 6000;
/** The most pictures one deck holds. */
export const DECK_ASSET_MAX_PER_DECK = 60;

const ASSET_ID = /^img-[0-9a-f]{32}$/;
export const isDeckAssetId = (v: unknown): v is string => typeof v === 'string' && ASSET_ID.test(v);
// Deck ids across the tenants are short prefixed tokens; anything else never reaches a path or a key.
const SAFE_DECK_ID = /^[A-Za-z0-9_-]{1,80}$/;

export interface DeckAsset { bytes: Buffer; contentType: DeckAssetType }

export interface DeckAssetStore {
  readonly kind: 'memory' | 'disk' | 's3';
  put(tenant: DeckHostTenant, deckId: string, assetId: string, asset: DeckAsset): Promise<void>;
  get(tenant: DeckHostTenant, deckId: string, assetId: string): Promise<DeckAsset | null>;
  count(tenant: DeckHostTenant, deckId: string): Promise<number>;
  /** Removes every asset of the deck; returns how many went. */
  removeDeck(tenant: DeckHostTenant, deckId: string): Promise<number>;
}

const keyOf = (tenant: string, deckId: string): string => {
  if (!SAFE_DECK_ID.test(deckId)) throw new Error('deck id is not a storable key');
  return `${tenant}/${deckId}`;
};
const extOf = (type: DeckAssetType): string => (type === 'image/png' ? 'png' : 'jpg');
const typeOfExt = (name: string): DeckAssetType | null => (name.endsWith('.png') ? 'image/png' : name.endsWith('.jpg') ? 'image/jpeg' : null);

export function memoryDeckAssetStore(): DeckAssetStore {
  const decks = new Map<string, Map<string, DeckAsset>>();
  return {
    kind: 'memory',
    async put(tenant, deckId, assetId, asset) {
      const k = keyOf(tenant, deckId);
      const m = decks.get(k) ?? new Map<string, DeckAsset>();
      m.set(assetId, { bytes: Buffer.from(asset.bytes), contentType: asset.contentType });
      decks.set(k, m);
    },
    async get(tenant, deckId, assetId) {
      const a = decks.get(keyOf(tenant, deckId))?.get(assetId);
      return a ? { bytes: Buffer.from(a.bytes), contentType: a.contentType } : null;
    },
    async count(tenant, deckId) { return decks.get(keyOf(tenant, deckId))?.size ?? 0; },
    async removeDeck(tenant, deckId) {
      const k = keyOf(tenant, deckId);
      const n = decks.get(k)?.size ?? 0;
      decks.delete(k);
      return n;
    },
  };
}

export function diskDeckAssetStore(root: string): DeckAssetStore {
  const dir = (tenant: string, deckId: string) => join(root, keyOf(tenant, deckId));
  const names = async (tenant: string, deckId: string): Promise<string[]> => {
    try { return (await readdir(dir(tenant, deckId))).filter((n) => typeOfExt(n) && ASSET_ID.test(n.replace(/\.(png|jpg)$/, ''))); } catch { return []; }
  };
  return {
    kind: 'disk',
    async put(tenant, deckId, assetId, asset) {
      const d = dir(tenant, deckId);
      await mkdir(d, { recursive: true });
      const file = join(d, `${assetId}.${extOf(asset.contentType)}`);
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, asset.bytes);
      await rename(tmp, file);
    },
    async get(tenant, deckId, assetId) {
      for (const type of DECK_ASSET_TYPES) {
        try { return { bytes: await readFile(join(dir(tenant, deckId), `${assetId}.${extOf(type)}`)), contentType: type }; } catch { /* the other type */ }
      }
      return null;
    },
    async count(tenant, deckId) { return (await names(tenant, deckId)).length; },
    async removeDeck(tenant, deckId) {
      const n = (await names(tenant, deckId)).length;
      await rm(dir(tenant, deckId), { recursive: true, force: true });
      return n;
    },
  };
}

/** Objects under `<prefix><tenant>/<deckId>/<assetId>.<ext>`, private to the bucket; the SDK is loaded only when this store is chosen. */
export function s3DeckAssetStore(bucket: string, prefix: string, region: string): DeckAssetStore {
  type S3 = typeof import('@aws-sdk/client-s3');
  let sdk: Promise<{ m: S3; client: InstanceType<S3['S3Client']> }> | null = null;
  const s3 = () => (sdk ??= import('@aws-sdk/client-s3').then((m) => ({ m, client: new m.S3Client({ region }) })));
  const base = (tenant: string, deckId: string) => `${prefix}${keyOf(tenant, deckId)}/`;
  const list = async (tenant: string, deckId: string): Promise<string[]> => {
    const { m, client } = await s3();
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const out = await client.send(new m.ListObjectsV2Command({ Bucket: bucket, Prefix: base(tenant, deckId), ...(token ? { ContinuationToken: token } : {}) }));
      for (const o of out.Contents ?? []) if (o.Key) keys.push(o.Key);
      token = out.IsTruncated ? out.NextContinuationToken : undefined;
    } while (token);
    return keys;
  };
  return {
    kind: 's3',
    async put(tenant, deckId, assetId, asset) {
      const { m, client } = await s3();
      await client.send(new m.PutObjectCommand({
        Bucket: bucket, Key: `${base(tenant, deckId)}${assetId}.${extOf(asset.contentType)}`, Body: asset.bytes,
        ContentType: asset.contentType, ServerSideEncryption: 'AES256',
      }));
    },
    async get(tenant, deckId, assetId) {
      const { m, client } = await s3();
      for (const type of DECK_ASSET_TYPES) {
        try {
          const out = await client.send(new m.GetObjectCommand({ Bucket: bucket, Key: `${base(tenant, deckId)}${assetId}.${extOf(type)}` }));
          if (out.Body) return { bytes: Buffer.from(await out.Body.transformToByteArray()), contentType: type };
        } catch (error) {
          if ((error as { name?: string }).name !== 'NoSuchKey') throw error;
        }
      }
      return null;
    },
    async count(tenant, deckId) { return (await list(tenant, deckId)).length; },
    async removeDeck(tenant, deckId) {
      const keys = await list(tenant, deckId);
      if (!keys.length) return 0;
      const { m, client } = await s3();
      for (let i = 0; i < keys.length; i += 1000) {
        await client.send(new m.DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: keys.slice(i, i + 1000).map((Key) => ({ Key })), Quiet: true } }));
      }
      return keys.length;
    },
  };
}

/** The store DECK_ASSET_STORE names (see the header). */
export function deckAssetStoreFromEnv(env: NodeJS.ProcessEnv = process.env): DeckAssetStore {
  const chosen = env['DECK_ASSET_STORE'] ?? (env['JEST_WORKER_ID'] !== undefined || env['NODE_ENV'] === 'test' ? 'memory' : 'disk');
  if (chosen === 'memory') return memoryDeckAssetStore();
  if (chosen === 'disk') return diskDeckAssetStore(resolve(env['DECK_ASSET_DIR'] ?? join(process.cwd(), '.data', 'deck-assets')));
  if (chosen === 's3') {
    const bucket = env['DECK_ASSET_BUCKET'];
    if (!bucket) throw new Error('DECK_ASSET_STORE=s3 needs DECK_ASSET_BUCKET');
    return s3DeckAssetStore(bucket, env['DECK_ASSET_PREFIX'] ?? 'deck-assets/', env['AWS_REGION'] ?? 'us-east-1');
  }
  throw new Error(`DECK_ASSET_STORE must be memory, disk or s3 (got ${chosen})`);
}

let store: DeckAssetStore | null = null;
export const deckAssets = (): DeckAssetStore => (store ??= deckAssetStoreFromEnv());
/** Tests only. */
export function setDeckAssetStoreForTests(next: DeckAssetStore | null): void { store = next; }

// ─── Checking and cleaning an upload ─────────────────────────────────────────

function sniff(b: Buffer): DeckAssetType | null {
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  return null;
}

/** Pixel width and height from a PNG's IHDR or a JPEG's start-of-frame (the engine reads them the same way to crop). */
function imageSize(b: Buffer, type: DeckAssetType): { width: number; height: number } | undefined {
  if (type === 'image/png') return b.length > 24 ? { width: b.readUInt32BE(16), height: b.readUInt32BE(20) } : undefined;
  let o = 2;
  while (o + 9 < b.length) {
    if (b[o] !== 0xff) return undefined;
    const marker = b[o + 1]!;
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) return { height: b.readUInt16BE(o + 5), width: b.readUInt16BE(o + 7) };
    o += 2 + b.readUInt16BE(o + 2);
  }
  return undefined;
}

// PNG chunks a picture needs; text, time and EXIF chunks are dropped.
const PNG_DROP = new Set(['tEXt', 'zTXt', 'iTXt', 'eXIf', 'tIME']);

function stripPng(b: Buffer): Buffer | null {
  const parts: Buffer[] = [b.subarray(0, 8)];
  let o = 8;
  let ended = false;
  while (o + 12 <= b.length) {
    const len = b.readUInt32BE(o);
    const type = b.toString('latin1', o + 4, o + 8);
    const end = o + 12 + len;
    if (end > b.length) return null;
    if (!PNG_DROP.has(type)) parts.push(b.subarray(o, end));
    o = end;
    if (type === 'IEND') { ended = true; break; }
  }
  return ended ? Buffer.concat(parts) : null;
}

/** Drops APP1–APP15 (EXIF, XMP, ICC beyond APP0's JFIF) and comment segments; the scan data is kept as is. */
function stripJpeg(b: Buffer): Buffer | null {
  const parts: Buffer[] = [b.subarray(0, 2)];
  let o = 2;
  while (o + 4 <= b.length) {
    if (b[o] !== 0xff) return null;
    const marker = b[o + 1]!;
    if (marker === 0xda) { parts.push(b.subarray(o)); return Buffer.concat(parts); } // start of scan: the rest is image data
    const len = b.readUInt16BE(o + 2);
    const end = o + 2 + len;
    if (len < 2 || end > b.length) return null;
    const metadata = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!metadata) parts.push(b.subarray(o, end));
    o = end;
  }
  return null;
}

export type UploadCheck = { ok: true; asset: DeckAsset; assetId: string; width: number; height: number } | { ok: false; status: 400 | 413 | 415; reason: string };

/** Checks an upload's type, size and pixel size, strips its metadata, and names it by its hash. */
export function checkDeckImageUpload(declared: string | undefined, body: unknown): UploadCheck {
  const type = (declared ?? '').split(';')[0]!.trim().toLowerCase();
  if (!DECK_ASSET_TYPES.includes(type as DeckAssetType)) return { ok: false, status: 415, reason: 'A slide picture must be a PNG or JPEG file.' };
  if (!Buffer.isBuffer(body) || body.length === 0) return { ok: false, status: 400, reason: 'The upload was empty.' };
  if (body.length > DECK_ASSET_MAX_BYTES) return { ok: false, status: 413, reason: `A slide picture can be at most ${DECK_ASSET_MAX_BYTES / (1024 * 1024)} MB.` };
  if (sniff(body) !== type) return { ok: false, status: 415, reason: `The file is not the ${type === 'image/png' ? 'PNG' : 'JPEG'} it says it is.` };
  const clean = type === 'image/png' ? stripPng(body) : stripJpeg(body);
  if (!clean) return { ok: false, status: 400, reason: 'The picture could not be read; it may be damaged.' };
  const size = imageSize(clean, type as DeckAssetType);
  if (!size || size.width < 1 || size.height < 1) return { ok: false, status: 400, reason: 'The picture could not be read; it may be damaged.' };
  if (size.width > DECK_ASSET_MAX_PIXELS || size.height > DECK_ASSET_MAX_PIXELS) {
    return { ok: false, status: 413, reason: `A slide picture can be at most ${DECK_ASSET_MAX_PIXELS} pixels on a side.` };
  }
  const assetId = `img-${createHash('sha256').update(clean).digest('hex').slice(0, 32)}`;
  return { ok: true, asset: { bytes: clean, contentType: type as DeckAssetType }, assetId, ...size };
}

// ─── What the painters are handed ────────────────────────────────────────────

/** Every asset id a spec names (image slides and people photos). */
export function specAssetIds(spec: DeckSpec): string[] {
  const ids = new Set<string>();
  for (const slide of spec.slides) {
    const s = slide as { image?: { assetId?: unknown }; people?: Array<{ assetId?: unknown }> };
    if (isDeckAssetId(s.image?.assetId)) ids.add(s.image.assetId);
    for (const p of s.people ?? []) if (isDeckAssetId(p.assetId)) ids.add(p.assetId);
  }
  return [...ids];
}

/** The bytes of the deck's pictures a spec names, for the painters; an id the deck does not hold is left out (the engine draws its placeholder). */
export async function deckImagesFor(tenant: DeckHostTenant, deckId: string, spec: DeckSpec): Promise<DeckImageSet | undefined> {
  const ids = specAssetIds(spec);
  if (!ids.length || !SAFE_DECK_ID.test(deckId)) return undefined;
  const out: Record<string, { data: Uint8Array; type: DeckAssetType }> = {};
  for (const id of ids) {
    const a = await deckAssets().get(tenant, deckId, id);
    if (a) out[id] = { data: a.bytes, type: a.contentType };
  }
  return Object.keys(out).length ? out : undefined;
}

/** Removes a deleted deck's pictures. Never throws: a deck delete has already happened, so a failure is logged and left for a sweep. */
export async function removeDeckAssets(tenant: DeckHostTenant, deckId: string): Promise<number> {
  try { return await deckAssets().removeDeck(tenant, deckId); } catch (error) {
    console.warn(`[deck-assets] could not remove the pictures of ${tenant} deck ${deckId}: ${error instanceof Error ? error.message : String(error)}`);
    return 0;
  }
}
