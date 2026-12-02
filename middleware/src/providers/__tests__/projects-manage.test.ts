// Ledger W-4 (audit WP-6): renaming, editing the summary, closing and reopening
// an initiative (providers/projects.ts), in the mock and as SQL.

const send = jest.fn();
jest.mock('@aws-sdk/client-rds-data', () => ({
  RDSDataClient: jest.fn().mockImplementation(() => ({ send })),
  ExecuteStatementCommand: jest.fn().mockImplementation((input) => ({ input })),
}));

const actor = { id: 'p-004', name: 'Nora DaSilva' };

describe('managing an initiative in the mock', () => {
  beforeEach(() => {
    jest.resetModules();
    jest.doMock('../../config.js', () => ({ config: { region: 'us-east-1', mock: { aurora: true } } }));
  });

  it('renames and edits the summary, refusing a name another initiative has', async () => {
    const { editInitiative, getProject } = await import('../projects.js');
    expect(await editInitiative('p-auth-migration', { name: 'Auth Cutover', summary: 'Move to the new pool.' }, actor)).toEqual({ ok: true });
    const p = await getProject('p-auth-migration');
    expect(p).toMatchObject({ name: 'Auth Cutover', summary: 'Move to the new pool.', closure: null });
    const other = (await import('../../mock/initiatives.js')).initiatives.rows().find((r) => r.id !== 'p-auth-migration')!;
    expect(await editInitiative('p-auth-migration', { name: other.name.toUpperCase() }, actor)).toMatchObject({ ok: false, status: 409 });
    expect(await editInitiative('p-nothing', { name: 'Z' }, actor)).toMatchObject({ ok: false, status: 404 });
  });

  it('closes with a reason and reopens to the status it had', async () => {
    const { closeInitiative, reopenInitiative, getProject, listProjects } = await import('../projects.js');
    const before = (await getProject('p-auth-migration'))!.status;
    expect(await closeInitiative('p-auth-migration', 'Folded into Platform', actor)).toEqual({ ok: true });
    const closed = await getProject('p-auth-migration');
    expect(closed!.status).toBe('closed');
    expect(closed!.closure).toMatchObject({ byName: 'Nora DaSilva', reason: 'Folded into Platform' });
    expect((await listProjects({})).find((p) => p.id === 'p-auth-migration')!.status).toBe('closed');
    expect(await closeInitiative('p-auth-migration', 'again', actor)).toMatchObject({ ok: false, status: 409 });
    expect(await reopenInitiative('p-auth-migration', null, actor)).toEqual({ ok: true });
    const reopened = await getProject('p-auth-migration');
    expect(reopened).toMatchObject({ status: before, closure: null });
    expect(reopened!.history.map((h) => h.kind)).toEqual(['reopened', 'closed']);
    expect(await reopenInitiative('p-auth-migration', null, actor)).toMatchObject({ ok: false, status: 409 });
  });

  it('initiativeClosed answers for the work routes', async () => {
    const { closeInitiative, initiativeClosed } = await import('../projects.js');
    expect(await initiativeClosed('p-auth-migration')).toBe(false);
    await closeInitiative('p-auth-migration', 'Done', actor);
    expect(await initiativeClosed('p-auth-migration')).toBe(true);
  });
});

describe('managing an initiative as SQL', () => {
  beforeEach(() => {
    jest.resetModules();
    jest.doMock('../../config.js', () => ({
      config: { region: 'us-east-1', mock: { aurora: false }, aurora: { clusterArn: 'arn:c', secretArn: 'arn:s', database: 'orgiq' } },
    }));
    send.mockReset();
  });
  const sqls = () => send.mock.calls.map((c) => String((c[0] as { input: { sql: string } }).input.sql).replace(/\s+/g, ' '));
  const rows = (names: string[], values: string[][]) => ({
    columnMetadata: names.map((name) => ({ name })),
    records: values.map((r) => r.map((v) => ({ stringValue: v }))),
  });

  it('close remembers the status it had and records an event; reopen restores it', async () => {
    const { closeInitiative, reopenInitiative } = await import('../projects.js');
    send.mockResolvedValueOnce(rows(['id'], [['p-x']])).mockResolvedValue(rows([], []));
    expect(await closeInitiative('p-x', 'Done', actor)).toEqual({ ok: true });
    expect(sqls()[0]).toMatch(/UPDATE projects SET closed_from_status = status, status = 'closed', closed_at = NOW\(\), closed_by = :by, closed_by_name = :byName, closed_reason = :reason WHERE id = :id AND status IS DISTINCT FROM 'closed' RETURNING id/);
    expect(sqls()[1]).toMatch(/INSERT INTO project_events \(project_id, kind, actor_id, actor_name, detail\)/);
    send.mockReset();
    send.mockResolvedValueOnce(rows(['id'], [['p-x']])).mockResolvedValue(rows([], []));
    expect(await reopenInitiative('p-x', null, actor)).toEqual({ ok: true });
    expect(sqls()[0]).toMatch(/SET status = COALESCE\(closed_from_status, 'in_progress'\), closed_from_status = NULL, closed_at = NULL/);
  });

  it('a close that matched nothing is a 404 for a missing row and a 409 for a closed one', async () => {
    const { closeInitiative } = await import('../projects.js');
    send.mockResolvedValueOnce(rows([], [])).mockResolvedValueOnce(rows(['id'], [['p-x']]));
    expect(await closeInitiative('p-x', 'Done', actor)).toMatchObject({ ok: false, status: 409 });
    send.mockResolvedValueOnce(rows([], [])).mockResolvedValueOnce(rows([], []));
    expect(await closeInitiative('p-y', 'Done', actor)).toMatchObject({ ok: false, status: 404 });
  });

  it('rename checks the name against the other initiatives', async () => {
    const { editInitiative } = await import('../projects.js');
    send.mockResolvedValueOnce(rows(['id'], [['p-other']]));
    expect(await editInitiative('p-x', { name: 'Taken' }, actor)).toMatchObject({ ok: false, status: 409 });
    expect(sqls()[0]).toMatch(/SELECT id FROM projects WHERE lower\(name\) = lower\(:n\) AND id <> :id/);
  });
});
