// Duración de los E2E locales, desde la evidencia que ya llegó a develop.
import { EVIDENCE_DIR } from '../evidence.mjs';
import { existsSync } from 'node:fs';
import { git } from '../git.mjs';

const REF = 'origin/develop';

/** Corridas con duración conocida. La misma corrida deja evidencia en varios repos: cuenta una vez. */
export function readE2eRuns(dirs) {
  const runs = new Map();
  for (const cwd of dirs.filter((d) => existsSync(d))) {
    git(['fetch', '-q', 'origin', 'develop'], { cwd, allowFail: true });
    const files = (git(['ls-tree', '--name-only', '--full-tree', REF, EVIDENCE_DIR], { cwd, allowFail: true }) ?? '').split('\n').filter((f) => /\/e2e-[^/]+\.json$/.test(f));
    for (const f of files) {
      let e = null;
      try { e = JSON.parse(git(['show', `${REF}:${f}`], { cwd, allowFail: true })); } catch { /* ilegible: no aporta */ }
      if (e && Number.isFinite(e.seconds) && !Number.isNaN(Date.parse(e.at))) runs.set(e.at, { at: e.at, seconds: e.seconds });
    }
  }
  return [...runs.values()];
}
