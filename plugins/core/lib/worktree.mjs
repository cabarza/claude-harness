// Worktrees temporales para tocar un repo sin mover la rama del usuario. Sin dependencias externas.
import { mkdtempSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { git } from './git.mjs';

/**
 * Crea un worktree nuevo en `branch` a partir de `base`. Devuelve { dir, warnings, remove() }.
 * Avisa en voz alta cuando los hooks locales no van a correr: un worktree nace sin node_modules y
 * lefthook no se encuentra, así que el commit pasa sin lint ni commitlint y la verificación real es la CI.
 */
export function addWorktree(repoDir, { base, branch }) {
  const dir = join(mkdtempSync(join(tmpdir(), 'harness-wt-')), 'wt');
  git(['worktree', 'add', '-q', '-b', branch, dir, base], { cwd: repoDir });
  const warnings = [];
  if (existsSync(join(dir, 'lefthook.yml')) && !existsSync(join(dir, 'node_modules'))) {
    warnings.push('Los hooks locales (lefthook) no correrán en este worktree: no tiene node_modules. La verificación real de lint, commitlint y tests es la CI del PR.');
  }
  return {
    dir,
    warnings,
    /** Quita el worktree sin --force: si tiene cambios sin commitear lo conserva y lo informa (no se pierde trabajo). */
    remove() {
      const dirty = (git(['status', '--porcelain'], { cwd: dir, allowFail: true }) ?? '').trim();
      if (dirty) return { kept: true, dir, reason: 'tiene cambios sin commitear' };
      const r = git(['worktree', 'remove', dir], { cwd: repoDir, allowFail: true });
      return r === null ? { kept: true, dir, reason: 'git no pudo quitarlo' } : { kept: false, dir };
    },
  };
}
