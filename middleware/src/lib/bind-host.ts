// Which interface the HTTP server listens on.
//
// Under INSECURE_DEV_MODE the process hands out a permissive demo identity,
// signs with published dev keys and trusts seed policies — fine on a laptop,
// not on the café Wi-Fi. So a dev process binds loopback unless BIND_HOST
// says otherwise; a container that publishes the port sets BIND_HOST=0.0.0.0
// (docker-compose.yml does). Without the dev flag — production, the deployed
// task — nothing changes: 0.0.0.0, as the load balancer needs.

import { insecureDevMode } from './insecure-dev-mode.js';

//
// Under the dev flag a non-loopback BIND_HOST is refused unless
// INSECURE_DEV_MODE_ALLOW_NETWORK_BIND=true acknowledges it (the same second
// switch the realtime gateway asks for), and an acknowledged one is announced
// with a warning at start-up.

const ACK = 'INSECURE_DEV_MODE_ALLOW_NETWORK_BIND';

function isLoopback(host: string): boolean {
  const h = host.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '::1' || /^127(\.\d{1,3}){3}$/.test(h);
}

const warned = new Set<string>();
function warnOnce(line: string): void {
  if (warned.has(line)) return;
  warned.add(line);
  console.warn(line);
}

export function listenHost(env: NodeJS.ProcessEnv = process.env, warn: (line: string) => void = warnOnce): string {
  const explicit = (env['BIND_HOST'] ?? '').trim();
  const dev = insecureDevMode(env);
  if (!explicit) return dev ? '127.0.0.1' : '0.0.0.0';
  if (dev && !isLoopback(explicit)) {
    if ((env[ACK] ?? '').trim().toLowerCase() !== 'true') {
      throw new Error(`BIND_HOST=${explicit} would put a development-mode server on the network; set ${ACK}=true to acknowledge it, or unset BIND_HOST`);
    }
    warn(`[bind-host] WARNING: development mode is listening on ${explicit}, not loopback (${ACK}=true). The demo identity and dev keys are reachable from the network.`);
  }
  return explicit;
}
