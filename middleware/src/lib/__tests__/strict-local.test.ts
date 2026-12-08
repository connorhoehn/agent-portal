// The local strict profile (ledger P-20, lib/strict-local.ts): the mock world
// with no demo identity. It must boot without a policy store (deciding from the
// Cedar seeds), refuse every combination that would make it something else, and
// leave every default untouched when it is not asked for.

jest.mock('../role-registry.js', () => ({
  roleRegistry: () => [
    { id: 'admin', tenant: null, label: 'Admin', summary: '', capabilities: ['*'] },
    { id: 'assessor', tenant: 'assessment', label: 'Assessor', summary: '',
      capabilities: ['ViewAssessment', 'ScoreAssessment'] },
  ],
}));
jest.mock('../../config.js', () => ({
  config: { auth: { policyStoreId: undefined, cognito: null }, mock: { aurora: true } },
}));
jest.mock('@aws-sdk/client-verifiedpermissions', () => ({
  VerifiedPermissionsClient: class { send() { return Promise.resolve({}); } },
  IsAuthorizedCommand: class {},
}));

import { strictLocalMode, strictLocalProblems } from '../strict-local.js';
import { securityPreconditions } from '../runtime-profile.js';
import { isAllowed } from '../authz.js';

const STRICT = { AUTH_STRICT_LOCAL: 'true', MOCK_AURORA: 'true', NODE_ENV: 'development', SESSION_SIGNING_KEY_DEV: 'k' } as NodeJS.ProcessEnv;

describe('the strict local profile', () => {
  it('is off unless asked for, and then changes nothing', () => {
    expect(strictLocalMode({})).toBe(false);
    expect(strictLocalProblems({})).toEqual([]);
    // Without the dev flag and without the profile, the old refusal stands.
    expect(securityPreconditions({ NODE_ENV: 'development' }).join('\n')).toMatch(/POLICY_STORE_ID unset/);
    expect(securityPreconditions({ NODE_ENV: 'development', INSECURE_DEV_MODE: 'true' })).toEqual([]);
  });

  it('boots on the mock with a signing key and no policy store', () => {
    expect(strictLocalMode(STRICT)).toBe(true);
    expect(securityPreconditions(STRICT)).toEqual([]);
  });

  it('still needs a signing key: never the published dev key', () => {
    const { SESSION_SIGNING_KEY_DEV: _k, ...noKey } = STRICT;
    expect(securityPreconditions(noKey).join('\n')).toMatch(/SESSION_SIGNING_SECRET_ARN unset/);
  });

  it('refuses production, the dev flag beside it, and a non-mock world', () => {
    for (const env of [
      { ...STRICT, NODE_ENV: 'production' },
      { ...STRICT, INSECURE_DEV_MODE: 'true' },
      { ...STRICT, MOCK_AURORA: '' },
    ]) {
      expect(strictLocalMode(env)).toBe(false);
      expect(strictLocalProblems(env).length).toBeGreaterThan(0);
    }
    // The dev flag wins the shortcut check, so the contradiction is reported by
    // strictLocalProblems; securityPreconditions refuses the other two.
    expect(securityPreconditions({ ...STRICT, NODE_ENV: 'production' }).join('\n')).toMatch(/not allowed in production/);
    expect(securityPreconditions({ ...STRICT, MOCK_AURORA: '' }).join('\n')).toMatch(/mock world only/);
  });
});

describe('authorization under the strict profile decides from the Cedar seeds', () => {
  const saved = { ...process.env };
  afterEach(() => { process.env = { ...saved }; });
  const assessor = { sub: 'u-asha', role: 'assessor', tenant: 'assessment' };

  it('allows what the seeds grant and denies the rest', async () => {
    process.env = { ...saved, ...STRICT, INSECURE_DEV_MODE: '' };
    expect(await isAllowed(assessor, 'ScoreAssessment')).toBe(true);
    expect(await isAllowed(assessor, 'ApproveException')).toBe(false);
  });

  it('denies everything with neither the dev flag nor the profile', async () => {
    process.env = { ...saved, INSECURE_DEV_MODE: '', AUTH_STRICT_LOCAL: '' };
    expect(await isAllowed({ ...assessor, sub: 'u-asha-2' }, 'ScoreAssessment')).toBe(false);
  });
});
