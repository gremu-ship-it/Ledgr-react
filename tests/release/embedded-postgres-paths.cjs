'use strict';

const path = require('node:path');
const { createRequire } = require('node:module');

function packageName(platform, arch) {
  const supported = {
    darwin: ['arm64', 'x64'],
    linux: ['arm64', 'arm', 'ia32', 'ppc64', 'x64'],
    win32: ['x64'],
  };

  if (!supported[platform]?.includes(arch)) {
    throw new Error(
      `Unsupported Embedded PostgreSQL platform/architecture: ${platform}/${arch}`,
    );
  }

  const packagePlatform = platform === 'win32' ? 'windows' : platform;
  return `@embedded-postgres/${packagePlatform}-${arch}`;
}

function getEmbeddedPostgresPaths() {
  const projectRoot = process.env.LEDGR_REPO_ROOT || process.cwd();
  const requireFromProject = createRequire(path.join(projectRoot, 'package.json'));
  const packageNameForPlatform = packageName(process.platform, process.arch);
  const entry = requireFromProject.resolve(packageNameForPlatform);
  const packageRoot = path.resolve(path.dirname(entry), '..');
  const nativeDirectory = path.join(packageRoot, 'native');

  const paths = {
    packageName: packageNameForPlatform,
    packageRoot,
    nativeDirectory,
    extensionDirectory: path.join(
      nativeDirectory,
      'share',
      'postgresql',
      'extension',
    ),
    pgCtl: path.join(
      nativeDirectory,
      'bin',
      process.platform === 'win32' ? 'pg_ctl.exe' : 'pg_ctl',
    ),
  };

  for (const required of [
    path.join(nativeDirectory, 'bin', process.platform === 'win32' ? 'postgres.exe' : 'postgres'),
    paths.pgCtl,
    paths.extensionDirectory,
  ]) {
    const fs = require('node:fs');
    if (!fs.existsSync(required)) {
      throw new Error(`Embedded PostgreSQL package is incomplete: ${required}`);
    }
  }

  return paths;
}

module.exports = getEmbeddedPostgresPaths;
