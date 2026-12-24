import { readFile, readlink, symlink } from 'node:fs/promises';
import { delimiter, dirname, join, relative, resolve, sep } from 'node:path';

const PACKAGE_RELATIVE_PATH = 'node_modules/@embedded-postgres/linux-x64';

/**
 * npm ci --ignore-scripts leaves the embedded Postgres package's declared
 * runtime symlinks unhydrated. Recreate only links from its checked-in package
 * manifest so the controlled local database harness works without postinstall.
 */
export async function prepareEmbeddedPostgresRuntime(repositoryRoot) {
  const packageRoot = resolve(repositoryRoot, PACKAGE_RELATIVE_PATH);
  const manifestPath = join(packageRoot, 'native', 'pg-symlinks.json');
  const entries = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (!Array.isArray(entries)) throw new Error('Embedded Postgres symlink manifest is invalid.');

  const insidePackage = (path) => path.startsWith(`${packageRoot}${sep}`);
  for (const entry of entries) {
    if (typeof entry?.source !== 'string' || typeof entry?.target !== 'string') {
      throw new Error('Embedded Postgres symlink entry is invalid.');
    }
    const sourcePath = resolve(packageRoot, entry.source);
    const targetPath = resolve(packageRoot, entry.target);
    if (!insidePackage(sourcePath) || !insidePackage(targetPath)) {
      throw new Error('Embedded Postgres symlink entry escapes its package directory.');
    }
    const linkTarget = relative(dirname(targetPath), sourcePath);
    try {
      await symlink(linkTarget, targetPath);
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      const existingTarget = await readlink(targetPath);
      if (existingTarget !== linkTarget) {
        throw new Error('Embedded Postgres runtime symlink conflicts with its package manifest.');
      }
    }
  }
}

export function embeddedPostgresLibraryPath(repositoryRoot, inherited = process.env.LD_LIBRARY_PATH) {
  const libraryDirectory = join(resolve(repositoryRoot, PACKAGE_RELATIVE_PATH), 'native', 'lib');
  return [libraryDirectory, inherited].filter(Boolean).join(delimiter);
}
