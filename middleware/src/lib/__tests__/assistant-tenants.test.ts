// Which tenants reach Milo, and so which sessions GET /api/session/me tells about it (ledger S-6, audit CM-55).
jest.mock('../../config.js', () => ({ config: { mock: { aurora: false } } }));
import { assistantTenant, isSocialLobby } from '../assistant-tenants.js';

describe('assistantTenant', () => {
  const before = process.env['INTERVIEWS_ENABLED'];
  afterEach(() => { if (before === undefined) delete process.env['INTERVIEWS_ENABLED']; else process.env['INTERVIEWS_ENABLED'] = before; });

  it('Work and Social reach Milo; Assessment, Pipelines and Access do not', () => {
    expect(assistantTenant('orgiq')).toBe(true);
    expect(assistantTenant('social')).toBe(true);
    for (const t of ['assessment', 'pipelines', 'access', '', null, undefined]) expect(assistantTenant(t)).toBe(false);
  });

  it('interviews only while the tenant is on', () => {
    process.env['INTERVIEWS_ENABLED'] = 'true';
    expect(assistantTenant('interviews')).toBe(true);
    process.env['INTERVIEWS_ENABLED'] = 'false';
    expect(assistantTenant('interviews')).toBe(false);
  });

  it('a Social lobby is one of the social: families', () => {
    expect(isSocialLobby('social:ch:general')).toBe(true);
    expect(isSocialLobby('orgiq:initiative:p1')).toBe(false);
    expect(isSocialLobby(null)).toBe(false);
  });
});
