// Evidencia de verificación local: el resultado de `task ci` ligado a la huella del código commiteado.
// La escribe `harness evidence run`; la lee merge-gate en los PR hijo → padre, que no tienen CI en GitHub.
import { createHash } from 'node:crypto';
import { git } from './git.mjs';

export const EVIDENCE_DIR = '.harness/evidence/';
/** Solo los JSON de la carpeta son evidencia; cualquier otra cosa ahí es código y se revisa como tal. */
export const isEvidence = (path) => /^\.harness\/evidence\/[^/]+\.json$/.test(path);

/** sha256 del árbol de `ref` sin la evidencia: commitearla no la invalida. */
export function codeHash(cwd, ref = 'HEAD') {
  // -z: rutas sin comillas ni escapes, iguales en cualquier máquina sea cual sea core.quotePath.
  const entries = git(['ls-tree', '-r', '-z', '--full-tree', ref], { cwd }).split('\0')
    .filter((l) => l && !isEvidence(l.slice(l.indexOf('\t') + 1)));
  return `sha256:${createHash('sha256').update(entries.join('\0')).digest('hex')}`;
}

export const evidencePath = (branch) => `${EVIDENCE_DIR}${branch.replace(/\//g, '-')}.json`;

/** Evidencia commiteada en HEAD para la rama; null si no está o no se puede leer. */
export function readEvidence(cwd, branch) {
  const raw = git(['show', `HEAD:${evidencePath(branch)}`], { cwd, allowFail: true });
  try {
    const e = JSON.parse(raw);
    return e?.version === 1 && typeof e.hash === 'string' && Array.isArray(e.testcases) ? e : null;
  } catch { return null; }
}

export const e2eEvidencePath = (changeId) => `${EVIDENCE_DIR}e2e-${changeId}.json`;

/** Evidencia E2E commiteada en HEAD; null si no está, no se puede leer o no trae casos. */
export function readE2eEvidence(cwd, changeId) {
  const raw = git(['show', `HEAD:${e2eEvidencePath(changeId)}`], { cwd, allowFail: true });
  try {
    const e = JSON.parse(raw);
    return e?.version === 1 && e.repos && typeof e.repos === 'object' && Array.isArray(e.cases) && e.cases.length ? e : null;
  } catch { return null; }
}

/** Casos del E2E commiteado si corresponde al código de HEAD (de este repo, sea cual sea su nombre); si no, []. */
export function freshE2eCases(cwd, changeId) {
  const e = readE2eEvidence(cwd, changeId);
  return e && Object.values(e.repos).includes(codeHash(cwd)) ? e.cases : [];
}

export const mutationEvidencePath = (changeId) => `${EVIDENCE_DIR}mutation-${changeId}.json`;

const count = (n) => Number.isInteger(n) && n >= 0;

/** Evidencia de mutation a partir de su texto; null si no se puede leer o sus números no cuadran. */
export function parseMutationEvidence(raw) {
  try {
    const e = JSON.parse(raw);
    return e?.version === 1 && typeof e.hash === 'string' && Array.isArray(e.ranges) && count(e.total) && count(e.detected) && e.detected <= e.total ? e : null;
  } catch { return null; }
}

/** Evidencia de mutation commiteada en HEAD; null si no está o no se puede leer. */
export const readMutationEvidence = (cwd, changeId) => parseMutationEvidence(git(['show', `HEAD:${mutationEvidencePath(changeId)}`], { cwd, allowFail: true }));
