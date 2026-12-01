import cors from 'cors';
import type { RequestHandler } from 'express';
import { config } from '../config.js';
import { insecureDevMode } from './insecure-dev-mode.js';

function originOf(value: string): string | null {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password ? url.origin : null;
  } catch { return null; }
}

function configuredOrigins(): string[] {
  return [
    config.cognito.portalOrigin,
    process.env['PUBLIC_BASE_URL'] ?? '',
    ...(process.env['CORS_ALLOWED_ORIGINS'] ?? '').split(','),
  ].map(value => originOf(value.trim())).filter((v): v is string => Boolean(v));
}

const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

/** The allowlist decision on its own, so a realtime upgrade — which never
 *  passes through Express — applies exactly the rule the HTTP side does.
 *
 *  An Origin is allowed only when it is one of the configured public origins
 *  (PORTAL_ORIGIN, PUBLIC_BASE_URL, CORS_ALLOWED_ORIGINS), or a loopback origin
 *  under INSECURE_DEV_MODE (the Vite portal). It is never compared with the
 *  request's own Host header: the Host is chosen by whoever sent the request,
 *  so it cannot vouch for the Origin. */
export function isAllowedBrowserOrigin(origin: string): boolean {
  const parsed = originOf(origin);
  if (parsed === null || parsed !== origin) return false;
  if (configuredOrigins().includes(parsed)) return true;
  return insecureDevMode() && LOOPBACK_HOSTS.includes(new URL(parsed).hostname);
}

/** Host names a development-mode server answers to: loopback, the Docker
 *  host alias (containers calling the server on this machine), the
 *  configured public base URL, and any names in DEV_ALLOWED_HOSTS
 *  (comma-separated host names, for example a Compose service name). */
export function devAllowedHosts(env: NodeJS.ProcessEnv = process.env): string[] {
  const hostOf = (value: string): string | null => {
    try { return value ? new URL(value).hostname.toLowerCase() : null; } catch { return null; }
  };
  return [
    ...LOOPBACK_HOSTS,
    'host.docker.internal',
    hostOf((env['PUBLIC_BASE_URL'] ?? '').trim()),
    ...(env['DEV_ALLOWED_HOSTS'] ?? '').split(',').map(v => v.trim().toLowerCase()),
  ].filter((v): v is string => Boolean(v));
}

/** The host name of a Host header value (`name`, `name:port`, `[v6]:port`);
 *  null for anything else (user info, a path, an empty value). */
function hostnameOf(host: string): string | null {
  const m = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::\d{1,5})?$/i.exec(host.trim());
  return m ? m[1]!.toLowerCase() : null;
}

/** Under INSECURE_DEV_MODE, refuse a request whose Host is not a name this
 *  server answers to, before any other check. A development server holds the
 *  demo identity and sign-in by user id, so it must only answer under its own
 *  names. Outside development mode this is a no-op: the deployed server sits
 *  behind the load balancer, which routes by its own host names. */
export const devHostGuard: RequestHandler = (req, res, next) => {
  if (!insecureDevMode()) { next(); return; }
  const name = hostnameOf(req.get('host') ?? '');
  if (name !== null && devAllowedHosts().includes(name)) { next(); return; }
  res.status(421).type('text/plain').send(
    'This development server answers only to localhost, 127.0.0.1, [::1], host.docker.internal, '
    + 'the PUBLIC_BASE_URL host, or a name listed in DEV_ALLOWED_HOSTS.');
};

/** Reject untrusted browser origins before they can read or mutate a session.
 *  Non-browser clients without Origin still use the route's normal auth gates. */
export const browserOrigin: RequestHandler = (req, res, next) => {
  const origin = req.get('origin');
  if (!origin) { next(); return; }
  if (!isAllowedBrowserOrigin(origin)) {
    res.status(403).json({ error: 'Browser origin is not allowed' });
    return;
  }
  cors({ origin, credentials: true })(req, res, next);
};
