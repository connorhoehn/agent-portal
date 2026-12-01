jest.mock('../../config.js', () => ({ config: { region: 'us-east-1', mock: { aurora: true, agentcore: true, guardrails: true, cloudwatch: true } } }));
import { selectMockResponse, questionOf } from '../responses.js';
import { scopeContextLine } from '../../lib/local-answers/scope.js';
import '../work-items.js';

// routes/agents.ts appends the composer's scope line to the person's question;
// the canned table must route on the question alone (audit AG-2, ledger CO-1).
const scoped = (question: string, id: string) =>
  `${question}\n\n${scopeContextLine({ kind: 'initiative', id }, 'advise')}`;

describe('dev:mock answers on a scoped initiative', () => {
  it('drops the scope line from the question', () => {
    expect(questionOf(scoped('What is the weather in Lisbon today?', 'p-auth-migration'))).toBe('What is the weather in Lisbon today?');
    expect(questionOf(`hi\n\n${scopeContextLine({ kind: 'initiatives' }, 'advise')}`)).toBe('hi');
    expect(questionOf(`hi\n\n${scopeContextLine({ kind: 'work', id: 'wi-1' }, null)}`)).toBe('hi');
  });

  it('does not answer every question on Auth Migration with the auth topic', () => {
    expect(selectMockResponse(scoped('What is the weather in Lisbon today?', 'p-auth-migration')).response).toMatch(/^I can't answer that here/);
    expect(selectMockResponse(scoped('Find authentication migration decisions', 'p-auth-migration')).response).toContain('Auth Middleware');
  });

  it('does not answer every question on Observability Platform with its work list', () => {
    expect(selectMockResponse(scoped('What is the weather in Lisbon today?', 'p-observability')).response).toMatch(/^I can't answer that here/);
    expect(selectMockResponse(scoped('Find the dependency issue in Observability Platform', 'p-observability')).response).toContain('**Observability Platform**');
  });

  it('gives instructions the honest fall-through, not a topic answer', () => {
    for (const ask of ['Mark ORG-AUTH-9 as done', 'Assign ORG-AUTH-8 to Nora DaSilva', 'Rename Auth Migration to Auth Cutover', 'Approve the runbook proposal for SSO login']) {
      expect(selectMockResponse(scoped(ask, 'p-auth-migration')).response).toMatch(/^I can't answer that here/);
    }
    expect(selectMockResponse('What is the status of ORG-AUTH-9?').response).toMatch(/^I can't answer that here/);
  });
});
