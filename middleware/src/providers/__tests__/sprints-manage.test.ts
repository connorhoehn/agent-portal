// Ledger W-4 (audit WP-7): editing, starting and completing a sprint
// (providers/sprints.ts updateSprint), in the mock store.

const actor = { id: 'p-004', name: 'Nora DaSilva' };

describe('managing a sprint in the mock', () => {
  beforeEach(() => {
    jest.resetModules();
    jest.doMock('../../config.js', () => ({ config: { region: 'us-east-1', mock: { aurora: true, agentcore: true } } }));
  });

  it('edits the name, goal and dates, refusing dates out of order', async () => {
    const { updateSprint, getSprint } = await import('../sprints.js');
    const r = await updateSprint('spr-obs-s3', { name: 'Sprint 11 — Span metrics', goal: 'RED dashboards.' }, actor);
    expect(r).toMatchObject({ ok: true });
    expect(await getSprint('spr-obs-s3')).toMatchObject({ name: 'Sprint 11 — Span metrics', goal: 'RED dashboards.' });
    const s = (await getSprint('spr-obs-s3'))!;
    expect(await updateSprint('spr-obs-s3', { endsOn: s.startsOn! }, actor)).toMatchObject({ ok: false, status: 400 });
    expect(await updateSprint('spr-ghost', { name: 'x' }, actor)).toMatchObject({ ok: false, status: 404 });
  });

  it('refuses starting a sprint while the initiative has another active one', async () => {
    const { updateSprint, createSprint } = await import('../sprints.js');
    const planned = await createSprint({ orgProjectId: 'p-observability', name: 'Sprint 12', startsOn: '2026-12-10', endsOn: '2026-12-24' });
    const r = await updateSprint(planned.id, { status: 'active' }, actor);
    expect(r).toMatchObject({ ok: false, status: 409, code: 'SPRINT_ALREADY_ACTIVE' });
    expect((r as { error: string }).error).toMatch(/already has an active sprint, "Sprint 11/);
  });

  it('completes a sprint, moving its unfinished items to the backlog, and records who', async () => {
    const { updateSprint, getSprint, createSprint } = await import('../sprints.js');
    const { searchWorkItems } = await import('../work-items.js');
    const open = (await searchWorkItems({ sprintId: 'spr-obs-s3', limit: 200 }))
      .filter((i) => i.status !== 'done' && i.status !== 'cancelled');
    expect(open.length).toBeGreaterThan(0);
    const r = await updateSprint('spr-obs-s3', { status: 'done' }, actor);
    expect(r).toMatchObject({ ok: true, movedToBacklog: open.length });
    expect((await getSprint('spr-obs-s3'))!.status).toBe('done');
    const left = (await searchWorkItems({ sprintId: 'spr-obs-s3', limit: 200 }))
      .filter((i) => i.status !== 'done' && i.status !== 'cancelled');
    expect(left).toHaveLength(0);
    const { getProject } = await import('../projects.js');
    const h = (await getProject('p-observability'))!.history[0]!;
    expect(h).toMatchObject({ kind: 'sprint_completed', byName: 'Nora DaSilva' });
    expect(h.detail).toMatch(/moved to the backlog/);
    // Now another can start, and that is recorded too.
    const next = await createSprint({ orgProjectId: 'p-observability', name: 'Sprint 12', startsOn: '2026-12-10', endsOn: '2026-12-24' });
    expect(await updateSprint(next.id, { status: 'active' }, actor)).toMatchObject({ ok: true });
    expect((await getProject('p-observability'))!.history[0]!.kind).toBe('sprint_started');
    // A completed sprint does not complete again.
    expect(await updateSprint('spr-obs-s3', { status: 'done' }, actor)).toMatchObject({ ok: false, status: 409 });
  });
});
