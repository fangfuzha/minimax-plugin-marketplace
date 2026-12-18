import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { stripBom } from './paths.mjs';

/**
 * Read and parse a JSON file. Returns null when the file is missing, unreadable or corrupt.
 */
export async function readJsonFile(filePath) {
  let text;
  try {
    text = await readFile(filePath, 'utf8');
  } catch {
    return null;
  }
  try {
    return JSON.parse(stripBom(text));
  } catch {
    return null;
  }
}

/**
 * Atomically write JSON (temp file in the same directory + rename). Returns the written value.
 */
export async function writeJsonAtomic(filePath, value) {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = join(dirname(filePath), '.' + randomUUID() + '.tmp');
  try {
    await writeFile(tmpPath, JSON.stringify(value, null, 2) + '\n', 'utf8');
    await rename(tmpPath, filePath);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}
