// The Communication plane embedded in a tenant (AT-7; audit SW-26, AS-11): its channel list is that tenant's.
// A channel bound to a context in another tenant (a Work initiative's #auth-migration) is that tenant's
// discussion, so it is left out; channels bound to the host tenant's own contexts come first, then the
// unbound Social commons. The Social tenant itself (routes/social.ts) lists everything, unfiltered.

export interface ChannelBinding { tenant: string; channel: string }

export function channelsForHost<T extends { channel: string }>(channels: readonly T[], bindings: readonly ChannelBinding[], host: string): T[] {
  if (host === 'social') return [...channels];
  const tenantsOf = new Map<string, Set<string>>();
  for (const b of bindings) {
    const set = tenantsOf.get(b.channel) ?? new Set<string>();
    set.add(b.tenant);
    tenantsOf.set(b.channel, set);
  }
  const own: T[] = [];
  const commons: T[] = [];
  for (const c of channels) {
    const bound = tenantsOf.get(c.channel);
    if (!bound) commons.push(c);
    else if (bound.has(host)) own.push(c);
  }
  return [...own, ...commons];
}
