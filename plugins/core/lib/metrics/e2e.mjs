// Duración de los E2E locales, desde la evidencia que ya llegó a develop.
import { EVIDENCE_DIR } from '../evidence.mjs';
import { existsSync } from 'node:fs';
import { basename } from 'node:path';
import { git } from '../git.mjs';

const REF = 'origin/develop';

/**
 * Corridas con duración conocida. La misma corrida deja evidencia en varios repos: cuenta una vez.
 * `untimed`: evidencias anteriores a que se guardara la duración. `errors`: lo que no se pudo leer o puede estar viejo.
 */
export function readE2eRuns(dirs) {
  const runs = new Map();
  const errors = [];
  let untimed = 0;
  for (const cwd of dirs) {
    const name = basename(cwd);
    if (!existsSync(cwd) || git(['fetch', '-q', 'origin', 'develop'], { cwd, allowFail: true }) === null) {
      errors.push(`${name}: no se pudo actualizar ${REF}; la duración de los E2E puede estar incompleta.`);
      continue;
    }
    const files = (git(['ls-tree', '--name-only', '--full-tree', REF, EVIDENCE_DIR], { cwd, allowFail: true }) ?? '').split('\n').filter((f) => /\/e2e-[^/]+\.json$/.test(f));
    for (const f of files) {
      let e = null;
      try { e = JSON.parse(git(['show', `${REF}:${f}`], { cwd, allowFail: true })); } catch { /* se informa abajo */ }
      if (!e || Number.isNaN(Date.parse(e.at))) errors.push(`${name}: evidencia E2E ilegible: ${f}.`);
      else if (Number.isFinite(e.seconds)) runs.set(e.at, { at: e.at, seconds: e.seconds });
      else untimed += 1;
    }
  }
  return { runs: [...runs.values()], errors, untimed };
}
