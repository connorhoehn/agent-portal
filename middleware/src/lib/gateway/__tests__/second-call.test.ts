// One call per conversation (ledger S-4, audit CM-50): an invite that would open a
// second call in a lobby whose call is running is refused, and the inviter is sent
// the running call so it can join that one.
jest.mock('../../../config.js', () => ({ config: { region: 'us-east-1', auth: { sessionSigningSecretArn: '' }, cognito: { portalOrigin: '' }, mock: { aurora: true, agentcore: true } } }));
import { secondCall } from '../calls.js';

const TEAM = 'assessment:team:TEAM-001';
describe('one call per conversation (the gateway\'s invite check)', () => {
  const running = async (lobby: string) => lobby === TEAM ? { callId: 'call-team', frame: { type: 'call', action: 'lobby-occupancy' } } : null;
  it('refuses an invite that would open a second call, and answers with the running one', async () => {
    const sent: unknown[] = [];
    const refused = await secondCall('client-1', { lobbyName: TEAM, callId: 'call-new' }, { runningCall: running, sendToClient: (_c, f) => sent.push(f) });
    expect(refused).toBe(true);
    expect(sent).toEqual([{ type: 'call', action: 'lobby-occupancy' }]);
  });
  it('lets an invite into the running call, and a first call, through', async () => {
    expect(await secondCall('client-1', { data: { lobbyName: TEAM, callId: 'call-team' } }, { runningCall: running })).toBe(false);
    expect(await secondCall('client-1', { lobbyName: 'assessment:team:TEAM-002', callId: 'call-new' }, { runningCall: running })).toBe(false);
  });
});
