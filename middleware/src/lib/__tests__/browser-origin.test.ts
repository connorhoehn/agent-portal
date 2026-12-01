jest.mock('../../config.js', () => ({ config: { cognito: { portalOrigin: 'https://portal.example.com' } } }));

import express from 'express';
import request from '../../test-support/http.js';
import { browserOrigin, devHostGuard } from '../browser-origin.js';

const priorEnv = process.env['NODE_ENV'];
const priorOrigins = process.env['CORS_ALLOWED_ORIGINS'];
beforeEach(() => { process.env['NODE_ENV'] = 'production'; delete process.env['CORS_ALLOWED_ORIGINS']; });
afterEach(() => {
  if (priorEnv === undefined) delete process.env['NODE_ENV']; else process.env['NODE_ENV'] = priorEnv;
  if (priorOrigins === undefined) delete process.env['CORS_ALLOWED_ORIGINS']; else process.env['CORS_ALLOWED_ORIGINS'] = priorOrigins;
});

function app() {
  const app = express();
  app.use(browserOrigin);
  app.post('/', (_req, res) => res.json({ reached: true }));
  return app;
}

it.each(['https://evil.example.com', 'null', 'https://portal.example.com.evil.test', 'http://localhost:5183'])('blocks untrusted production origin %s before the handler', async origin => {
  const res = await request(app()).post('/').set('Origin', origin);
  expect(res.status).toBe(403);
  expect(res.body.reached).toBeUndefined();
  expect(res.headers['access-control-allow-origin']).toBeUndefined();
});

it('allows the configured portal with credentialed CORS', async () => {
  const res = await request(app()).post('/').set('Origin', 'https://portal.example.com');
  expect(res.status).toBe(200);
  expect(res.headers['access-control-allow-origin']).toBe('https://portal.example.com');
  expect(res.headers['access-control-allow-credentials']).toBe('true');
});

it('allows non-browser service clients that send no Origin', async () => {
  expect((await request(app()).post('/')).status).toBe(200);
});

it('refuses a foreign Origin even when the Host header names the same site', async () => {
  for (const env of ['production', 'development']) {
    process.env['NODE_ENV'] = env;
    const res = await request(app()).post('/').set('Host', 'rebind.example:4308').set('Origin', 'http://rebind.example:4308');
    expect(res.status).toBe(403);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  }
});

it('allows the server\'s own public origin when it is configured', async () => {
  const prior = process.env['PUBLIC_BASE_URL'];
  process.env['PUBLIC_BASE_URL'] = 'https://api.example.com';
  try {
    expect((await request(app()).post('/').set('Host', 'api.example.com').set('Origin', 'https://api.example.com')).status).toBe(200);
  } finally {
    if (prior === undefined) delete process.env['PUBLIC_BASE_URL']; else process.env['PUBLIC_BASE_URL'] = prior;
  }
});

it('allows an explicitly configured additional frontend', async () => {
  process.env['CORS_ALLOWED_ORIGINS'] = 'https://alternate.example.com';
  expect((await request(app()).post('/').set('Origin', 'https://alternate.example.com')).status).toBe(200);
});

it('handles preflight for the configured frontend', async () => {
  const res = await request(app()).options('/').set('Origin', 'https://portal.example.com')
    .set('Access-Control-Request-Method', 'POST');
  expect(res.status).toBe(204);
  expect(res.headers['access-control-allow-origin']).toBe('https://portal.example.com');
});

it('allows loopback development ports but still rejects arbitrary websites', async () => {
  process.env['NODE_ENV'] = 'development';
  expect((await request(app()).post('/').set('Origin', 'http://localhost:5183')).status).toBe(200);
  expect((await request(app()).post('/').set('Origin', 'https://evil.example.com')).status).toBe(403);
});

describe('behind CloudFront → ALB (TRUST_PROXY_HOPS=2)', () => {
  // The portal and the API share the CloudFront origin; the Origin is judged
  // against the configured public origin, whatever Host or scheme the ALB reports.
  const priorHops = process.env['TRUST_PROXY_HOPS'];
  const priorBase = process.env['PUBLIC_BASE_URL'];
  afterEach(() => {
    if (priorHops === undefined) delete process.env['TRUST_PROXY_HOPS']; else process.env['TRUST_PROXY_HOPS'] = priorHops;
    if (priorBase === undefined) delete process.env['PUBLIC_BASE_URL']; else process.env['PUBLIC_BASE_URL'] = priorBase;
  });
  function cfApp() {
    const a = express();
    a.set('trust proxy', 2);
    a.use(browserOrigin);
    a.post('/', (_req, res) => res.json({ reached: true }));
    return a;
  }

  it('accepts the https:// CloudFront page when it is the configured public origin', async () => {
    process.env['TRUST_PROXY_HOPS'] = '2';
    process.env['PUBLIC_BASE_URL'] = 'https://d111.cloudfront.net';
    const res = await request(cfApp()).post('/').set('Host', 'd111.cloudfront.net')
      .set('X-Forwarded-Proto', 'http').set('CloudFront-Forwarded-Proto', 'https')
      .set('Origin', 'https://d111.cloudfront.net');
    expect(res.status).toBe(200);
  });

  it('refuses the page when no public origin is configured, whatever the Host says', async () => {
    process.env['TRUST_PROXY_HOPS'] = '2';
    delete process.env['PUBLIC_BASE_URL'];
    const res = await request(cfApp()).post('/').set('Host', 'd111.cloudfront.net')
      .set('CloudFront-Forwarded-Proto', 'https').set('Origin', 'https://d111.cloudfront.net');
    expect(res.status).toBe(403);
  });

  it('still refuses another site sent through the same distribution', async () => {
    process.env['TRUST_PROXY_HOPS'] = '2';
    process.env['PUBLIC_BASE_URL'] = 'https://d111.cloudfront.net';
    const res = await request(cfApp()).post('/').set('Host', 'd111.cloudfront.net')
      .set('CloudFront-Forwarded-Proto', 'https').set('Origin', 'https://evil.example.com');
    expect(res.status).toBe(403);
  });
});

describe('devHostGuard: a development server answers only to its own names', () => {
  const priorFlag = process.env['INSECURE_DEV_MODE'];
  const priorHosts = process.env['DEV_ALLOWED_HOSTS'];
  const priorBase = process.env['PUBLIC_BASE_URL'];
  beforeEach(() => { process.env['NODE_ENV'] = 'development'; process.env['INSECURE_DEV_MODE'] = 'true'; delete process.env['DEV_ALLOWED_HOSTS']; delete process.env['PUBLIC_BASE_URL']; });
  afterEach(() => {
    for (const [k, v] of [['INSECURE_DEV_MODE', priorFlag], ['DEV_ALLOWED_HOSTS', priorHosts], ['PUBLIC_BASE_URL', priorBase]] as const) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });
  function guarded() {
    const a = express();
    a.use(devHostGuard);
    a.use(browserOrigin);
    a.get('/', (_req, res) => res.json({ reached: true }));
    a.post('/', (_req, res) => res.json({ reached: true }));
    return a;
  }

  it.each(['localhost:4404', 'localhost', '127.0.0.1:3001', '[::1]:3001', 'LOCALHOST:5', 'host.docker.internal:3001'])('answers under %s', async host => {
    expect((await request(guarded()).get('/').set('Host', host)).body.reached).toBe(true);
  });

  it.each(['rebind.example:4308', 'rebind.example', 'localhost.rebind.example', '127.0.0.1.nip.io', 'evil@localhost', 'localhost/x', ''])('refuses Host %p before any route, with or without an Origin', async host => {
    const plain = await request(guarded()).get('/').set('Host', host);
    expect(plain.status).toBe(421);
    expect(plain.body.reached).toBeUndefined();
    const write = await request(guarded()).post('/').set('Host', host).set('Origin', `http://${host}`);
    expect(write.status).toBe(421);
    expect(write.headers['set-cookie']).toBeUndefined();
    expect(write.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('answers under the PUBLIC_BASE_URL host and names listed in DEV_ALLOWED_HOSTS', async () => {
    process.env['PUBLIC_BASE_URL'] = 'https://dev.example.com';
    process.env['DEV_ALLOWED_HOSTS'] = 'middleware, other-box';
    for (const host of ['dev.example.com', 'middleware:3001', 'other-box']) {
      expect((await request(guarded()).get('/').set('Host', host)).status).toBe(200);
    }
  });

  it('does nothing outside development mode', async () => {
    process.env['NODE_ENV'] = 'production';
    expect((await request(guarded()).get('/').set('Host', 'api.example.com')).status).toBe(200);
  });
});
