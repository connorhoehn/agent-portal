// Wire contracts for /api/library — the one catalog.

export type AssetKind = 'system' | 'prompt' | 'evaluator';
export type AssetTier = 'sandbox' | 'internal' | 'endpoint';
export type VarSource = 'literal' | 'caller' | 'retrieved' | 'untrusted';

export interface ContractVariable {
  name: string;
  type: string;
  required: boolean;
  source: VarSource;
  default?: string;
  description?: string;
  options?: string[];
}

export interface AssetContract {
  kind: AssetKind;
  tier: AssetTier;
  variables: ContractVariable[];
  guardrailId?: string | null;
}

export interface LibraryAsset {
  id: string;
  name: string;
  description: string;
  kind: AssetKind;
  tier: AssetTier;
  roles: string[];
  tags: string[];
  ownerName: string | null;
  version: string;
  lifecycleStatus: string;
  contract: AssetContract;
  evalPassRate: number | null;
  usedBy: string[];
  updatedAt: string;
  template: string;
  signoffs: number;
  designReviewId?: string | null;
}

export interface LibraryResponse {
  assets: LibraryAsset[];
  facets: { kind: Record<string, number>; tier: Record<string, number>; role: Record<string, number> };
  total: number;
}

export interface ReadinessChecks {
  contractComplete: boolean;
  undeclared: string[];
  hasOwner: boolean;
  evaluated: boolean;
  evalPassRate: number | null;
  /** Where the pass rate came from: only `model` counts toward release. */
  evalSource?: 'model' | 'simulated' | 'none';
  /** Where THIS version's recorded rate came from (ledger AU-3). */
  evalRateSource?: 'model' | 'simulated' | 'manual' | null;
  guardrailBound: boolean;
  signoffs: number;
}

/** One row of the release gate, as every release write checks it (ledger AU-3). */
export interface GateCheck { id: string; label: string; met: boolean; detail?: string }

export interface Readiness {
  ok: boolean;
  reason?: string;
  tier: AssetTier;
  checks: ReadinessChecks;
  /** The release gate's own checklist: the same rows a release write refuses on. */
  gate?: GateCheck[];
  /** What a release of this version would stand on now; 'simulated' only in development. */
  basis?: 'model' | 'simulated' | null;
  /** What the last release of this version stood on. */
  releaseBasis?: 'model' | 'simulated' | null;
  /** The version was live before, so going back to it is a rollback the writes allow. */
  rollbackAllowed?: boolean;
}

export interface AssetDetail {
  asset: LibraryAsset;
  readiness: Readiness;
  related: Array<{ asset: LibraryAsset; score: number; reason: string }>;
}
