// AT-7 (audit SW-26, AS-11): a tenant's embedded Communication lists its own channels first and never another
// tenant's: a channel bound to a Work initiative does not appear in Assessment's channel list.
import { channelsForHost } from '../plane-channels.js';

const ch = (slug: string) => ({ slug, channel: `social:ch:${slug}` });
const bindings = [
  { tenant: 'orgiq', channel: 'social:ch:auth-migration' },
  { tenant: 'orgiq', channel: 'social:ch:observability' },
  { tenant: 'assessment', channel: 'social:ch:team-001' },
];

describe('channelsForHost', () => {
  it('drops channels bound to another tenant and lists the host tenant\'s own first', () => {
    const out = channelsForHost([ch('auth-migration'), ch('general'), ch('observability'), ch('team-001')], bindings, 'assessment');
    expect(out.map((c) => c.slug)).toEqual(['team-001', 'general']);
  });

  it('keeps Work\'s own channels in Work', () => {
    const out = channelsForHost([ch('general'), ch('auth-migration')], bindings, 'orgiq');
    expect(out.map((c) => c.slug)).toEqual(['auth-migration', 'general']);
  });

  it('a channel bound to both tenants stays', () => {
    const out = channelsForHost([ch('shared')], [{ tenant: 'orgiq', channel: 'social:ch:shared' }, { tenant: 'assessment', channel: 'social:ch:shared' }], 'assessment');
    expect(out.map((c) => c.slug)).toEqual(['shared']);
  });

  it('the Social tenant itself sees everything', () => {
    expect(channelsForHost([ch('auth-migration'), ch('general')], bindings, 'social').map((c) => c.slug)).toEqual(['auth-migration', 'general']);
  });
});
