// Ledger W-11, audit WB-48: Compare read "No radar data" for any selection because the mock's radar
// readers returned nothing. They now build the radar from the same cast as the leaderboard.
jest.mock('../../config.js', () => ({
  config: { region: 'us-east-1', aurora: { clusterArn: '', secretArn: '', database: 'orgiq' } },
}));

import { mockAurora } from '../aurora.js';

describe('mock radar', () => {
  it('answers for people taken from the top of the leaderboard', async () => {
    const top = (await mockAurora.getLeaderboard({ limit: 3 })).entries.map((e) => e.personId);
    const batch = await mockAurora.getRadarBatch(top);
    expect(batch.map((b) => b.personId)).toEqual(top);
    for (const b of batch) {
      expect(b.name).toBeTruthy();
      expect(b.person.influence).toBeGreaterThan(0);
      expect(b.person.collaborationBreadth).toBeGreaterThan(0);
      expect(b.peerMax.influence).toBeGreaterThanOrEqual(b.person.influence);
      expect(b.peerMax.collaborationBreadth).toBeGreaterThanOrEqual(b.person.collaborationBreadth);
    }
  });

  it('answers one person and nothing for an unknown id', async () => {
    const [first] = (await mockAurora.getLeaderboard({ limit: 1 })).entries;
    const one = await mockAurora.getPersonRadar(first!.personId);
    expect(one?.personId).toBe(first!.personId);
    expect(await mockAurora.getPersonRadar('nobody')).toBeNull();
    expect(await mockAurora.getRadarBatch(['nobody'])).toEqual([]);
  });
});
