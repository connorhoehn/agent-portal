// Ledger CO-2: send one record action into the existing route, in process, as
// the person who clicked Apply.
//
// The sub-request inherits everything from the person's own request (their
// session, headers, tenant) and only changes the method, the path and the
// body, so the route's gate (requireAction), its scope checks and its
// validation run exactly as they do for a click in the page. Nothing here
// decides who may act.
//
// `changedThroughAgent()` is true while such a sub-request runs, so a record
// whose history names its actor (decisions, the initiative) can say the change
// came through the agent.

import { AsyncLocalStorage } from 'node:async_hooks';
import type { Request, RequestHandler } from 'express';
import type { RouteCall } from './registry.js';

const via = new AsyncLocalStorage<'agent'>();
export const changedThroughAgent = (): boolean => via.getStore() === 'agent';
/** The actor's name as a record's history writes it: "Vera Green (through the agent)" inside an applied action. */
export const actorNameVia = (name: string): string => (changedThroughAgent() ? `${name} (through the agent)` : name);

async function routerFor(name: RouteCall['router']): Promise<RequestHandler> {
  if (name === 'work-items') return (await import('../../routes/work-items.js')).workItemsRouter as unknown as RequestHandler;
  if (name === 'decisions') return (await import('../../routes/decisions.js')).decisionsRouter as unknown as RequestHandler;
  if (name === 'access') return (await import('../../routes/access.js')).accessRouter as unknown as RequestHandler;
  if (name === 'sprints') return (await import('../../routes/sprints.js')).sprintsRouter as unknown as RequestHandler;
  return (await import('../../routes/projects.js')).projectsRouter as unknown as RequestHandler;
}

export interface Dispatched { status: number; body: unknown }

export async function dispatchAs(req: Request, call: RouteCall): Promise<Dispatched> {
  return dispatchInto(req, await routerFor(call.router), call);
}

/** Send one request into any router, in process, as the person (W-7: the Agent library's actions). */
export function dispatchInto(req: Request, router: RequestHandler, call: Pick<RouteCall, 'method' | 'path' | 'body'>): Promise<Dispatched> {
  return new Promise<Dispatched>((resolve) => {
    let status = 200;
    let done = false;
    const finish = (d: Dispatched) => { if (!done) { done = true; resolve(d); } };
    const sub = Object.create(req) as Request;
    Object.assign(sub, { method: call.method, url: call.path, originalUrl: call.path, baseUrl: '', body: call.body, params: {} });
    const res = {
      statusCode: 200, headersSent: false, locals: {},
      status(n: number) { status = n; this.statusCode = n; return this; },
      json(b: unknown) { finish({ status, body: b }); return this; },
      send(b: unknown) { finish({ status, body: b }); return this; },
      sendStatus(n: number) { finish({ status: n, body: null }); return this; },
      end() { finish({ status, body: null }); return this; },
      set() { return this; }, setHeader() { return this; }, header() { return this; }, append() { return this; },
      getHeader() { return undefined; }, on() { return this; }, once() { return this; },
    };
    via.run('agent', () => {
      router(sub, res as never, (err?: unknown) => {
        if (!err) { finish({ status: 404, body: { error: 'no route for this action' } }); return; }
        const e = err as { status?: unknown; message?: unknown };
        const code = typeof e.status === 'number' ? e.status : 500;
        finish({ status: code, body: { error: code >= 500 ? 'the change failed on the server' : String(e.message ?? 'refused') } });
      });
    });
  });
}
