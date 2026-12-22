/**
 * R09.4 — real-browser runtime bootstrap (zero simulation).
 *
 * macOS: use a native Chrome executable.
 * Linux: use the real Chromium build from @sparticuz/chromium and its
 * accompanying AL2023 shared libraries.
 */

import { chromium } from 'playwright-core';
import sparticuz from '@sparticuz/chromium';

import { brotliDecompressSync } from 'node:zlib';
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  mkdtempSync,
  existsSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const MAC_CHROME_PATH =
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

let libsDir = null;
let selectedBrowser = null;

/** Extract the al2023 shared-library pack and return its lib dir. */
export function extractAl2023Libs(
  targetParent = mkdtempSync(join(tmpdir(), 'r094-libs-')),
) {
  const br = readFileSync(
    new URL('../../node_modules/@sparticuz/chromium/bin/al2023.tar.br', import.meta.url),
  );
  const tar = join(targetParent, 'al2023.tar');
  writeFileSync(tar, brotliDecompressSync(br));

  const out = join(targetParent, 'al2023');
  mkdirSync(out, { recursive: true });
  execFileSync('tar', ['-xf', tar, '-C', out]);

  return join(out, 'lib');
}

export async function browserLaunchOptions(extraArgs = []) {
  if (process.platform === 'darwin') {
    const executablePath =
      process.env.LEDGR_CHROME_EXECUTABLE_PATH || MAC_CHROME_PATH;

    if (!existsSync(executablePath)) {
      throw new Error(
        `Native macOS Chrome was not found at "${executablePath}". ` +
        'Install Google Chrome or set LEDGR_CHROME_EXECUTABLE_PATH.',
      );
    }

    selectedBrowser = 'Google Chrome (native macOS)';

    return {
      executablePath,
      headless: true,
      args: [...extraArgs],
    };
  }

  if (process.platform === 'linux') {
    if (!libsDir) {
      libsDir = extractAl2023Libs();

      process.env.LD_LIBRARY_PATH =
        `${libsDir}${process.env.LD_LIBRARY_PATH ? ':' + process.env.LD_LIBRARY_PATH : ''}`;
    }

    const executablePath = await sparticuz.executablePath();
    selectedBrowser = '@sparticuz/chromium (Linux)';

    return {
      executablePath,
      headless: true,
      args: [
        ...sparticuz.args.filter(
          (arg) =>
            !arg.startsWith('--single-process') &&
            !arg.startsWith('--no-zygote'),
        ),
        '--no-sandbox',
        '--disable-dev-shm-usage',
        ...extraArgs,
      ],
    };
  }

  throw new Error(
    `Unsupported browser test platform: ${process.platform}/${process.arch}`,
  );
}

/**
 * Fresh browser process. extraArgs carries the R09.4 proxy/certificate flags.
 */
const proxyArgs = (pacUrl) => {
  if (!pacUrl) return [];

  const { hostname, port } = new URL(pacUrl);

  return [
    `--proxy-server=${hostname}:${port}`,
    '--proxy-bypass-list=127.0.0.1;localhost',
    '--ignore-certificate-errors',
  ];
};

export async function launchBrowser({ pacUrl = null } = {}) {
  const opts = await browserLaunchOptions(proxyArgs(pacUrl));
  return chromium.launch(opts);
}

export async function launchPersistent(userDataDir, { pacUrl = null } = {}) {
  const opts = await browserLaunchOptions(proxyArgs(pacUrl));

  return chromium.launchPersistentContext(userDataDir, {
    ...opts,
    serviceWorkers: 'allow',
  });
}

export function chromiumVersionLabel(browser) {
  const runtime = selectedBrowser || 'real browser process';
  return `${browser.version()} (${runtime}; playwright-core)`;
}
