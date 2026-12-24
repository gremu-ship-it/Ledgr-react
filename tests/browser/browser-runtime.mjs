/**
 * R09.4 — real-browser runtime bootstrap (zero simulation):
 * playwright-core drives a genuine Chromium binary (extracted from
 * @sparticuz/chromium, an npm-distributed real browser build). The sandbox
 * image lacks three system libraries (libnspr4/libnss3/libnssutil3); they
 * are taken verbatim from @sparticuz/chromium's own al2023 companion pack —
 * real NSPR/NSS builds, no stubs of any kind (a fake crypto/network layer
 * would invalidate every browser claim).
 */
import { chromium } from 'playwright-core';
import sparticuz from '@sparticuz/chromium';
import { brotliDecompressSync } from 'node:zlib';
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

/** Extract the al2023 shared-library pack and return its lib dir. */
export function extractAl2023Libs(targetParent = mkdtempSync(join(tmpdir(), 'r094-libs-'))) {
  const br = readFileSync(new URL('../../node_modules/@sparticuz/chromium/bin/al2023.tar.br', import.meta.url));
  const tar = join(targetParent, 'al2023.tar');
  writeFileSync(tar, brotliDecompressSync(br));
  const out = join(targetParent, 'al2023');
  mkdirSync(out, { recursive: true });
  execFileSync('tar', ['-xf', tar, '-C', out]);
  return join(out, 'lib');
}

let libsDir = null;

export async function browserLaunchOptions(extraArgs = []) {
  if (!libsDir) {
    libsDir = extractAl2023Libs();
    // Chromium inherits the launching process env (playwright child spawn).
    process.env.LD_LIBRARY_PATH = `${libsDir}${process.env.LD_LIBRARY_PATH ? ':' + process.env.LD_LIBRARY_PATH : ''}`;
  }
  const executablePath = await sparticuz.executablePath();
  return {
    executablePath,
    headless: true,
    args: [
      ...sparticuz.args.filter((a) => !a.startsWith('--single-process') && !a.startsWith('--no-zygote')),
      '--no-sandbox', '--disable-dev-shm-usage',
      ...extraArgs,
    ],
  };
}

/**
 * Fresh browser process. Every real browser requires the local-only proxy;
 * its TLS tunnel returns only to the in-process synthetic harness, while all
 * other HTTP and CONNECT destinations are refused. Service-worker requests
 * still traverse Chromium's real network stack; Playwright does not intercept
 * SW-originated fetches.
 */
const proxyArgs = (proxyUrl) => {
  // Every real Chromium process must be fenced by the harness's loopback-only
  // proxy. Without it, a browser-side regression could bypass the Node fetch
  // stub and reach a configured Supabase origin directly.
  if (!proxyUrl) throw new Error('R13 browser runtime requires a local-only proxy endpoint.');
  const endpoint = new URL(proxyUrl);
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1'
      || !endpoint.port || Number(endpoint.port) < 1 || Number(endpoint.port) > 65535
      || endpoint.pathname !== '/' || endpoint.search || endpoint.hash || /[?#]/.test(proxyUrl)
      || endpoint.username || endpoint.password) {
    throw new Error('R13 browser runtime rejected a non-loopback proxy endpoint.');
  }
  // The explicit proxy sends all non-loopback traffic to the local CONNECT
  // gate. Host resolver rules independently prevent direct external DNS; the
  // harness target is resolved only by the in-process proxy's allowlisted map.
  return [
    `--proxy-server=${endpoint.hostname}:${endpoint.port}`,
    '--proxy-bypass-list=127.0.0.1;localhost',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-sync',
    '--disable-quic',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--ignore-certificate-errors',
  ];
};

export async function launchBrowser({ proxyUrl = null } = {}) {
  const opts = await browserLaunchOptions(proxyArgs(proxyUrl));
  return chromium.launch(opts);
}

export async function launchPersistent(userDataDir, { proxyUrl = null } = {}) {
  const opts = await browserLaunchOptions(proxyArgs(proxyUrl));
  return chromium.launchPersistentContext(userDataDir, { ...opts, serviceWorkers: 'allow' });
}

export function chromiumVersionLabel(browser) {
  return `Chromium ${browser.version()} (headless real browser process; playwright-core driving @sparticuz/chromium)`;
}
