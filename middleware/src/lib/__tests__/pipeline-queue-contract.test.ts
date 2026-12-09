// The pipeline queues' transport contract (ledger P-22). The same suite runs
// against both transports `lib/pipeline-queue-transport.ts` can pick:
//
//   * memory — lib/memory-queue.ts, the in-process queue under MOCK_QUEUE or
//     with no MESSAGE_QUEUE_URL;
//   * http   — message-queue's HttpMessageQueue, the deployed transport (the
//     document workspace's queue service), here pointed at a fake remote: a
//     fetch that serves message-queue's REST routes, checks X-Service-Auth with
//     service-runtime's verifyServiceRequest like the real service, and keeps
//     its messages in a memory queue of its own.
//
// What the pipelines rely on — dedup, FIFO per group, visibility redelivery
// with a rising receive count, stale receipts refused, redrive to the
// dead-letter queue, lease extension, backlog inspection, unknown queues
// refused — must hold the same on both, or the durable profile behaves
// differently from the laptop the pipelines were built on.

import { SERVICE_AUTH_HEADER, verifyServiceRequest } from '@connorhoehn/service-runtime';
import { HttpMessageQueue, MessageQueueError, type MessageQueue } from '../mq-client.js';
import { MemoryMessageQueue, type MemoryQueueRow } from '../memory-queue.js';

type Clock = { now: () => number; advance: (ms: number) => void };

function clock(): Clock {
  let now = Date.parse('2026-12-08T12:00:00.000Z');
  return { now: () => now, advance: (ms) => { now += ms; } };
}

function memoryTransport(c: Clock): MessageQueue {
  const rows: MemoryQueueRow[] = [];
  return new MemoryMessageQueue({ rows: () => rows, now: c.now });
}

const SECRET = 'contract-test-secret-of-at-least-32-bytes';
const SERVICE = 'orgiq-middleware';
const ARN_PREFIX = 'arn:message-queue:queue:';

/** A fake of the deployed message-queue service: its REST routes over a memory store. */
function fakeRemote(c: Clock) {
  const store = memoryTransport(c);
  const unauthorized: string[] = [];
  const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
  const impl = (async (url: string, init: { method: string; headers: HeadersInit; body?: string }) => {
    const { pathname } = new URL(url);
    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const body = init.body ?? '';
    const header = headers[SERVICE_AUTH_HEADER.toLowerCase()];
    const auth = header
      ? verifyServiceRequest(header, { method: init.method, target: pathname, body }, { secret: SECRET, allowedServices: [SERVICE], audience: 'message-queue' })
      : { ok: false };
    if (!auth.ok) {
      unauthorized.push(`${init.method} ${pathname}`);
      return json(401, { error_code: 'Unauthorized' });
    }
    const payload = body ? JSON.parse(body) as Record<string, unknown> : {};
    const m = /^\/api\/v1\/queues\/([^/]+)(?:\/(attributes|messages)(?:\/(.+))?)?$/.exec(pathname);
    if (!m) return json(404, { error_code: 'NotFound' });
    const queue = decodeURIComponent(m[1]!);
    const [, , part, rest] = m;
    try {
      if (!part && init.method === 'PUT') {
        const cfg = payload.configuration as Record<string, unknown>;
        const redrive = cfg.redrive_policy as { dead_letter_target_arn: string; max_receive_count: number } | undefined;
        await store.ensureQueue({
          name: queue, fifo: cfg.fifo_queue === true, visibilityTimeoutSeconds: Number(cfg.visibility_timeout_seconds),
          ...(redrive ? { redrive: { deadLetterQueue: redrive.dead_letter_target_arn.slice(ARN_PREFIX.length), maxReceiveCount: redrive.max_receive_count } } : {}),
        });
        return json(200, { status: 'created' });
      }
      if (part === 'attributes' && init.method === 'GET') {
        const snap = await store.inspect!(queue);
        if (!snap) return json(404, { error_code: 'QueueDoesNotExist' });
        return json(200, { attributes: {
          ApproximateNumberOfMessages: String(snap.ready), ApproximateNumberOfMessagesNotVisible: String(snap.inFlight),
          ApproximateNumberOfMessagesDelayed: String(snap.delayed), VisibilityTimeout: String(snap.visibilityTimeoutSeconds),
          FifoQueue: String(snap.fifo),
        } });
      }
      if (part === 'messages' && !rest && init.method === 'POST') {
        const sent = await store.send(queue, String(payload.message_body), {
          ...(typeof payload.message_group_id === 'string' && { groupId: payload.message_group_id }),
          ...(typeof payload.message_deduplication_id === 'string' && { deduplicationId: payload.message_deduplication_id }),
          ...(typeof payload.delay_seconds === 'number' && { delaySeconds: payload.delay_seconds }),
        });
        return json(201, sent);
      }
      if (part === 'messages' && rest === 'receive' && init.method === 'POST') {
        const messages = await store.receive(queue, {
          max: Number(payload.max_number_of_messages ?? 1),
          ...(typeof payload.visibility_timeout === 'number' && { visibilityTimeoutSeconds: payload.visibility_timeout }),
        });
        return json(200, { messages });
      }
      if (part === 'messages' && rest && init.method === 'DELETE') {
        const success = await store.ack(queue, decodeURIComponent(rest));
        return success ? json(200, { success }) : json(400, { error_code: 'InvalidReceiptHandle' });
      }
      if (part === 'messages' && rest && init.method === 'PATCH') {
        const result = await store.extend(queue, decodeURIComponent(rest), Number(payload.visibility_timeout));
        return result.success ? json(200, result) : json(400, { error_code: 'InvalidReceiptHandle' });
      }
      return json(405, { error_code: 'MethodNotAllowed' });
    } catch (err) {
      if (err instanceof MessageQueueError) {
        return json(err.status === 409 ? 409 : err.status || 400, err.status === 409 ? { status: 'conflict' } : { error_code: err.code });
      }
      throw err;
    }
  }) as unknown as typeof fetch;
  return { impl, unauthorized };
}

function httpTransport(c: Clock): MessageQueue {
  const { impl } = fakeRemote(c);
  return new HttpMessageQueue({ baseUrl: 'http://mq.workspace.internal:3000', serviceId: SERVICE, secret: SECRET, fetchImpl: impl });
}

const transports: Array<[string, (c: Clock) => MessageQueue]> = [
  ['in-process memory queue', memoryTransport],
  ['message-queue over HTTP (fake remote)', httpTransport],
];

describe.each(transports)('pipeline queue contract: %s', (_name, make) => {
  async function harness(maxReceiveCount = 2) {
    const c = clock();
    const q = make(c);
    await q.ensureQueue({ name: 'work-dlq', fifo: true, visibilityTimeoutSeconds: 30 });
    await q.ensureQueue({ name: 'work', fifo: true, visibilityTimeoutSeconds: 30, redrive: { deadLetterQueue: 'work-dlq', maxReceiveCount } });
    return { q, c };
  }

  it('ensures idempotently and refuses a conflicting definition', async () => {
    const { q } = await harness();
    await expect(q.ensureQueue({ name: 'work-dlq', fifo: true, visibilityTimeoutSeconds: 30 })).resolves.toBeUndefined();
    await expect(q.ensureQueue({ name: 'work-dlq', fifo: true, visibilityTimeoutSeconds: 90 }))
      .rejects.toMatchObject({ status: 409, code: 'ConfigurationConflict' });
  });

  it('deduplicates a resend with the same deduplication id', async () => {
    const { q } = await harness();
    const a = await q.send('work', '{"job_id":"j1"}', { groupId: 'g', deduplicationId: 'j1' });
    const b = await q.send('work', '{"job_id":"j1"}', { groupId: 'g', deduplicationId: 'j1' });
    expect(b.message_id).toBe(a.message_id);
    expect((await q.receive('work', { max: 10 })).map((m) => m.body)).toEqual(['{"job_id":"j1"}']);
  });

  it('delivers one message per FIFO group at a time, in send order', async () => {
    const { q } = await harness();
    await q.send('work', 'g1-first', { groupId: 'g1', deduplicationId: '1' });
    await q.send('work', 'g1-second', { groupId: 'g1', deduplicationId: '2' });
    await q.send('work', 'g2-first', { groupId: 'g2', deduplicationId: '3' });
    const first = await q.receive('work', { max: 10 });
    expect(first.map((m) => m.body)).toEqual(['g1-first', 'g2-first']);
    expect(await q.receive('work', { max: 10 })).toEqual([]);
    expect(await q.ack('work', first[0]!.receipt_handle)).toBe(true);
    expect((await q.receive('work', { max: 10 })).map((m) => m.body)).toEqual(['g1-second']);
  });

  it('redelivers an unacked message after its visibility timeout and refuses the stale receipt', async () => {
    const { q, c } = await harness(5);
    await q.send('work', 'job', { groupId: 'g', deduplicationId: 'a' });
    const [first] = await q.receive('work');
    expect(first!.approximate_receive_count).toBe(1);
    c.advance(31_000);
    const [again] = await q.receive('work');
    expect(again!.message_id).toBe(first!.message_id);
    expect(again!.approximate_receive_count).toBe(2);
    expect(await q.ack('work', first!.receipt_handle)).toBe(false);
    expect(await q.ack('work', again!.receipt_handle)).toBe(true);
  });

  it('extends a live lease and moves a message to the dead-letter queue past max receives', async () => {
    const { q, c } = await harness(2);
    await q.send('work', 'poison', { groupId: 'g', deduplicationId: 'p' });
    const [lease] = await q.receive('work');
    const extended = await q.extend('work', lease!.receipt_handle, 120);
    expect(extended.success).toBe(true);
    c.advance(60_000);
    expect(await q.receive('work')).toEqual([]); // still leased after the original 30s
    c.advance(61_000);
    expect(await q.receive('work')).toHaveLength(1);
    c.advance(31_000);
    expect(await q.receive('work')).toEqual([]);
    expect((await q.receive('work-dlq')).map((m) => m.body)).toEqual(['poison']);
  });

  it('inspects backlog without receiving, and reports an unknown queue as absent', async () => {
    const { q } = await harness();
    await q.send('work', 'a', { groupId: 'g1', deduplicationId: 'a' });
    await q.send('work', 'b', { groupId: 'g2', deduplicationId: 'b' });
    await q.receive('work');
    const snap = await q.inspect!('work');
    expect(snap).toMatchObject({ ready: 1, inFlight: 1, visibilityTimeoutSeconds: 30, fifo: true });
    expect(await q.inspect!('never-made')).toBeNull();
  });

  it('refuses a send to a queue nobody ensured', async () => {
    const { q } = await harness();
    await expect(q.send('never-made', 'x', { groupId: 'g', deduplicationId: 'x' })).rejects.toMatchObject({ code: 'QueueDoesNotExist' });
  });
});

it('the fake remote refuses an unsigned caller, so the HTTP leg really is signed', async () => {
  const c = clock();
  const { impl, unauthorized } = fakeRemote(c);
  const unsigned = new HttpMessageQueue({ baseUrl: 'http://mq.workspace.internal:3000', serviceId: SERVICE, fetchImpl: impl });
  await expect(unsigned.ensureQueue({ name: 'work', fifo: true, visibilityTimeoutSeconds: 30 })).rejects.toMatchObject({ status: 401 });
  expect(unauthorized).toEqual(['PUT /api/v1/queues/work']);
});
