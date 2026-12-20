// Verifies the plugin version is identical across the manifest, package and health route.
// Read-only: prints a one-line summary on success and a per-file diagnostic on failure.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const packageRoot = join(repoRoot, 'minimax-plugin-marketplace');
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

async function readJson(relPath) {
  const text = await readFile(join(repoRoot, relPath), 'utf8');
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(relPath + ': invalid JSON (' + err.message + ')');
  }
}

async function main() {
  const problems = [];
  const manifest = await readJson('minimax-plugin-marketplace/.minimax-plugin/plugin.json');
  const version = manifest && typeof manifest.version === 'string' ? manifest.version.trim() : '';
  if (!version) problems.push('minimax-plugin-marketplace/.minimax-plugin/plugin.json: missing version');
  else if (!SEMVER.test(version)) problems.push('minimax-plugin-marketplace/.minimax-plugin/plugin.json: invalid semver "' + version + '"');

  const pkg = await readJson('minimax-plugin-marketplace/package.json');
  const pkgVersion = pkg && typeof pkg.version === 'string' ? pkg.version.trim() : '';
  if (!pkgVersion) problems.push('minimax-plugin-marketplace/package.json: missing version');
  else if (version && pkgVersion !== version) problems.push('minimax-plugin-marketplace/package.json: version "' + pkgVersion + '" != manifest "' + version + '"');

  const healthPath = 'minimax-plugin-marketplace/miniapp/node/lib/routes/health.mjs';
  const healthText = await readFile(join(repoRoot, healthPath), 'utf8');
  const match = /export\s+const\s+VERSION\s*=\s*(['"])([^'"]+)\1/.exec(healthText);
  const healthVersion = match ? match[2].trim() : '';
  if (!healthVersion) problems.push(healthPath + ': missing "export const VERSION = ..."');
  else if (version && healthVersion !== version) problems.push(healthPath + ': VERSION "' + healthVersion + '" != manifest "' + version + '"');

  if (problems.length) {
    for (const problem of problems) process.stderr.write(problem + '\n');
    process.exitCode = 1;
    return;
  }
  process.stdout.write('version ok: ' + version + '\n');
}

main().catch((err) => {
  process.stderr.write((err && err.message ? err.message : String(err)) + '\n');
  process.exitCode = 1;
});
