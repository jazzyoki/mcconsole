import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** version.txt at the repository root. The Docker image has it at /app/version.txt, next to server/. */
export const VERSION_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../version.txt');

const VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** The release version, such as 1.0.1, or null when the file is missing or holds anything else. */
export function readVersion(file = VERSION_FILE): string | null {
  try {
    const version = readFileSync(file, 'utf8').trim();
    return VERSION_RE.test(version) ? version : null;
  } catch {
    return null;
  }
}
