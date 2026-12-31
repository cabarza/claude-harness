// Utilidades git compartidas por scripts y hooks. Sin dependencias externas.
import { execFileSync } from 'node:child_process';

export function git(args, { cwd, allowFail = false } = {}) {
  try {
    // El límite por defecto (1 MB) haría pasar un diff grande por vacío en quien usa allowFail.
    return execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
  } catch (err) {
    if (allowFail) return null;
    throw err;
  }
}

export function refExists(ref, cwd) {
  return git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], { cwd, allowFail: true }) !== null;
}

/**
 * Base de comparación: --base explícito > HARNESS_BASE > GITHUB_BASE_REF > origin/develop > develop
 * > origin/main > main > HEAD.
 */
export function resolveBase({ cwd, base, env = process.env } = {}) {
  const candidates = [base, env.HARNESS_BASE, env.GITHUB_BASE_REF && `origin/${env.GITHUB_BASE_REF}`, env.GITHUB_BASE_REF,
    'origin/develop', 'develop', 'origin/main', 'main'].filter(Boolean);
  for (const ref of candidates) if (refExists(ref, cwd)) return ref;
  return 'HEAD';
}

/** Diff unificado (-U0) del árbol de trabajo contra el merge-base con `base`. Incluye cambios sin commitear. */
export function diffAgainst({ cwd, base }) {
  const args = base === 'HEAD' ? ['diff', '-U0', '--no-color', 'HEAD'] : ['diff', '-U0', '--no-color', '--merge-base', base];
  return git(args, { cwd, allowFail: true }) ?? '';
}

export function changedFiles({ cwd, base }) {
  const args = base === 'HEAD' ? ['diff', '--name-status', 'HEAD'] : ['diff', '--name-status', '--merge-base', base];
  const out = git(args, { cwd, allowFail: true }) ?? '';
  const files = out.split('\n').filter(Boolean).map((l) => {
    const [status, ...rest] = l.split('\t');
    return { status: status[0], path: rest[rest.length - 1] };
  });
  // Archivos nuevos sin trackear también cuentan como cambio.
  const untracked = (git(['ls-files', '--others', '--exclude-standard'], { cwd, allowFail: true }) ?? '')
    .split('\n').filter(Boolean).map((p) => ({ status: 'A', path: p }));
  const seen = new Set(files.map((f) => f.path));
  return [...files, ...untracked.filter((f) => !seen.has(f.path))];
}

/**
 * Parsea un diff unificado y devuelve { [path]: { added: string[], removed: string[] } }.
 */
export function parseDiff(diffText) {
  const result = {};
  let current = null;
  let [oldLeft, newLeft] = [0, 0]; // líneas que faltan del bloque: ahí `+++ x` y `--- x` son contenido
  for (const line of diffText.split('\n')) {
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith('+')) { newLeft--; if (current) result[current].added.push(line.slice(1)); }
      else if (line.startsWith('-')) { oldLeft--; if (current) result[current].removed.push(line.slice(1)); }
      else if (!line.startsWith('\\')) { oldLeft--; newLeft--; }
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (hunk) { oldLeft = Number(hunk[1] ?? 1); newLeft = Number(hunk[2] ?? 1); continue; }
    if (line.startsWith('diff --git ')) { current = null; continue; }
    if (line.startsWith('+++ ')) {
      const p = line.slice(4).trim();
      current = p === '/dev/null' ? null : p.replace(/^b\//, '');
      if (current) result[current] ??= { added: [], removed: [] };
    }
  }
  return result;
}

export function currentBranch(cwd) {
  return (git(['rev-parse', '--abbrev-ref', 'HEAD'], { cwd, allowFail: true }) ?? '').trim();
}

export function remoteUrls(cwd) {
  const out = git(['remote', '-v'], { cwd, allowFail: true }) ?? '';
  return [...new Set(out.split('\n').filter(Boolean).map((l) => l.split(/\s+/)[1]))];
}
