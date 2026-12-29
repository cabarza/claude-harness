// Lógica del hook PreToolUse (pura y testeable). El script del hook solo hace E/S.
import { existsSync, readFileSync } from 'node:fs';
import { join, isAbsolute, resolve } from 'node:path';
import { evaluateBash, combine } from './bash-guard.mjs';
import { evaluateFileTool, targetPath, repoRoot, READ_TOOLS } from './file-guard.mjs';
import { loadProfile, remotesAllowed, pathAllowed } from './engagement.mjs';
import { currentBranch, remoteUrls } from './git.mjs';
import { isSubagent } from './hook-io.mjs';

export function decide(input, env = process.env) {
  const tool = input.tool_name;
  const toolInput = input.tool_input ?? {};
  const cwd = input.cwd || process.cwd();
  const profile = loadProfile(env);
  const findings = [];

  // 1. Engagement: perfil ilegible = fail closed.
  if (profile.active && profile.error) {
    return { decision: 'deny', reasons: [`Perfil de engagement inválido: ${profile.error}`] };
  }

  // 2. Remote del repo debe coincidir con el perfil (§10).
  if (profile.active && profile.remotes.length) {
    const p = targetPath(tool, toolInput);
    const where = p ? (repoRoot(isAbsolute(p) ? p : resolve(cwd, p)) ?? cwd) : cwd;
    const urls = remoteUrls(where);
    const check = remotesAllowed(urls, profile.remotes);
    if (!check.ok) {
      return { decision: 'deny', reasons: [`El repo tiene remotes que no pertenecen al cliente activo (${profile.client ?? 'sin nombre'}): ${check.offending.join(', ')}. Cambia de perfil o de directorio.`] };
    }
  }

  if (tool === 'Bash') {
    const r = evaluateBash(toolInput.command ?? '', {
      currentBranch: () => currentBranch(cwd),
      protectedBranches: profile.protectedBranches,
      isSubagent: isSubagent(input),
      isPnpmRepo: () => isPnpmRepo(cwd),
    });
    if (r.decision) findings.push(...r.reasons.map((reason) => ({ decision: r.decision, reason })));
    return combine(findings);
  }

  // 3. Aislamiento por engagement (§10).
  const p = targetPath(tool, toolInput);
  if (p && profile.active && !pathAllowed(isAbsolute(p) ? p : resolve(cwd, p), profile, env, cwd, { read: READ_TOOLS.has(tool) })) {
    return { decision: 'deny', reasons: [`Ruta fuera del engagement activo (${profile.root}): ${p}`] };
  }

  const r = evaluateFileTool(tool, toolInput, { cwd });
  if (r.decision) findings.push(...r.reasons.map((reason) => ({ decision: r.decision, reason })));
  return combine(findings);
}

/**
 * pnpm es el estándar (§16, §28 U5). Devuelve false solo si el repo declara explícitamente npm o yarn
 * (lockfile propio o packageManager); sin marcas (repo nuevo, carpeta sin package.json) se asume pnpm.
 */
export function isPnpmRepo(cwd) {
  let dir = resolve(cwd);
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(dir, 'pnpm-lock.yaml')) || existsSync(join(dir, 'pnpm-workspace.yaml'))) return true;
    if (['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock'].some((f) => existsSync(join(dir, f)))) return false;
    const pkg = join(dir, 'package.json');
    if (existsSync(pkg)) {
      try {
        const pm = JSON.parse(readFileSync(pkg, 'utf8')).packageManager ?? '';
        if (/^pnpm@/.test(pm)) return true;
        if (/^(npm|yarn)@/.test(pm)) return false;
      } catch { /* ignore */ }
    }
    if (existsSync(join(dir, '.git'))) break; // no salir del repo
    const parent = resolve(dir, '..');
    if (parent === dir) break;
    dir = parent;
  }
  return true;
}
